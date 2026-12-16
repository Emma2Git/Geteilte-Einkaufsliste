// Supabase Edge Function "parse-shopping"
//
// Macht aus einem gesprochenen Satz wie
//   "Ich brauche Butter vom Spar, Cornflakes und Schinken"
// eine Liste: [{name: "Butter", store: "Spar"}, {name: "Cornflakes", store: null}, ...]
//
// Braucht das Secret ANTHROPIC_API_KEY (Supabase → Edge Functions → Secrets).
import Anthropic from "npm:@anthropic-ai/sdk@1.20.0";
import { betaZodOutputFormat } from "npm:@anthropic-ai/sdk@1.20.0/helpers/beta/zod";
import { z } from "npm:zod@4.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = Deno.env.get("CLAUDE_MODEL") ?? "claude-opus-5-5";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const ShoppingSchema = z.object({
  items: z.array(z.object({ name: z.string(), store: z.string().nullable() })),
});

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

  if (!Deno.env.get("ANTHROPIC_API_KEY")) {
    return json({ error: "KI ist nicht eingerichtet (ANTHROPIC_API_KEY fehlt)." }, 503);
  }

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

  const anthropic = new Anthropic();
  try {
    const response = await anthropic.beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(ShoppingSchema) },
      system: SYSTEM_PROMPT,
      messages: [{ role: "user", content: `${context}\n\nText:\n${text}` }],
    });
    if (response.stop_reason === "refusal" || !response.parsed_output) {
      return json({ error: "Die KI konnte den Satz nicht verstehen." }, 502);
    }
    return json({ items: response.parsed_output.items });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) {
      console.error("API-Schlüssel ungültig");
      return json({ error: "Der KI-Schlüssel ist ungültig." }, 502);
    }
    if (error instanceof Anthropic.RateLimitError) {
      return json({ error: "Die KI ist gerade überlastet. Bitte gleich nochmal versuchen." }, 429);
    }
    if (error instanceof Anthropic.APIError) {
      console.error(`Claude-Fehler ${error.status}: ${error.message}`);
    } else {
      console.error(error);
    }
    return json({ error: "Die KI ist gerade nicht erreichbar." }, 502);
  }
});
