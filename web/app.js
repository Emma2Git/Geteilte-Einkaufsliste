// Oberfläche der geteilten Einkaufsliste (GitHub Pages + Supabase).
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js?v=dev";
import { parseShoppingText, tidyItems, nameKey as key, niceName } from "./parser.js?v=dev";
import { NEUIGKEITEN, NEUESTE_VERSION } from "./neuigkeiten.js?v=dev";

const $ = (sel) => document.querySelector(sel);
const configured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const db = configured
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true },
    })
  : null;

const state = {
  me: null,
  family: null,
  items: [],
  memory: [],
  stores: [],
  members: [],
  editingItem: null,
  channel: null,
};

// Fehlermeldungen von Supabase verständlich machen
function message(error) {
  const text = error?.message || String(error || "");
  if (/Invalid login credentials/i.test(text)) return "E-Mail oder Passwort stimmt nicht.";
  if (/Email not confirmed/i.test(text)) return "Bitte bestätige zuerst deine E-Mail (Link im Postfach).";
  if (/already registered|already been registered/i.test(text)) return "Mit dieser E-Mail gibt es schon ein Konto.";
  if (/Password should be at least/i.test(text)) return "Das Passwort braucht mindestens 6 Zeichen.";
  if (/rate limit/i.test(text)) return "Zu viele Versuche. Bitte warte kurz.";
  if (/Failed to fetch|NetworkError|Load failed|network connection/i.test(text)) return "Keine Verbindung. Bist du online?";
  return text || "Da ist etwas schiefgelaufen.";
}

// Eine Datenbank-Funktion aufrufen (siehe supabase/schema.sql)
async function rpc(name, args = {}) {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(message(error));
  return data;
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}

// --- Offline ---------------------------------------------------------------------
// Die App merkt sich den letzten Stand der Liste auf dem Gerät. Änderungen ohne
// Internet (abhaken, hinzufügen, löschen, bearbeiten) kommen in eine Warteschlange
// und werden übertragen, sobald wieder eine Verbindung da ist.
const CACHE_KEY = "einkaufsliste-offline-daten";
const QUEUE_KEY = "einkaufsliste-warteschlange";
let queue = readJson(QUEUE_KEY, []);

function readJson(k, fallback) {
  try {
    return JSON.parse(localStorage.getItem(k)) ?? fallback;
  } catch {
    return fallback;
  }
}

function isNetworkError(error) {
  const text = error?.message ?? String(error ?? "");
  return !navigator.onLine || /Failed to fetch|NetworkError|Load failed|network|Keine Verbindung|timed? ?out/i.test(text);
}
// Fehler, bei denen eine wartende Änderung nicht verloren gehen darf
function isRetryable(error) {
  return isNetworkError(error) || /melde dich an|JWT|token/i.test(error?.message ?? "");
}

function saveCache() {
  if (!state.me || !state.family) return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      userId: state.me.id, me: state.me, family: state.family, items: state.items,
      memory: state.memory, stores: state.stores, members: state.members,
    }));
  } catch {
    // Speicher voll – dann eben ohne Offline-Kopie
  }
}
function clearOfflineData() {
  queue = [];
  localStorage.removeItem(QUEUE_KEY);
  localStorage.removeItem(CACHE_KEY);
}

function saveQueue() {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  updateOfflineNote();
}

const findItem = (id) => state.items.find((i) => String(i.id) === String(id));

// Eine Änderung auf die angezeigte Liste anwenden
function applyOp(op) {
  if (op.t === "add") {
    if (findItem(op.tempId)) return;
    const same = state.items.find((i) => key(i.name) === key(op.name) && Boolean(i.private) === Boolean(op.private));
    if (same) {
      same.done = false;
      same.done_at = null;
    } else {
      state.items.unshift({
        id: op.tempId, name: op.name, store: null, link: null, done: false, done_at: null,
        created_at: op.at, private: Boolean(op.private), added_by: state.me?.displayName ?? null, pending: true,
      });
    }
  } else if (op.t === "done") {
    const it = findItem(op.id);
    if (it) {
      it.done = op.done;
      it.done_at = op.done ? op.at : null;
    }
  } else if (op.t === "delete") {
    state.items = state.items.filter((i) => String(i.id) !== String(op.id));
  } else if (op.t === "update") {
    const it = findItem(op.id);
    if (it) Object.assign(it, { name: op.name, store: op.store, link: op.link });
  } else if (op.t === "clear_done") {
    state.items = state.items.filter((i) => !i.done);
  }
}

function sendOp(op) {
  if (op.t === "add") {
    const args = { p_name: op.name, p_store: null };
    if (op.private) args.p_private = true;
    return rpc("add_item", args).then((r) => r?.id ?? null);
  }
  if (op.t === "done") return rpc("set_item_done", { p_item_id: op.id, p_done: op.done });
  if (op.t === "delete") return rpc("delete_item", { p_item_id: op.id });
  if (op.t === "update") {
    return rpc("update_item", { p_item_id: op.id, p_name: op.name, p_store: op.store, p_link: op.link });
  }
  if (op.t === "clear_done") return rpc("clear_done");
  return Promise.resolve();
}

// Änderung merken, sofort anzeigen und (wenn möglich) gleich übertragen
function queueOp(op) {
  op.at = new Date().toISOString();
  queue.push(op);
  saveQueue();
  applyOp(op);
  saveCache();
  flushQueue();
}

let flushing = null;
async function flushQueue() {
  if (flushing) return flushing;
  if (!queue.length) return true;
  flushing = (async () => {
    while (queue.length) {
      const op = queue[0];
      // Gehört zu einem Eintrag, der nicht angelegt werden konnte
      if (String(op.id ?? "").startsWith("tmp-")) {
        queue.shift();
        saveQueue();
        continue;
      }
      try {
        const result = await sendOp(op);
        if (op.t === "add" && result != null) {
          for (const o of queue) if (String(o.id) === op.tempId) o.id = result;
        }
        queue.shift();
        saveQueue();
      } catch (error) {
        if (isRetryable(error)) {
          setOffline(true);
          return false;
        }
        queue.shift(); // vom Server abgelehnt (z.B. Eintrag gibt es nicht mehr)
        saveQueue();
        toast(error.message);
      }
    }
    setOffline(false);
    return true;
  })();
  let ok;
  try {
    ok = await flushing;
  } finally {
    flushing = null;
  }
  if (ok && state.family && !state.fromCache) await refresh();
  return ok;
}

function setOffline(on) {
  state.offline = on;
  updateOfflineNote();
}
function updateOfflineNote() {
  const note = $("#offline-note");
  if (!note) return;
  const n = queue.length;
  const waiting = n === 1 ? "1 Änderung wird" : `${n} Änderungen werden`;
  if (state.offline) {
    note.textContent = n ? `Offline – ${waiting} übertragen, sobald du wieder online bist.`
      : "Offline – du siehst den zuletzt geladenen Stand.";
  } else {
    note.textContent = n ? `${waiting} übertragen …` : "";
  }
  note.hidden = !note.textContent;
}

// App ohne Internet mit dem gespeicherten Stand starten
function startOffline(cached) {
  state.me = cached.me;
  state.family = cached.family;
  state.items = cached.items ?? [];
  state.memory = cached.memory ?? [];
  state.stores = cached.stores ?? [];
  state.members = cached.members ?? [];
  for (const op of queue) applyOp(op);
  state.fromCache = true;
  show("view-list");
  $("#family-name").textContent = state.family.name;
  renderList();
  renderSuggestions();
  setOffline(true);
}

window.addEventListener("offline", () => setOffline(true));
window.addEventListener("online", async () => {
  if (state.fromCache) return boot();
  await flushQueue();
  if (state.family) refresh();
});
setInterval(() => {
  if (queue.length && navigator.onLine && !state.fromCache) flushQueue();
}, 20000);

// Damit die Seite selbst auch ohne Internet aufgeht
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

// --- Ansichten -----------------------------------------------------------------
function show(view) {
  for (const id of ["view-setup", "view-auth", "view-family", "view-list"]) $(`#${id}`).hidden = id !== view;
}

window.__appStarted = true;

// Fenster öffnen sich wie in einer App: ohne dass sofort die Tastatur aufspringt,
// und ein Tipp auf den abgedunkelten Bereich daneben schließt sie.
const openModal = HTMLDialogElement.prototype.showModal;
HTMLDialogElement.prototype.showModal = function () {
  openModal.call(this);
  if (document.activeElement?.matches?.("input, textarea")) document.activeElement.blur();
  this.scrollTop = 0;
};
for (const dialog of document.querySelectorAll("dialog.sheet")) {
  dialog.addEventListener("click", (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) dialog.close();
  });
}

// iPhone: Wenn die Tastatur aufgeht, wird der sichtbare Bereich kleiner. Offene
// Fenster passen sich daran an, damit man alles erreicht und sieht, was man tippt.
function fitDialogsToKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const keyboardOpen = window.innerHeight - vv.height > 120;
  document.documentElement.style.setProperty("--vv-height", `${vv.height}px`);
  document.documentElement.style.setProperty("--vv-top", `${vv.offsetTop}px`);
  for (const dialog of document.querySelectorAll("dialog.sheet")) {
    dialog.classList.toggle("keyboard", keyboardOpen);
  }
  if (keyboardOpen) {
    const active = document.activeElement;
    if (active?.closest?.("dialog")) active.scrollIntoView({ block: "center" });
  }
}
window.visualViewport?.addEventListener("resize", fitDialogsToKeyboard);
window.visualViewport?.addEventListener("scroll", fitDialogsToKeyboard);

async function boot() {
  if (!configured) return show("view-setup");
  const cached = readJson(CACHE_KEY, null);
  let session = null;
  let sessionError = null;
  try {
    const res = await db.auth.getSession();
    session = res.data?.session ?? null;
    sessionError = res.error;
  } catch (error) {
    sessionError = error;
  }
  const cacheFits = cached && (!session || session.user.id === cached.userId);
  if (cacheFits && (!navigator.onLine || (!session && sessionError && isNetworkError(sessionError)))) {
    return startOffline(cached);
  }
  if (!session) {
    stopEvents();
    return show("view-auth");
  }
  const { data: profile, error } = await db
    .from("profiles").select("id, display_name, family_id").eq("id", session.user.id).single();
  if (error && cacheFits && isNetworkError(error)) return startOffline(cached);
  if (error || !profile) {
    toast(message(error));
    return show("view-auth");
  }
  state.fromCache = false;
  state.me = { id: profile.id, displayName: profile.display_name };
  if (!profile.family_id) {
    stopEvents();
    state.family = null;
    return show("view-family");
  }
  const { data: family } = await db
    .from("families").select("id, name, join_code").eq("id", profile.family_id).single();
  state.family = family ? { id: family.id, name: family.name, code: family.join_code } : null;
  if (!state.family) return show("view-family");
  show("view-list");
  $("#family-name").textContent = state.family.name;
  // Erledigtes aus der Vorwoche aufräumen (ab Montag 0:00 Uhr)
  await rpc("clear_old_done").catch(() => {});
  await flushQueue(); // Änderungen von offline zuerst übertragen
  await refresh();
  startEvents();
  showNews();
}

// --- "Das ist neu" -------------------------------------------------------------
const NEWS_KEY = "einkaufsliste-neuigkeiten-gesehen";
function showNews() {
  const seen = Number(localStorage.getItem(NEWS_KEY)) || 0;
  localStorage.setItem(NEWS_KEY, String(NEUESTE_VERSION));
  // Noch nie gesehen (vor Einführung dieses Hinweises): nur das Neueste zeigen
  const news = seen ? NEUIGKEITEN.filter((n) => n.version > seen) : NEUIGKEITEN.slice(0, 1);
  if (!news.length || document.querySelector("dialog[open]")) return;
  $("#news-list").replaceChildren(
    ...news.map((n) =>
      el(
        "div",
        { class: "news-version" },
        news.length > 1 ? el("h3", {}, `Update vom ${n.datum}`) : null,
        el("ul", {}, n.punkte.map((p) => el("li", {}, p))),
      ),
    ),
  );
  $("#dlg-news").showModal();
}

// Beginn der aktuellen Woche (Montag 0:00 Uhr, Uhrzeit des Geräts)
function startOfWeek() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

// Nur echte Web-Links anzeigen
function safeLink(link) {
  try {
    const url = new URL(link);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

let refreshing = null;
let refreshAgain = false;
function loadItems(fid, withPrivate) {
  const cols = "id, name, store, link, done, done_at, created_at, profiles!added_by(display_name)";
  return db.from("items").select(withPrivate ? cols.replace("created_at", "created_at, private_to") : cols)
    .eq("family_id", fid).order("done").order("id", { ascending: false });
}

async function refresh() {
  if (!db || !state.family) return;
  if (refreshing) {
    refreshAgain = true; // nach dem laufenden Laden nochmal
    return refreshing;
  }
  refreshing = (async () => {
    const fid = state.family.id;
    const [itemsFull, memory, stores, members, family] = await Promise.all([
      loadItems(fid, true),
      db.from("memory").select("id, name, use_count, last_store")
        .eq("family_id", fid).order("use_count", { ascending: false }).order("name"),
      db.from("stores").select("name").eq("family_id", fid).order("name"),
      db.from("profiles").select("display_name").eq("family_id", fid).order("display_name"),
      db.from("families").select("name").eq("id", fid).single(),
    ]);
    // Ist die Datenbank noch nicht aktualisiert (Spalte private_to fehlt), die Liste
    // trotzdem anzeigen – nur eben ohne private Einträge.
    let items = itemsFull;
    state.dbOutdated = Boolean(itemsFull.error && /private_to/.test(itemsFull.error.message ?? ""));
    if (state.dbOutdated) items = await loadItems(fid, false);
    const failed = [items, memory, stores, members].find((r) => r.error);
    if (failed) throw failed.error;
    if (family.data?.name) {
      state.family.name = family.data.name;
      $("#family-name").textContent = family.data.name;
    }
    // Erledigtes aus der Vorwoche nicht mehr anzeigen
    const weekStart = startOfWeek();
    state.items = items.data
      .filter((i) => !i.done || new Date(i.done_at ?? i.created_at) >= weekStart)
      .map((i) => ({ ...i, private: Boolean(i.private_to), added_by: i.profiles?.display_name ?? null }));
    for (const op of queue) applyOp(op); // noch nicht übertragene Änderungen
    if (!flushing) setOffline(false);
    saveCache();
    $("#private-toggle").hidden = state.dbOutdated;
    state.memory = memory.data;
    state.stores = stores.data.map((s) => s.name);
    state.members = members.data.map((m) => m.display_name);
    renderList();
    renderSuggestions();
  })();
  try {
    await refreshing;
  } catch (error) {
    if (isNetworkError(error)) {
      setOffline(true); // ohne Internet: einfach den letzten Stand weiter zeigen
      return;
    }
    // Fehler gut sichtbar anzeigen, statt nur kurz als Hinweis
    $("#list-count").textContent = "Liste konnte nicht geladen werden";
    toast(`Liste konnte nicht geladen werden: ${message(error)}`);
  } finally {
    refreshing = null;
  }
  if (refreshAgain) {
    refreshAgain = false;
    await refresh();
  }
}

// Live-Aktualisierung: Wenn jemand anderer etwas ändert, laden wir neu.
let refreshTimer = null;
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(refresh, 150);
}
function startEvents() {
  stopEvents();
  state.channel = db
    .channel("einkaufsliste")
    .on("postgres_changes", { event: "*", schema: "public", table: "items" }, scheduleRefresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "memory" }, scheduleRefresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, scheduleRefresh)
    .on("postgres_changes", { event: "*", schema: "public", table: "families" }, scheduleRefresh)
    .subscribe((status) => {
      if (status === "SUBSCRIBED") scheduleRefresh();
    });
}
function stopEvents() {
  if (state.channel) db.removeChannel(state.channel);
  state.channel = null;
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (state.fromCache) {
    if (navigator.onLine) boot();
  } else if (state.family) {
    flushQueue().then(() => refresh());
  }
});

// --- Anmelden / Registrieren --------------------------------------------------
let authMode = "login";
for (const tab of document.querySelectorAll("[data-auth-tab]")) {
  tab.addEventListener("click", () => {
    authMode = tab.dataset.authTab;
    document.querySelectorAll("[data-auth-tab]").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelector(".register-only").hidden = authMode !== "register";
    $("#auth-submit").textContent = authMode === "login" ? "Anmelden" : "Konto erstellen";
    $("#form-auth").password.autocomplete = authMode === "login" ? "current-password" : "new-password";
    $("#auth-error").textContent = "";
    $("#auth-info").textContent = "";
  });
}
$("#form-auth").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target;
  $("#auth-error").textContent = "";
  $("#auth-info").textContent = "";
  const button = $("#auth-submit");
  button.disabled = true;
  try {
    const email = f.email.value.trim();
    const password = f.password.value;
    if (authMode === "login") {
      const { error } = await db.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } else {
      const { data, error } = await db.auth.signUp({
        email,
        password,
        options: {
          data: { display_name: f.displayName.value.trim() },
          emailRedirectTo: location.href.split("#")[0],
        },
      });
      if (error) throw error;
      localStorage.setItem(NEWS_KEY, String(NEUESTE_VERSION)); // neues Konto: alles ist neu
      if (!data.session) {
        $("#auth-info").textContent =
          "Fast geschafft! Wir haben dir eine E-Mail geschickt. Klick auf den Link darin und melde dich dann hier an.";
        return;
      }
    }
    f.reset();
    // Nach dem Klick auf den Bestätigungslink in der E-Mail automatisch weiter
db?.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN" && !state.me) boot();
});

boot();
  } catch (error) {
    $("#auth-error").textContent = message(error);
  } finally {
    button.disabled = false;
  }
});

// --- Familie -------------------------------------------------------------------
$("#form-join").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#family-error").textContent = "";
  try {
    const res = await rpc("join_family", { p_code: e.target.code.value });
    e.target.reset();
    toast(`Willkommen in ${res.name}!`);
    // Nach dem Klick auf den Bestätigungslink in der E-Mail automatisch weiter
db?.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN" && !state.me) boot();
});

boot();
  } catch (error) {
    $("#family-error").textContent = error.message;
  }
});
$("#form-create").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#family-error").textContent = "";
  try {
    const res = await rpc("create_family", { p_name: e.target.name.value });
    e.target.reset();
    toast(`Familie erstellt. Euer Code: ${res.code}`, null, 8000);
    // Nach dem Klick auf den Bestätigungslink in der E-Mail automatisch weiter
db?.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN" && !state.me) boot();
});

boot();
  } catch (error) {
    $("#family-error").textContent = error.message;
  }
});

// --- Liste anzeigen ------------------------------------------------------------
// ABC-Sortierung: wird pro Gerät gemerkt. Ausgeschaltet gilt wieder die
// ursprüngliche Reihenfolge (neueste Einträge oben).
const SORT_KEY = "einkaufsliste-abc-sortierung";
let sortAbc = localStorage.getItem(SORT_KEY) === "1";

function abc(items) {
  return sortAbc ? [...items].sort((a, b) => a.name.localeCompare(b.name, "de", { sensitivity: "base" })) : items;
}

$("#sort-btn").addEventListener("click", () => {
  sortAbc = !sortAbc;
  localStorage.setItem(SORT_KEY, sortAbc ? "1" : "0");
  renderList();
});

// Während eine Abhak-Animation läuft, wird die Liste nicht neu aufgebaut
// (sonst würde z.B. eine Live-Aktualisierung die Animation abschneiden).
let animations = 0;
let renderPending = false;

function renderList() {
  if (animations > 0) {
    renderPending = true;
    return;
  }
  renderPending = false;
  const list = $("#list");
  list.replaceChildren();
  const open = state.items.filter((i) => !i.done);
  const done = state.items.filter((i) => i.done);

  $("#empty").hidden = state.items.length > 0;
  $("#sort-row").hidden = state.items.length < 2;
  const sortBtn = $("#sort-btn");
  sortBtn.setAttribute("aria-pressed", String(sortAbc));
  sortBtn.textContent = sortAbc ? "Wie vorher" : "A–Z sortieren";
  $("#clear-done").hidden = done.length === 0;
  $("#list-count").textContent =
    open.length === 0 ? "Alles erledigt" : open.length === 1 ? "1 Sache offen" : `${open.length} Sachen offen`;

  // Zuerst die eigene, private Liste (nur für mich sichtbar).
  const mine = open.filter((i) => i.private);
  if (mine.length) {
    list.append(el("div", { class: "group-title" }, lockIcon(), "Nur für mich"));
    list.append(el("div", { class: "group private" }, abc(mine).map(renderItem)));
  }

  // Dann die gemeinsame Liste, nach Supermarkt gruppiert:
  // zuerst Einträge ohne Supermarkt, dann alphabetisch.
  const groups = new Map();
  for (const item of open.filter((i) => !i.private)) {
    const g = item.store || "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(item);
  }
  const names = [...groups.keys()].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b, "de")));
  const showTitles = names.length > 1 || names[0] !== "" || mine.length > 0;
  for (const name of names) {
    if (showTitles) {
      const title = name || (mine.length ? "Für alle" : "Ohne Supermarkt");
      list.append(el("div", { class: "group-title" }, title));
    }
    list.append(el("div", { class: "group" }, abc(groups.get(name)).map(renderItem)));
  }
  if (done.length) {
    list.append(el("div", { class: "group-title" }, "Erledigt"));
    list.append(el("div", { class: "group" }, abc(done).map(renderItem)));
  }
}

function renderItem(item) {
  const storeButton = item.store
    ? el("button", { class: "store-tag", type: "button", onclick: () => openItem(item) }, item.store)
    : item.done
      ? null
      : el("button", { class: "store-tag add", type: "button", onclick: () => openItem(item) }, "+ Supermarkt");
  return el(
    "div",
    { class: `item${item.done ? " done" : ""}${item.pending ? " pending" : ""}` },
    el(
      "button",
      {
        class: "check",
        type: "button",
        "aria-label": item.done ? `${item.name} wieder offen` : `${item.name} erledigt`,
        onclick: (event) => toggleDone(item, event.currentTarget.closest(".item")),
      },
      item.done ? "✓" : "",
    ),
    el(
      "button",
      { class: "item-main", type: "button", onclick: () => openItem(item) },
      el(
        "span",
        { class: "item-name" },
        item.name,
        item.private && item.done
          ? el("span", { class: "private-mark", title: "Nur für mich" }, lockIcon())
          : null,
      ),
      item.added_by ? el("span", { class: "item-sub" }, `von ${item.added_by}`) : null,
    ),
    item.link && safeLink(item.link)
      ? el(
          "a",
          {
            class: "link-btn",
            href: safeLink(item.link),
            target: "_blank",
            rel: "noopener noreferrer",
            "aria-label": `Link zu ${item.name} öffnen`,
            title: item.link,
          },
          linkIcon(),
        )
      : null,
    storeButton,
  );
}

function lockIcon() {
  const wrap = document.createElement("span");
  wrap.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4.5" y="10.5" width="15" height="10.5" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg>';
  return wrap.firstChild;
}

function linkIcon() {
  const wrap = document.createElement("span");
  wrap.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>';
  return wrap.firstChild;
}

function toggleDone(item, row) {
  item.done = !item.done;
  if (item.done && row && !reducedMotion()) playCheckAnimation(row);
  else renderList(); // sofort anzeigen
  queueOp({ t: "done", id: item.id, done: item.done });
}

function reducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

// Kleine Animation beim Abhaken: Haken springt auf, ein paar Funken fliegen,
// der Name wird durchgestrichen und der Eintrag gleitet aus der Liste.
function playCheckAnimation(row) {
  animations++;
  const check = row.querySelector(".check");
  row.classList.add("checking");
  check.textContent = "✓";
  const colors = ["#2f7d4f", "#f2b705", "#e85d75", "#3a86ff", "#2f7d4f", "#f28c28"];
  for (let i = 0; i < 8; i++) {
    const angle = (i / 8) * Math.PI * 2 + Math.random() * 0.4;
    const distance = 22 + Math.random() * 10;
    const spark = el("span", { class: "spark", "aria-hidden": "true" });
    spark.style.background = colors[i % colors.length];
    spark.style.setProperty("--dx", `${Math.cos(angle) * distance}px`);
    spark.style.setProperty("--dy", `${Math.sin(angle) * distance}px`);
    check.append(spark);
  }
  navigator.vibrate?.(12);

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    animations--;
    if (animations === 0) renderList();
  };
  setTimeout(() => {
    const height = row.offsetHeight;
    const slide = row.animate?.(
      [
        { height: `${height}px`, opacity: 1, transform: "translateX(0)" },
        { height: "0px", opacity: 0, paddingTop: "0px", paddingBottom: "0px", transform: "translateX(24px)" },
      ],
      { duration: 320, easing: "ease-in", fill: "forwards" },
    );
    if (slide) slide.finished.then(finish, finish);
    else finish();
  }, 550);
  setTimeout(finish, 2000); // Sicherheitsnetz
}

$("#clear-done").addEventListener("click", async () => {
  queueOp({ t: "clear_done" });
  renderList();
});

// --- Hinzufügen mit Vorschlägen aus dem Gedächtnis --------------------------
const input = $("#add-input");

function renderSuggestions() {
  const box = $("#suggestions");
  box.replaceChildren();
  const typed = key(input.value);
  if (!typed) return;
  const onList = new Set(state.items.filter((i) => !i.done).map((i) => key(i.name)));
  const starts = [];
  const contains = [];
  for (const m of state.memory) {
    const k = key(m.name);
    if (k === typed && onList.has(k)) continue;
    if (onList.has(k)) continue;
    if (k.startsWith(typed)) starts.push(m);
    else if (typed.length >= 2 && k.includes(typed)) contains.push(m);
  }
  for (const m of [...starts, ...contains].slice(0, 8)) {
    const idx = key(m.name).indexOf(typed);
    const label =
      idx >= 0
        ? [m.name.slice(0, idx), el("b", {}, m.name.slice(idx, idx + typed.length)), m.name.slice(idx + typed.length)]
        : [m.name];
    box.append(
      el(
        "button",
        {
          class: "suggestion",
          type: "button",
          // mousedown verhindert, dass die Tastatur am Handy zuklappt
          onmousedown: (e) => e.preventDefault(),
          onclick: () => addItem(m.name),
        },
        ...label,
      ),
    );
  }
}
input.addEventListener("input", renderSuggestions);

$("#form-add").addEventListener("submit", (e) => {
  e.preventDefault();
  const value = input.value.trim();
  if (!value) return;
  // Gibt es genau dieses Produkt schon im Gedächtnis, dessen Schreibweise nehmen
  addItem(value);
});

// Knopf mit dem Schloss: Ist er an, kommt das nächste Produkt auf die eigene,
// private Liste. Er ist immer zuerst aus und geht nach dem Hinzufügen wieder aus.
let privateMode = false;
function setPrivateMode(on) {
  privateMode = on;
  $("#private-toggle").setAttribute("aria-pressed", String(on));
  $("#form-add").classList.toggle("private", on);
  input.placeholder = on ? "Nur für mich …" : "Was brauchen wir?";
}
$("#private-toggle").addEventListener("click", () => {
  setPrivateMode(!privateMode);
  input.focus();
});

// Ohne Internet: Eintrag vormerken und gleich anzeigen
function addItemOffline(name) {
  const k = key(name);
  const known = state.memory.find((m) => key(m.name) === k);
  const finalName = known?.name ?? niceName(name);
  if (!finalName) return;
  const dup = state.items.find(
    (i) => !i.done && key(i.name) === k && Boolean(i.private) === privateMode,
  );
  if (dup) {
    toast(`${dup.name} steht schon auf ${privateMode ? "deiner privaten" : "der"} Liste.`);
    return;
  }
  queueOp({ t: "add", tempId: `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, name: finalName, private: privateMode });
  input.value = "";
  setPrivateMode(false);
  renderList();
  renderSuggestions();
  toast(`${finalName} hinzugefügt – wird übertragen, sobald du online bist`);
  input.focus();
}

async function addItem(name) {
  if (queue.length || state.offline || state.fromCache || !navigator.onLine) return addItemOffline(name);
  try {
    const added = await rpc("add_item", privateMode ? { p_name: name, p_store: null, p_private: true } : { p_name: name, p_store: null });
    if (added.status === "duplicate") {
      toast(`${added.name} steht schon auf ${added.private ? "deiner privaten" : "der"} Liste.`);
      return;
    }
    input.value = "";
    setPrivateMode(false);
    renderSuggestions();
    await refresh();
    const item = state.items.find((i) => String(i.id) === String(added.id));
    const where = added.private ? " (nur für dich)" : "";
    toast(`${added.name} hinzugefügt${where}`, item ? { label: "Supermarkt wählen", run: () => openItem(item) } : null);
  } catch (error) {
    if (isNetworkError(error)) return addItemOffline(name);
    toast(error.message);
  } finally {
    input.focus();
  }
}

// --- Eintrag bearbeiten: Name, Supermarkt, Link ----------------------------
function openItem(item) {
  state.editingItem = item;
  $("#item-name").value = item.name;
  $("#item-meta").textContent = item.added_by ? `Hinzugefügt von ${item.added_by}` : "";
  $("#item-store").value = item.store || "";
  $("#item-link").value = item.link || "";
  $("#item-private").checked = Boolean(item.private);
  $("#item-error").textContent = "";
  const chips = $("#store-chips");
  chips.replaceChildren(
    ...state.stores.map((s) =>
      el("button", { class: "chip", type: "button", onclick: () => ($("#item-store").value = s) }, s),
    ),
  );
  hideToast();
  $("#dlg-item").showModal();
}
$("#form-item").addEventListener("submit", async (e) => {
  e.preventDefault();
  const item = state.editingItem;
  $("#item-error").textContent = "";
  const wantPrivate = $("#item-private").checked;
  const edit = {
    t: "update", id: item.id,
    name: $("#item-name").value.trim(),
    store: $("#item-store").value.trim() || null,
    link: $("#item-link").value.trim() || null,
  };
  const offlineEdit = () => {
    if (!edit.name) return ($("#item-error").textContent = "Der Name darf nicht leer sein.");
    if (wantPrivate !== Boolean(item.private)) {
      return ($("#item-error").textContent = "Privat/für alle umstellen geht nur mit Internet.");
    }
    queueOp(edit);
    $("#dlg-item").close();
    renderList();
  };
  if (queue.length || state.offline || state.fromCache || !navigator.onLine) return offlineEdit();
  try {
    await rpc("update_item", {
      p_item_id: item.id,
      p_name: edit.name,
      p_store: edit.store,
      p_link: edit.link,
    });
    if (wantPrivate !== Boolean(item.private)) {
      await rpc("set_item_private", { p_item_id: item.id, p_private: wantPrivate });
    }
    $("#dlg-item").close();
    refresh();
  } catch (error) {
    if (isNetworkError(error)) return offlineEdit();
    $("#item-error").textContent = error.message; // Dialog bleibt offen zum Ausbessern
  }
});

// --- Sprachfunktion ------------------------------------------------------------
const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let recording = false;
let parsedItems = [];
let parsedText = ""; // Text, der schon verstanden wurde (für "nochmal sprechen")
let stopWaiters = [];

function openVoice() {
  resetRecognition();
  parsedItems = [];
  parsedText = "";
  $("#voice-text").value = "";
  $("#voice-result").hidden = true;
  $("#voice-add").hidden = true;
  $("#voice-private-row").hidden = true;
  $("#voice-private").checked = privateMode;
  $("#voice-parse").hidden = false;
  $("#voice-error").textContent = "";
  if (!SpeechRecognition) {
    $("#voice-record").hidden = true;
    $("#voice-status").textContent =
      "Dieser Browser kann leider keine Sprache erkennen (am besten Chrome oder Safari verwenden). Du kannst den Satz aber hier eintippen.";
  } else {
    $("#voice-status").textContent = "Bitte sprich jetzt deine Einkaufsliste";
  }
  $("#dlg-voice").showModal();
  if (SpeechRecognition) startRecording();
}

function setRecording(on) {
  recording = on;
  $("#voice-record").classList.toggle("recording", on);
  $("#voice-record").setAttribute("aria-label", on ? "Aufnahme beenden" : "Aufnahme starten");
  if (on) {
    $("#voice-status").textContent = "Ich höre zu … zum Beenden nochmal drücken";
  } else {
    $("#voice-status").textContent = $("#voice-text").value.trim()
      ? "Fertig? Dann drück auf „Verstehen“. Oder aufs Mikrofon, um mehr zu sagen."
      : "Drück auf das Mikrofon, um zu sprechen.";
  }
}

// Alte Aufnahme komplett beenden. Safari auf dem iPhone meldet das Ende manchmal
// nicht, deshalb verlassen wir uns nicht darauf.
function resetRecognition() {
  if (recognition) {
    recognition.onresult = recognition.onerror = recognition.onend = null;
    try {
      recognition.abort();
    } catch {
      // schon beendet
    }
  }
  recognition = null;
  recording = false;
  $("#voice-record").classList.remove("recording");
  for (const done of stopWaiters) done();
  stopWaiters = [];
}

function startRecording() {
  resetRecognition();
  const rec = new SpeechRecognition();
  rec.lang = "de-AT";
  rec.continuous = true;
  rec.interimResults = true;
  const before = $("#voice-text").value.trim();
  rec.onresult = (event) => {
    let text = "";
    for (const result of event.results) text += result[0].transcript;
    $("#voice-text").value = [before, text.trim()].filter(Boolean).join(" ");
  };
  rec.onerror = (event) => {
    if (event.error === "not-allowed" || event.error === "service-not-allowed") {
      $("#voice-error").textContent = "Bitte erlaube den Zugriff aufs Mikrofon.";
    } else if (event.error !== "no-speech" && event.error !== "aborted") {
      $("#voice-error").textContent = "Die Spracherkennung hat nicht geklappt. Du kannst den Text auch eintippen.";
    }
  };
  rec.onend = () => {
    if (recognition !== rec) return;
    recognition = null;
    setRecording(false);
    for (const done of stopWaiters) done();
    stopWaiters = [];
  };
  recognition = rec;
  try {
    rec.start();
    setRecording(true);
  } catch {
    recognition = null;
    setRecording(false);
  }
}

// Aufnahme beenden und kurz warten, bis die letzten Wörter angekommen sind.
function stopRecording() {
  if (!recognition || !recording) return Promise.resolve();
  const rec = recognition;
  return new Promise((resolve) => {
    stopWaiters.push(resolve);
    try {
      rec.stop();
    } catch {
      // schon beendet
    }
    // Falls Safari das Ende nicht meldet: nach 1,5 Sekunden trotzdem weiter
    setTimeout(() => {
      if (recognition === rec) {
        resetRecognition();
        setRecording(false);
      }
      resolve();
    }, 1500);
  });
}

$("#voice-record").addEventListener("click", () => (recording ? stopRecording() : startRecording()));
$("#dlg-voice").addEventListener("close", resetRecognition);

$("#voice-parse").addEventListener("click", async () => {
  const button = $("#voice-parse");
  button.disabled = true;
  button.textContent = "Moment …";
  $("#voice-error").textContent = "";
  try {
    await stopRecording();
    const text = $("#voice-text").value.trim();
    if (!text) {
      $("#voice-error").textContent = "Es wurde noch nichts gesagt oder eingetippt.";
      return;
    }
    // Schon verstandenen Anfang nicht nochmal auswerten, nur das Neue anhängen.
    // (Wurde der Text verändert, wird alles neu verstanden.)
    let newText = text;
    let keep = [];
    if (parsedText && text.startsWith(parsedText)) {
      newText = text.slice(parsedText.length).trim();
      keep = parsedItems;
    }
    if (!newText) {
      $("#voice-error").textContent = "Sag oder tipp noch etwas dazu, oder drück auf „Alle hinzufügen“.";
      return;
    }
    const found = await understand(newText);
    const seen = new Set(keep.map((i) => key(i.name)));
    parsedItems = [...keep, ...found.filter((i) => !seen.has(key(i.name)))];
    parsedText = text;
    renderVoiceResult();
    if (SpeechRecognition) {
      $("#voice-status").textContent = "Noch etwas vergessen? Drück aufs Mikrofon und sprich weiter.";
    }
  } catch (error) {
    $("#voice-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "Verstehen";
  }
});

// Zuerst die KI fragen (Supabase-Funktion "parse-shopping"), sonst einfache Erkennung.
let usedSimple = false;
async function understand(text) {
  usedSimple = false;
  try {
    const { data, error } = await db.functions.invoke("parse-shopping", { body: { text } });
    if (!error && Array.isArray(data?.items)) {
      const items = data.items
        .map((i) => ({ name: String(i.name ?? "").trim(), store: i.store ? String(i.store).trim() : null }))
        .filter((i) => i.name);
      return tidyItems(items, state.stores);
    }
  } catch {
    // KI nicht erreichbar – weiter mit der einfachen Erkennung
  }
  usedSimple = true;
  return parseShoppingText(text, state.stores);
}

function renderVoiceResult() {
  const box = $("#voice-result");
  box.hidden = false;
  if (!parsedItems.length) {
    box.replaceChildren(el("p", { class: "muted small" }, "Ich habe kein Produkt erkannt. Versuch es nochmal."));
    $("#voice-add").hidden = true;
    return;
  }
  box.replaceChildren(
    el(
      "p",
      { class: "small muted" },
      usedSimple
        ? "Das habe ich verstanden (einfache Erkennung, die KI ist gerade nicht verfügbar) – du kannst noch etwas ändern:"
        : "Das habe ich verstanden – du kannst noch etwas ändern:",
    ),
    ...parsedItems.map((item, index) =>
      el(
        "div",
        { class: "voice-row" },
        el("input", {
          class: "v-name",
          value: item.name,
          "aria-label": "Produkt",
          oninput: (e) => (parsedItems[index].name = e.target.value),
        }),
        el("input", {
          class: "v-store",
          value: item.store || "",
          placeholder: "Supermarkt",
          "aria-label": "Supermarkt",
          oninput: (e) => (parsedItems[index].store = e.target.value),
        }),
        el(
          "button",
          {
            type: "button",
            "aria-label": "Entfernen",
            onclick: () => {
              parsedItems.splice(index, 1);
              renderVoiceResult();
            },
          },
          "✕",
        ),
      ),
    ),
  );
  $("#voice-add").hidden = false;
  $("#voice-private-row").hidden = false;
}

$("#voice-add").addEventListener("click", async () => {
  const items = parsedItems
    .map((i) => ({ name: i.name.trim(), store: (i.store || "").trim() || null }))
    .filter((i) => i.name);
  try {
    const res = await rpc("add_items", $("#voice-private").checked ? { p_items: items, p_private: true } : { p_items: items });
    $("#dlg-voice").close();
    setPrivateMode(false);
    let message = `${res.added.length} ${res.added.length === 1 ? "Sache" : "Sachen"} hinzugefügt`;
    if (res.skipped.length) message += ` (schon auf der Liste: ${res.skipped.join(", ")})`;
    toast(message);
    refresh();
  } catch (error) {
    $("#voice-error").textContent = error.message;
  }
});

// --- Einstellungen -------------------------------------------------------------
function openSettings() {
  $("#me-name").textContent = state.me.displayName;
  $("#settings-family").value = state.family.name;
  $("#settings-code").textContent = state.family.code;
  $("#settings-members").textContent = state.members.join(", ");
  renderMemoryChips();
  renderStoreChips();
  $("#dlg-settings").showModal();
}
$("#form-family-name").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const res = await rpc("rename_family", { p_name: $("#settings-family").value });
    state.family.name = res.name;
    $("#family-name").textContent = res.name;
    toast("Familienname geändert");
  } catch (error) {
    toast(error.message);
  }
});

function renderStoreChips() {
  const box = $("#store-list-chips");
  if (!state.stores.length) {
    box.replaceChildren(el("span", { class: "small muted" }, "Noch keine."));
    return;
  }
  box.replaceChildren(
    ...state.stores.map((name) =>
      el(
        "button",
        {
          class: "chip",
          type: "button",
          "aria-label": `${name} aus den Supermärkten löschen`,
          onclick: async () => {
            if (!confirm(`„${name}“ aus den gespeicherten Supermärkten löschen? Einträge auf der Liste behalten ihren Supermarkt.`)) return;
            try {
              await rpc("delete_store", { p_name: name });
              state.stores = state.stores.filter((s) => s !== name);
              renderStoreChips();
              refresh();
            } catch (error) {
              toast(error.message);
            }
          },
        },
        name,
      ),
    ),
  );
}

function renderMemoryChips() {
  const box = $("#memory-chips");
  if (!state.memory.length) {
    box.replaceChildren(el("span", { class: "small muted" }, "Noch leer."));
    return;
  }
  box.replaceChildren(
    ...[...state.memory]
      .sort((a, b) => a.name.localeCompare(b.name, "de"))
      .map((m) =>
        el(
          "button",
          {
            class: "chip",
            type: "button",
            "aria-label": `${m.name} aus dem Gedächtnis löschen`,
            onclick: async () => {
              if (!confirm(`„${m.name}“ aus dem Gedächtnis löschen?`)) return;
              await rpc("delete_memory", { p_memory_id: m.id }).catch((e) => toast(e.message));
              await refresh();
              renderMemoryChips();
            },
          },
          m.name,
        ),
      ),
  );
}

// --- Allgemeine Knöpfe ---------------------------------------------------------
document.addEventListener("click", async (e) => {
  const target = e.target.closest("[data-action]");
  if (!target) return;
  const action = target.dataset.action;
  if (action === "close-dialog") target.closest("dialog")?.close();
  if (action === "open-settings") openSettings();
  if (action === "open-voice") openVoice();
  if (action === "delete-item") {
    const item = state.editingItem;
    $("#dlg-item").close();
    queueOp({ t: "delete", id: item.id });
    renderList();
  }
  if (action === "copy-code") {
    try {
      await navigator.clipboard.writeText(state.family.code);
      toast("Code kopiert");
    } catch {
      toast(`Code: ${state.family.code}`);
    }
  }
  if (action === "leave-family") {
    if (!confirm("Willst du die Familie wirklich verlassen? Mit dem Code kannst du später wieder beitreten.")) return;
    await rpc("leave_family").catch((err) => toast(err.message));
    $("#dlg-settings").close();
    // Nach dem Klick auf den Bestätigungslink in der E-Mail automatisch weiter
db?.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN" && !state.me) boot();
});

boot();
  }
  if (action === "logout") {
    if (queue.length && !confirm("Es gibt noch Änderungen, die nicht übertragen wurden. Trotzdem abmelden? Sie gehen dann verloren.")) return;
    clearOfflineData();
    await db.auth.signOut().catch(() => {});
    state.me = null;
    document.querySelectorAll("dialog[open]").forEach((d) => d.close());
    stopEvents();
    state.family = null;
    show("view-auth");
  }
});

// --- Kurze Hinweise -----------------------------------------------------------
let toastTimer = null;
function toast(message, action = null, duration = 4000) {
  const box = $("#toast");
  box.replaceChildren(el("span", {}, message));
  if (action) {
    box.append(
      el("button", { type: "button", onclick: () => { hideToast(); action.run(); } }, action.label),
    );
  }
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, action ? Math.max(duration, 6000) : duration);
}
function hideToast() {
  $("#toast").hidden = true;
}

// Nach dem Klick auf den Bestätigungslink in der E-Mail automatisch weiter
db?.auth.onAuthStateChange((event) => {
  if (event === "SIGNED_IN" && !state.me) boot();
});

boot();
