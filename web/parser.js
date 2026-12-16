// Einfache Erkennung ohne KI (wird verwendet, wenn die KI nicht eingerichtet ist,
// und um Antworten der KI nachzubessern).
//
// "Ich brauche Butter vom Spar, Cornflakes und Schinken"
//   -> Butter (Spar), Cornflakes, Schinken
// "Wir brauchen Mehl und Zucker vom Spar"
//   -> Mehl (Spar), Zucker (Spar)
// "Vom Hofer brauche ich Milch und Brot, und Äpfel"
//   -> Milch (Hofer), Brot (Hofer), Äpfel

export const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const nameKey = (s) => clean(s).toLocaleLowerCase("de-AT");
export const niceName = (s) => {
  const c = clean(s);
  return c ? c.charAt(0).toLocaleUpperCase("de-AT") + c.slice(1) : "";
};

// Bekannte Supermärkte in Österreich/Deutschland (zusätzlich zu den eigenen der Familie)
export const COMMON_STORES = [
  "Spar", "Eurospar", "Interspar", "Billa", "Billa Plus", "Hofer", "Lidl", "Penny", "Merkur",
  "MPreis", "Unimarkt", "Nah&Frisch", "Nah und Frisch", "Sutterlüty", "Metro", "DM", "Bipa",
  "Müller", "Aldi", "Rewe", "Edeka", "Kaufland", "Netto", "Norma", "Denns", "Bäcker",
  "Fleischer", "Metzger", "Markt", "Apotheke", "Drogerie", "Ikea",
];

const SPACE = "[\\s\\u00a0]+";
const FILLERS = [
  // "ich brauche", "wir bräuchten", "brauche ich", "kauf bitte" …
  new RegExp(`\\b(?:ich|wir|du|ihr)${SPACE}(?:brauche|brauchen|bräuchte|bräuchten|benötige|benötigen|hätte${SPACE}gern|hätten${SPACE}gern|hätte${SPACE}gerne|hätten${SPACE}gerne|möchte|möchten|will|wollen|kaufe|kaufen)\\b`, "giu"),
  new RegExp(`\\b(?:brauche|brauchen|bräuchte|bräuchten|benötige|benötigen|kaufe|kaufen|kauf|hol|hole|holen|nimm|nehmt|bring|bringt)${SPACE}(?:ich|wir|du|ihr|bitte|mal|noch)\\b`, "giu"),
  /\b(?:bitte|noch|auch|dann|außerdem|ausserdem|und zwar|danke|also|ähm|äh|mal|wir|ich|brauchen|brauche|bräuchten|kaufen|kauf|hol|holen|nimm|einkaufen|auf die liste|auf die einkaufsliste|setz|setze|schreib|schreibe)\b/giu,
];
const ARTICLES = /^(?:ein paar|ein|eine|einen|einem|einer|der|die|das|den|dem|des|etwas|paar|bisschen|ein bisschen)\s+/iu;
const STORE_WORDS = "vom|von|beim|bei|im|in der|in dem|aus dem|aus der|am|vom markt";
const SEPARATORS = /\s*(?:,|;|\.|\bund\b|\bsowie\b|\bplus\b|&|\+|\boder\b|\bdazu\b)\s*/iu;

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Sucht "vom Spar", "beim Hofer" usw. Bekannte Supermärkte werden auch erkannt, wenn
 * danach ohne Komma weitergesprochen wird ("Butter vom Spar Cornflakes und Schinken").
 */
function findStoreMentions(text, stores) {
  const names = [...stores].sort((a, b) => b.length - a.length).map(escapeRegExp);
  const known = new RegExp(`\\b(?:${STORE_WORDS})\\s+(${names.join("|")})(?=$|[\\s,;.!?])`, "giu");
  const mentions = [];
  for (const m of text.matchAll(known)) mentions.push({ start: m.index, end: m.index + m[0].length, store: m[1] });
  // Unbekannter Supermarkt: "vom Feinkostladen" am Ende eines Satzteils
  const unknown = new RegExp(`\\b(?:vom|beim|bei)\\s+([\\p{L}&-]+)(?=\\s*(?:$|[,;.!?]))`, "giu");
  for (const m of text.matchAll(unknown)) {
    if (!mentions.some((x) => m.index < x.end && m.index + m[0].length > x.start)) {
      mentions.push({ start: m.index, end: m.index + m[0].length, store: m[1] });
    }
  }
  return mentions.sort((a, b) => a.start - b.start);
}

function splitNames(segment) {
  return segment
    .split(SEPARATORS)
    .map((p) => clean(p).replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, ""))
    .map((p) => clean(p.replace(ARTICLES, "")))
    .filter((p) => p && !/^(?:und|oder|sowie|plus)$/i.test(p));
}

export function parseShoppingText(input, knownStores = []) {
  let text = ` ${clean(input)} `;
  for (const filler of FILLERS) text = text.replace(filler, " ");
  text = clean(text);

  const allStores = [...new Set([...knownStores, ...COMMON_STORES])];
  const storeByKey = new Map();
  for (const s of COMMON_STORES) storeByKey.set(nameKey(s), s);
  for (const s of knownStores) storeByKey.set(nameKey(s), s); // eigene Schreibweise zuerst
  const normalizeStore = (s) => storeByKey.get(nameKey(s)) ?? niceName(s);

  // Text in Satzteile mit Supermarkt zerlegen
  const mentions = findStoreMentions(text, allStores);
  const parts = []; // { text, store }
  let pos = 0;
  for (const m of mentions) {
    const before = text.slice(pos, m.start);
    // Steht der Supermarkt am Anfang ("vom Hofer Milch und Brot"), gilt er für das Folgende
    if (!clean(before.replace(/[,;.]/g, "")) || /[,;.]\s*$/.test(before)) {
      if (clean(before)) parts.push({ text: before, store: null });
      parts.push({ text: null, store: normalizeStore(m.store), forward: true });
    } else {
      // Sonst gilt er für alles seit dem letzten Komma: "Mehl und Zucker vom Spar"
      const lastComma = Math.max(before.lastIndexOf(","), before.lastIndexOf(";"), before.lastIndexOf("."));
      if (lastComma >= 0) parts.push({ text: before.slice(0, lastComma), store: null });
      parts.push({ text: before.slice(lastComma + 1), store: normalizeStore(m.store) });
    }
    pos = m.end;
  }
  parts.push({ text: text.slice(pos), store: null });

  // "forward": Supermarkt gilt für den nächsten Satzteil (bis zum nächsten Komma)
  const resolved = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.forward) {
      const next = parts[i + 1];
      if (next && next.text != null) {
        const cut = next.text.search(/[,;.]/);
        const own = cut >= 0 ? next.text.slice(0, cut) : next.text;
        resolved.push({ text: own, store: next.store ?? p.store });
        next.text = cut >= 0 ? next.text.slice(cut + 1) : "";
      }
      continue;
    }
    resolved.push(p);
  }

  const seen = new Set();
  const items = [];
  for (const part of resolved) {
    for (const raw of splitNames(part.text ?? "")) {
      const name = niceName(raw);
      const k = nameKey(name);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      items.push({ name, store: part.store || null });
    }
  }
  return items;
}

/**
 * Antworten der KI nachbessern: Steht in einem Namen noch "und", ein Komma oder
 * "vom Spar", wird er mit der einfachen Erkennung weiter zerlegt.
 */
export function tidyItems(items, knownStores = []) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    let parts = [{ name: niceName(item.name), store: item.store ? niceName(item.store) : null }];
    if (/,|;|\bund\b|\bsowie\b|\b(?:vom|beim)\b|\b(?:brauche|brauchen)\b/iu.test(item.name)) {
      const again = parseShoppingText(item.name, knownStores);
      if (again.length) parts = again.map((p) => ({ name: p.name, store: p.store ?? parts[0].store }));
    }
    for (const p of parts) {
      const k = nameKey(p.name);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}
