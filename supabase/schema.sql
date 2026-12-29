-- =============================================================================
-- Geteilte Einkaufsliste – Datenbank für Supabase
--
-- So geht's: In Supabase links auf "SQL Editor" → "New query", diesen ganzen
-- Text einfügen und auf "Run" klicken. Man kann ihn auch später nochmal
-- ausführen (z.B. nach einem Update), es geht dabei nichts verloren.
-- =============================================================================

-- --- Tabellen -----------------------------------------------------------------

create table if not exists public.families (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 40),
  join_code   text not null unique,
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);

-- Ein Profil pro Konto. Hier ist dauerhaft gespeichert, in welcher Familie man ist.
create table if not exists public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  display_name  text not null,
  family_id     uuid references public.families (id) on delete set null,
  created_at    timestamptz not null default now()
);

-- Die Einkaufsliste.
create table if not exists public.items (
  id          bigint generated always as identity primary key,
  family_id   uuid not null references public.families (id) on delete cascade,
  name        text not null,
  name_key    text not null,
  store       text,
  added_by    uuid references public.profiles (id) on delete set null,
  done        boolean not null default false,
  created_at  timestamptz not null default now(),
  done_at     timestamptz
);
create index if not exists items_family_idx on public.items (family_id, done);
-- Optionaler Link pro Eintrag (z.B. zu einem Rezept oder Produkt)
alter table public.items add column if not exists link text;
-- Private Einträge: nur für dieses Familienmitglied sichtbar (leer = für alle)
alter table public.items add column if not exists private_to uuid
  references public.profiles (id) on delete cascade;

-- Das "Gehirn": jedes Produkt genau einmal pro Familie (Groß-/Kleinschreibung egal).
create table if not exists public.memory (
  id          bigint generated always as identity primary key,
  family_id   uuid not null references public.families (id) on delete cascade,
  name        text not null,
  name_key    text not null,
  use_count   integer not null default 1,
  last_store  text,
  last_used   timestamptz not null default now(),
  unique (family_id, name_key)
);

-- Bekannte Supermärkte pro Familie, ebenfalls ohne Doppelte.
create table if not exists public.stores (
  id          bigint generated always as identity primary key,
  family_id   uuid not null references public.families (id) on delete cascade,
  name        text not null,
  name_key    text not null,
  unique (family_id, name_key)
);

-- --- Hilfsfunktionen für Text ---------------------------------------------------

-- Überflüssige Leerzeichen weg, Länge begrenzen.
create or replace function public.clean_text(t text, max_len integer default 60)
returns text language sql immutable as $$
  select left(regexp_replace(btrim(coalesce(t, '')), '\s+', ' ', 'g'), max_len)
$$;

-- Vergleichsschlüssel: "Gurke", "gurke" und " GURKE " ergeben dasselbe.
create or replace function public.name_key(t text)
returns text language sql immutable as $$
  select lower(public.clean_text(t, 60))
$$;

-- Erster Buchstabe groß, der Rest bleibt wie eingegeben.
create or replace function public.nice_name(t text, max_len integer default 60)
returns text language sql immutable as $$
  select upper(left(public.clean_text(t, max_len), 1)) || substr(public.clean_text(t, max_len), 2)
$$;

-- Familie des angemeldeten Kontos (für die Zugriffsregeln).
create or replace function public.my_family_id()
returns uuid language sql stable security definer set search_path = public as $$
  select family_id from public.profiles where id = auth.uid()
$$;

-- --- Neues Konto → Profil anlegen -----------------------------------------------

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(
      nullif(public.clean_text(new.raw_user_meta_data ->> 'display_name', 40), ''),
      split_part(new.email, '@', 1)
    )
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- --- Zugriffsregeln: jeder sieht nur die eigene Familie ------------------------
-- Geändert wird ausschließlich über die Funktionen weiter unten.

alter table public.families enable row level security;
alter table public.profiles enable row level security;
alter table public.items    enable row level security;
alter table public.memory   enable row level security;
alter table public.stores   enable row level security;

drop policy if exists "eigene Familie lesen" on public.families;
create policy "eigene Familie lesen" on public.families
  for select to authenticated using (id = public.my_family_id());

drop policy if exists "eigenes Profil und Familie lesen" on public.profiles;
create policy "eigenes Profil und Familie lesen" on public.profiles
  for select to authenticated using (id = auth.uid() or family_id = public.my_family_id());

drop policy if exists "Liste der Familie lesen" on public.items;
create policy "Liste der Familie lesen" on public.items
  for select to authenticated
  using (family_id = public.my_family_id() and (private_to is null or private_to = auth.uid()));

drop policy if exists "Gedächtnis der Familie lesen" on public.memory;
create policy "Gedächtnis der Familie lesen" on public.memory
  for select to authenticated using (family_id = public.my_family_id());

drop policy if exists "Supermärkte der Familie lesen" on public.stores;
create policy "Supermärkte der Familie lesen" on public.stores
  for select to authenticated using (family_id = public.my_family_id());

-- Lese-Rechte für angemeldete Konten (die Regeln oben bestimmen, WAS sie sehen).
-- Neue Supabase-Projekte vergeben diese Rechte nicht mehr automatisch.
grant usage on schema public to authenticated;
grant select on public.families, public.profiles, public.items, public.memory, public.stores
  to authenticated;
revoke insert, update, delete, truncate on public.families, public.profiles, public.items,
  public.memory, public.stores from anon, authenticated;
revoke all on public.families, public.profiles, public.items, public.memory, public.stores
  from anon;

-- --- Interne Hilfsfunktionen -------------------------------------------------------

-- Liefert die Familie des Kontos oder bricht mit einer verständlichen Meldung ab.
create or replace function public.require_family()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare fid uuid;
begin
  if auth.uid() is null then
    raise exception 'Bitte melde dich an.';
  end if;
  select family_id into fid from public.profiles where id = auth.uid();
  if fid is null then
    raise exception 'Du bist noch in keiner Familie.';
  end if;
  return fid;
end;
$$;

-- Supermarkt merken und in der schon bekannten Schreibweise zurückgeben.
create or replace function public.remember_store(fid uuid, raw_store text)
returns text language plpgsql security definer set search_path = public as $$
declare
  s text := public.nice_name(raw_store, 40);
  existing text;
begin
  if s is null or s = '' then
    return null;
  end if;
  select name into existing from public.stores where family_id = fid and name_key = lower(s);
  if existing is not null then
    return existing;
  end if;
  insert into public.stores (family_id, name, name_key) values (fid, s, lower(s))
  on conflict (family_id, name_key) do nothing;
  return s;
end;
$$;

-- --- Funktionen, die die App aufruft ------------------------------------------------

create or replace function public.create_family(p_name text)
returns json language plpgsql security definer set search_path = public as $$
declare
  fname text := public.clean_text(p_name, 40);
  code text;
  fid uuid;
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
begin
  if auth.uid() is null then raise exception 'Bitte melde dich an.'; end if;
  if (select family_id from public.profiles where id = auth.uid()) is not null then
    raise exception 'Du bist schon in einer Familie.';
  end if;
  if fname = '' then raise exception 'Bitte gib einen Namen für die Familie ein.'; end if;
  loop
    select string_agg(substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1), '')
      into code from generate_series(1, 6);
    exit when not exists (select 1 from public.families where join_code = code);
  end loop;
  insert into public.families (name, join_code, created_by) values (fname, code, auth.uid())
    returning id into fid;
  update public.profiles set family_id = fid where id = auth.uid();
  return json_build_object('name', fname, 'code', code);
end;
$$;

create or replace function public.join_family(p_code text)
returns json language plpgsql security definer set search_path = public as $$
declare f public.families;
begin
  if auth.uid() is null then raise exception 'Bitte melde dich an.'; end if;
  if (select family_id from public.profiles where id = auth.uid()) is not null then
    raise exception 'Du bist schon in einer Familie.';
  end if;
  select * into f from public.families
   where join_code = upper(regexp_replace(coalesce(p_code, ''), '[\s-]', '', 'g'));
  if f.id is null then raise exception 'Diesen Familien-Code gibt es nicht.'; end if;
  update public.profiles set family_id = f.id where id = auth.uid();
  return json_build_object('name', f.name);
end;
$$;

create or replace function public.leave_family()
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.require_family();
  update public.profiles set family_id = null where id = auth.uid();
end;
$$;

-- Ein Produkt hinzufügen. Ergebnis: status = 'added' oder 'duplicate'.
-- p_private = true: kommt auf die eigene, private Liste (nur für einen selbst sichtbar).
drop function if exists public.add_item(text, text);
create or replace function public.add_item(p_name text, p_store text default null,
                                           p_private boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare
  fid uuid := public.require_family();
  owner uuid := case when coalesce(p_private, false) then auth.uid() end;
  typed text := public.nice_name(p_name, 60);
  k text := public.name_key(p_name);
  final_name text;
  s text;
  existing_id bigint;
  new_id bigint;
begin
  if k = '' then raise exception 'Bitte gib ein Produkt ein.'; end if;

  -- Gibt es das Produkt schon im Gedächtnis? Dann dessen Schreibweise nehmen.
  select name into final_name from public.memory where family_id = fid and name_key = k;
  final_name := coalesce(final_name, typed);

  -- Steht es schon offen auf derselben Liste? Dann nicht doppelt.
  if exists (select 1 from public.items
              where family_id = fid and name_key = k and not done
                and private_to is not distinct from owner) then
    return json_build_object('status', 'duplicate', 'name', final_name, 'private', owner is not null);
  end if;

  s := public.remember_store(fid, p_store);

  -- Private Produkte kommen nicht ins gemeinsame Gedächtnis (sonst sähen die
  -- anderen sie als Vorschlag).
  if owner is null then
    insert into public.memory (family_id, name, name_key, last_store)
    values (fid, final_name, k, s)
    on conflict (family_id, name_key) do update set
      use_count  = public.memory.use_count + 1,
      last_used  = now(),
      last_store = coalesce(excluded.last_store, public.memory.last_store);
  end if;

  -- Steht es abgehakt auf derselben Liste? Dann wieder offen statt doppelt.
  select id into existing_id from public.items
   where family_id = fid and name_key = k and done
     and private_to is not distinct from owner
   limit 1;
  if existing_id is not null then
    update public.items
       set done = false, done_at = null, store = s, added_by = auth.uid(), created_at = now()
     where id = existing_id;
    new_id := existing_id;
  else
    insert into public.items (family_id, name, name_key, store, added_by, private_to)
    values (fid, final_name, k, s, auth.uid(), owner)
    returning id into new_id;
  end if;

  return json_build_object('status', 'added', 'id', new_id, 'name', final_name, 'store', s,
                           'private', owner is not null);
end;
$$;

-- Mehrere Produkte auf einmal (Sprachfunktion). p_items = [{"name": ..., "store": ...}, ...]
drop function if exists public.add_items(jsonb);
create or replace function public.add_items(p_items jsonb, p_private boolean default false)
returns json language plpgsql security definer set search_path = public as $$
declare
  entry jsonb;
  r json;
  added jsonb := '[]'::jsonb;
  skipped jsonb := '[]'::jsonb;
begin
  perform public.require_family();
  for entry in select value from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) limit 50 loop
    continue when public.name_key(entry ->> 'name') = '';
    r := public.add_item(entry ->> 'name', entry ->> 'store', p_private);
    if r ->> 'status' = 'added' then
      added := added || jsonb_build_array(r::jsonb);
    else
      skipped := skipped || to_jsonb(r ->> 'name');
    end if;
  end loop;
  return json_build_object('added', added, 'skipped', skipped);
end;
$$;

create or replace function public.set_item_store(p_item_id bigint, p_store text)
returns void language plpgsql security definer set search_path = public as $$
declare
  fid uuid := public.require_family();
  s text := public.remember_store(fid, p_store);
  k text;
begin
  update public.items set store = s where id = p_item_id and family_id = fid and (private_to is null or private_to = auth.uid())
    returning name_key into k;
  if s is not null and k is not null then
    update public.memory set last_store = s where family_id = fid and name_key = k;
  end if;
end;
$$;

create or replace function public.set_item_done(p_item_id bigint, p_done boolean)
returns void language plpgsql security definer set search_path = public as $$
declare fid uuid := public.require_family();
begin
  update public.items
     set done = p_done, done_at = case when p_done then now() end
   where id = p_item_id and family_id = fid and (private_to is null or private_to = auth.uid());
end;
$$;

create or replace function public.delete_item(p_item_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare fid uuid := public.require_family();
begin
  delete from public.items where id = p_item_id and family_id = fid and (private_to is null or private_to = auth.uid());
end;
$$;

create or replace function public.clear_done()
returns void language plpgsql security definer set search_path = public as $$
declare fid uuid := public.require_family();
begin
  delete from public.items where family_id = fid and done and (private_to is null or private_to = auth.uid());
end;
$$;

create or replace function public.delete_memory(p_memory_id bigint)
returns void language plpgsql security definer set search_path = public as $$
declare fid uuid := public.require_family();
begin
  delete from public.memory where id = p_memory_id and family_id = fid;
end;
$$;

-- Gespeicherten Supermarkt aus der Auswahl löschen. Einträge auf der Liste behalten
-- ihren Supermarkt, er wird nur nicht mehr vorgeschlagen.
create or replace function public.delete_store(p_name text)
returns void language plpgsql security definer set search_path = public as $$
declare
  fid uuid := public.require_family();
  k text := public.name_key(p_name);
begin
  delete from public.stores where family_id = fid and name_key = k;
  update public.memory set last_store = null
   where family_id = fid and public.name_key(last_store) = k;
end;
$$;

-- Link prüfen: nur http(s), "www.beispiel.at" wird zu "https://www.beispiel.at".
create or replace function public.clean_link(raw text)
returns text language plpgsql immutable as $$
declare l text := btrim(coalesce(raw, ''));
begin
  if l = '' then return null; end if;
  if l !~* '^https?://' then l := 'https://' || l; end if;
  if length(l) > 500 or l ~ '\s' or l !~* '^https?://[^/]+\.[^/]+' then
    raise exception 'Der Link sieht nicht richtig aus.';
  end if;
  return l;
end;
$$;

-- Eintrag bearbeiten: Name, Supermarkt und Link.
create or replace function public.update_item(p_item_id bigint, p_name text, p_store text, p_link text)
returns json language plpgsql security definer set search_path = public as $$
declare
  fid uuid := public.require_family();
  new_name text := public.nice_name(p_name, 60);
  k text := public.name_key(p_name);
  s text;
  l text := public.clean_link(p_link);
  old_key text;
  owner uuid;
begin
  if k = '' then raise exception 'Der Name darf nicht leer sein.'; end if;
  select name_key, private_to into old_key, owner from public.items
   where id = p_item_id and family_id = fid and (private_to is null or private_to = auth.uid());
  if old_key is null then raise exception 'Diesen Eintrag gibt es nicht mehr.'; end if;
  if exists (select 1 from public.items
              where family_id = fid and name_key = k and not done and id <> p_item_id
                and private_to is not distinct from owner) then
    raise exception '% steht schon auf der Liste.', new_name;
  end if;
  s := public.remember_store(fid, p_store);
  update public.items set name = new_name, name_key = k, store = s, link = l
   where id = p_item_id and family_id = fid;
  -- Gedächtnis: neue Schreibweise merken (bei gleichem Wort wird sie korrigiert).
  -- Private Einträge bleiben aus dem gemeinsamen Gedächtnis heraus.
  if owner is null then
    insert into public.memory (family_id, name, name_key, last_store)
    values (fid, new_name, k, s)
    on conflict (family_id, name_key) do update set
      name = excluded.name,
      last_store = coalesce(excluded.last_store, public.memory.last_store);
  end if;
  return json_build_object('name', new_name, 'store', s, 'link', l);
end;
$$;

-- Eintrag zwischen gemeinsamer und eigener (privater) Liste verschieben.
-- Der Eintrag wird dabei neu angelegt: So bekommen auch die anderen
-- Familienmitglieder live mit, dass er bei ihnen verschwindet bzw. auftaucht.
create or replace function public.set_item_private(p_item_id bigint, p_private boolean)
returns json language plpgsql security definer set search_path = public as $$
declare
  fid uuid := public.require_family();
  it public.items;
  new_owner uuid := case when coalesce(p_private, false) then auth.uid() end;
  new_id bigint;
begin
  select * into it from public.items
   where id = p_item_id and family_id = fid and (private_to is null or private_to = auth.uid());
  if it.id is null then raise exception 'Diesen Eintrag gibt es nicht mehr.'; end if;
  if it.private_to is not distinct from new_owner then
    return json_build_object('id', it.id);
  end if;
  if not it.done and exists (
    select 1 from public.items
     where family_id = fid and name_key = it.name_key and not done
       and private_to is not distinct from new_owner) then
    raise exception '% steht dort schon auf der Liste.', it.name;
  end if;
  delete from public.items where id = it.id;
  insert into public.items (family_id, name, name_key, store, added_by, done, created_at, done_at,
                            link, private_to)
  values (fid, it.name, it.name_key, it.store, it.added_by, it.done, it.created_at, it.done_at,
          it.link, new_owner)
  returning id into new_id;
  if new_owner is null then
    insert into public.memory (family_id, name, name_key, last_store)
    values (fid, it.name, it.name_key, it.store)
    on conflict (family_id, name_key) do nothing;
  end if;
  return json_build_object('id', new_id);
end;
$$;

create or replace function public.rename_family(p_name text)
returns json language plpgsql security definer set search_path = public as $$
declare
  fid uuid := public.require_family();
  fname text := public.clean_text(p_name, 40);
begin
  if fname = '' then raise exception 'Bitte gib einen Namen für die Familie ein.'; end if;
  update public.families set name = fname where id = fid;
  return json_build_object('name', fname);
end;
$$;

-- Erledigte Einträge verschwinden mit Wochenbeginn (Montag 0:00 Uhr, österreichische Zeit).
create or replace function public.clear_old_done()
returns void language plpgsql security definer set search_path = public as $$
declare fid uuid := public.require_family();
begin
  delete from public.items
   where family_id = fid and done
     and coalesce(done_at, created_at)
         < (date_trunc('week', now() at time zone 'Europe/Vienna') at time zone 'Europe/Vienna');
end;
$$;

-- --- Rechte: nur angemeldete Konten dürfen die App-Funktionen aufrufen -------------

revoke execute on function public.remember_store(uuid, text) from public, anon, authenticated;
grant execute on function public.my_family_id(), public.clean_text(text, integer),
  public.name_key(text), public.nice_name(text, integer) to authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

do $$
declare fn text;
begin
  foreach fn in array array[
    'create_family(text)', 'join_family(text)', 'leave_family()',
    'add_item(text, text, boolean)', 'add_items(jsonb, boolean)',
    'set_item_private(bigint, boolean)', 'delete_store(text)', 'set_item_store(bigint, text)', 'set_item_done(bigint, boolean)',
    'delete_item(bigint)', 'clear_done()', 'delete_memory(bigint)', 'require_family()',
    'update_item(bigint, text, text, text)', 'rename_family(text)', 'clear_old_done()',
    'clean_link(text)'
  ] loop
    execute format('revoke execute on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end;
$$;

-- --- Live-Aktualisierung für alle Familienmitglieder --------------------------------

do $$
declare t text;
begin
  foreach t in array array['items', 'memory', 'profiles', 'families'] loop
    if not exists (
      select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end;
$$;

-- Supabase soll die neuen Spalten und Funktionen sofort kennen.
notify pgrst, 'reload schema';
