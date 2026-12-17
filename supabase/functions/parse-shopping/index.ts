// Supabase Edge Function "parse-shopping"
//
// Macht aus einem gesprochenen Satz wie
//   "Ich brauche Butter vom Spar, Cornflakes und Schinken"
// eine Liste: [{name: "Butter", store: "Spar"}, {name: "Cornflakes", store: null}, ...]
//
// Benutzt die KI "Gemini" von Google (kostenloser Zugang über Google AI Studio).
// Braucht das Secret GEMINI_API_KEY (Supabase → Edge Functions → Secrets).
// Optional: GEMINI_MODEL, um ein bestimmtes Modell zu erzwingen.
import { createClient } from "npm:@supabase/supabase-js@2";

const GEMINI = "https://generativelanguage.googleapis.com/v1beta";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// So soll die Antwort der KI aussehen.
const RESPONSE_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          store: { type: ["string", "null"] },
        },
        required: ["name", "store"],
      },
    },
  },
  required: ["items"],
};

const SYSTEM_PROMPT = `Du hilfst einer Familie in Österreich mit ihrer gemeinsamen Einkaufsliste.
Du bekommst einen gesprochenen oder getippten Satz (oft per Spracherkennung: ohne Satzzeichen, mit kleinen Hör-Fehlern) und machst daraus eine Liste von Produkten.

Regeln:
- Jedes Produkt wird ein eigener Eintrag. "Mehl und Zucker" sind zwei Einträge.
- "name" ist NUR das Produkt, so wie man es auf einen Einkaufszettel schreibt: großgeschrieben, ohne Artikel, ohne Füllwörter und ohne Satzteile wie "ich brauche", "wir brauchen", "bitte", "noch", "kauf". Der Supermarkt steht nie im Namen.
- Mengenangaben, die zum Produkt gehören, bleiben dabei ("2 Liter Milch", "6 Eier").
- "store" ist der Supermarkt (oder das Geschäft), wenn einer genannt wurde, sonst null.
- Ein Supermarkt am Ende gilt für alle Produkte, die direkt davor mit "und" verbunden sind; ein Supermarkt am Anfang gilt für die Produkte danach. Produkte, die durch einen anderen Supermarkt oder einen neuen Satzteil getrennt sind, bekommen ihn nicht.
- Hör-Fehler sinnvoll korrigieren (z.B. "Butter vom Spa" -> "Spar").
- Wenn ein Produkt oder Supermarkt in den bekannten Listen schon vorkommt (auch mit anderer Schreibweise oder Ein-/Mehrzahl), verwende genau die bekannte Schreibweise.
- Gibt es im Text kein Produkt, gib eine leere Liste zurück.

Beispiele:
"wir brauchen Mehl und Zucker vom Spar" -> Mehl (Spar), Zucker (Spar)
"Ich brauche Butter vom Spar Cornflakes und Schinken" -> Butter (Spar), Cornflakes (null), Schinken (null)
"vom Hofer Milch und Brot und dann noch Äpfel" -> Milch (Hofer), Brot (Hofer), Äpfel (null)
"Bananen vom Billa und Zahnpasta beim DM" -> Bananen (Billa), Zahnpasta (DM)`;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Nur POST" }, 405);

  // Nur angemeldete Familienmitglieder dürfen die KI nutzen.
  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } },
  );
  const { data: userData } = await supabase.auth.getUser();
  if (!userData?.user) return json({ error: "Bitte melde dich an." }, 401);
  const { data: profile } = await supabase
    .from("profiles").select("family_id").eq("id", userData.user.id).single();
  if (!profile?.family_id) return json({ error: "Du bist noch in keiner Familie." }, 403);

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) return json({ error: "KI ist nicht eingerichtet (GEMINI_API_KEY fehlt)." }, 503);

  const body = await req.json().catch(() => ({}));
  const text = String(body.text ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
  if (!text) return json({ items: [] });

  // Bekannte Produkte und Supermärkte der Familie (für die richtige Schreibweise)
  const [{ data: memory }, { data: stores }] = await Promise.all([
    supabase.from("memory").select("name").order("use_count", { ascending: false }).limit(300),
    supabase.from("stores").select("name").limit(50),
  ]);
  const context =
    `Bekannte Produkte: ${(memory ?? []).map((m) => m.name).join(", ") || "(noch keine)"}\n` +
    `Bekannte Supermärkte: ${(stores ?? []).map((s) => s.name).join(", ") || "(noch keine)"}`;

  let models: string[];
  try {
    models = await pickModels(apiKey);
  } catch (error) {
    console.error(error);
    if (error instanceof KeyError) return json({ error: "Der KI-Schlüssel ist ungültig." }, 502);
    return json({ error: "Die KI ist gerade nicht erreichbar." }, 502);
  }

  // Modelle der Reihe nach probieren: ist eines überlastet oder sein
  // Gratis-Kontingent aufgebraucht, kommt das nächste dran.
  let lastStatus = 502;
  for (const model of models) {
    const res = await fetch(`${GEMINI}/${model}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts: [{ text: `${context}\n\nText:\n${text}` }] }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          responseJsonSchema: RESPONSE_SCHEMA,
        },
      }),
    }).catch((error) => {
      console.error(`${model}: ${error}`);
      return null;
    });
    if (!res) continue;
    if (!res.ok) {
      lastStatus = res.status;
      const errText = await res.text();
      console.error(`${model}: Fehler ${res.status} ${errText.slice(0, 300)}`);
      if (res.status === 401 || /API.?key/i.test(errText)) {
        return json({ error: "Der KI-Schlüssel ist ungültig." }, 502);
      }
      continue;
    }
    const items = readItems(await res.json().catch(() => null));
    if (items) return json({ items });
    console.error(`${model}: Antwort nicht lesbar`);
  }
  if (lastStatus === 429) {
    return json({ error: "Das Gratis-Kontingent der KI ist für heute aufgebraucht." }, 429);
  }
  return json({ error: "Die KI ist gerade nicht erreichbar." }, 502);
});

// Liest die Produktliste aus der Antwort von Gemini.
function readItems(data: any): { name: string; store: string | null }[] | null {
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return null;
  const raw = parts.filter((p: any) => !p.thought && typeof p.text === "string").map((p: any) => p.text).join("");
  try {
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    if (!Array.isArray(parsed?.items)) return null;
    return parsed.items
      .map((i: any) => ({
        name: String(i?.name ?? "").trim(),
        store: i?.store ? String(i.store).trim() : null,
      }))
      .filter((i: { name: string }) => i.name);
  } catch {
    return null;
  }
}

class KeyError extends Error {}

// Google bringt laufend neue Modelle heraus. Statt einen Namen fest einzutragen,
// fragen wir Google, welche "Flash"-Modelle es gibt, und nehmen die schnellen,
// günstigen zuerst ("Flash-Lite" hat das größte Gratis-Kontingent).
let cachedModels: { list: string[]; at: number } | null = null;

async function pickModels(apiKey: string): Promise<string[]> {
  const forced = Deno.env.get("GEMINI_MODEL");
  if (forced) return [forced.startsWith("models/") ? forced : `models/${forced}`];
  if (cachedModels && Date.now() - cachedModels.at < 6 * 60 * 60 * 1000) return cachedModels.list;

  const res = await fetch(`${GEMINI}/models?pageSize=1000`, { headers: { "x-goog-api-key": apiKey } });
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new KeyError(`Modell-Liste: Fehler ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  if (!res.ok) throw new Error(`Modell-Liste: Fehler ${res.status}`);
  const data = await res.json();
  const list = rankModels(
    (data.models ?? [])
      .filter((m: any) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
      .map((m: any) => String(m.name)),
  );
  if (!list.length) throw new Error("Keine passenden Gemini-Modelle gefunden");
  cachedModels = { list, at: Date.now() };
  return list;
}

export function rankModels(names: string[]): string[] {
  const version = (n: string) => Number(n.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] ?? 0);
  const unstable = (n: string) => /preview|exp|experimental|latest|\d{2}-\d{2}$|-\d{3}$/.test(n) ? 1 : 0;
  const kind = (n: string) => (/flash-lite/.test(n) ? 0 : 1);
  const usable = names.filter((n) =>
    /^models\/gemini-[\d.]+-flash(-lite)?(-[\w.-]+)?$/.test(n) &&
    !/image|audio|tts|live|thinking|native|embedding|robotics|computer/.test(n)
  );
  return usable
    .sort((a, b) =>
      unstable(a) - unstable(b) || kind(a) - kind(b) || version(b) - version(a) || a.length - b.length
    )
    .slice(0, 4);
}
