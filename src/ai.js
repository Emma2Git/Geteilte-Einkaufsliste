// Sprachfunktion: Aus einem gesprochenen Satz wie
// "Ich brauche Butter vom Spar, Cornflakes und Schinken"
// wird eine Liste von Produkten, jeweils mit (optionalem) Supermarkt.
//
// Mit ANTHROPIC_API_KEY versteht Claude den Satz. Ohne Schlüssel greift eine
// einfache Regel-Erkennung, damit die App trotzdem funktioniert.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { cleanName, displayName, nameKey } from "./text.js";

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-5";

const ShoppingSchema = z.object({
  items: z.array(
    z.object({
      name: z.string(),
      store: z.string().nullable(),
    }),
  ),
});

const SYSTEM_PROMPT = `Du hilfst einer Familie in Österreich mit ihrer gemeinsamen Einkaufsliste.
Du bekommst einen gesprochenen oder getippten Satz (oft per Spracherkennung, also mit kleinen Fehlern) und machst daraus eine Liste von Produkten.

Regeln:
- Jedes Produkt wird ein eigener Eintrag. "Cornflakes und Schinken" sind zwei Einträge.
- Produktnamen kurz und so, wie man sie auf einen Einkaufszettel schreibt: Großgeschrieben, ohne Artikel und ohne Füllwörter ("ich brauche", "bitte", "noch").
- Mengenangaben, die zum Produkt gehören, bleiben dabei ("2 Liter Milch", "6 Eier").
- "store" ist der Supermarkt, wenn er für dieses Produkt genannt wurde (z.B. "Butter vom Spar" -> store "Spar"). Wurde kein Supermarkt genannt, ist store null. Übertrage einen Supermarkt nicht auf andere Produkte, außer der Satz sagt es eindeutig (z.B. "vom Hofer brauche ich Milch und Brot" -> beide "Hofer").
- Wenn ein Produkt oder Supermarkt in den bekannten Listen schon vorkommt (auch mit anderer Schreibweise), verwende genau die bekannte Schreibweise.
- Gibt es im Text kein Produkt, gib eine leere Liste zurück.`;

let client = null;
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) return null;
  client ??= new Anthropic();
  return client;
}

export function aiAvailable() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

/**
 * @param {string} text  Der gesprochene/getippte Satz.
 * @param {{knownItems: string[], knownStores: string[]}} context
 * @returns {Promise<{items: {name: string, store: string|null}[], source: "claude"|"regeln"}>}
 */
export async function parseShoppingText(text, { knownItems = [], knownStores = [] } = {}) {
  const input = cleanName(text, 1000);
  if (!input) return { items: [], source: "regeln" };

  const anthropic = getClient();
  if (anthropic) {
    try {
      const items = await parseWithClaude(anthropic, input, knownItems, knownStores);
      return { items: tidy(items), source: "claude" };
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError) {
        console.error("Claude: API-Schlüssel ungültig – nutze einfache Erkennung.");
      } else if (error instanceof Anthropic.RateLimitError) {
        console.error("Claude: zu viele Anfragen – nutze einfache Erkennung.");
      } else if (error instanceof Anthropic.APIError) {
        console.error(`Claude-Fehler ${error.status}: ${error.message}`);
      } else {
        console.error("Claude nicht erreichbar:", error?.message ?? error);
      }
    }
  }
  return { items: tidy(parseWithRules(input, knownStores)), source: "regeln" };
}

async function parseWithClaude(anthropic, input, knownItems, knownStores) {
  const context =
    `Bekannte Produkte: ${knownItems.slice(0, 300).join(", ") || "(noch keine)"}\n` +
    `Bekannte Supermärkte: ${knownStores.slice(0, 50).join(", ") || "(noch keine)"}`;

  const response = await anthropic.beta.messages.parse({
    model: MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(ShoppingSchema) },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: `${context}\n\nText:\n${input}` }],
  });

  if (response.stop_reason === "refusal") throw new Error("Anfrage wurde abgelehnt");
  if (!response.parsed_output) throw new Error("Antwort konnte nicht gelesen werden");
  return response.parsed_output.items;
}

// ---------------------------------------------------------------------------
// Einfache Regel-Erkennung (ohne KI)
// ---------------------------------------------------------------------------

const FILLERS = [
  /\b(ich|wir) (brauche|brauchen|bräuchte|bräuchten|hätte gern|hätten gern|möchte|möchten)\b/gi,
  /\b(bitte|noch|auch|dann|außerdem|ausserdem|und zwar)\b/gi,
  /\bkauf(e|t)?\b/gi,
];
const STORE_PATTERN = /\s+(?:vom|von|beim|bei|im|aus dem|aus der|in der)\s+(.+)$/i;
const ARTICLES = /^(?:ein|eine|einen|einem|der|die|das|den|etwas|paar|ein paar)\s+/i;

export function parseWithRules(input, knownStores = []) {
  let text = ` ${input} `;
  for (const filler of FILLERS) text = text.replace(filler, " ");
  const parts = text
    .split(/,|;|\.|\bund\b|\bsowie\b/i)
    .map((p) => cleanName(p))
    .filter(Boolean);

  const storeByKey = new Map(knownStores.map((s) => [nameKey(s), s]));
  const items = [];
  for (const part of parts) {
    let name = part;
    let store = null;
    const match = name.match(STORE_PATTERN);
    if (match) {
      store = cleanName(match[1].replace(ARTICLES, ""));
      name = name.slice(0, match.index);
    }
    name = cleanName(name.replace(ARTICLES, ""));
    if (!name) continue;
    if (store) store = storeByKey.get(nameKey(store)) ?? displayName(store);
    items.push({ name, store });
  }
  return items;
}

function tidy(items) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const name = displayName(item.name);
    const key = nameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const store = item.store ? displayName(item.store) : null;
    result.push({ name, store: store || null });
  }
  return result;
}
