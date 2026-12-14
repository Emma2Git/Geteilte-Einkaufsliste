// Einfache Erkennung ohne KI (wird verwendet, wenn die KI nicht eingerichtet ist).
// "Ich brauche Butter vom Spar, Cornflakes und Schinken"
//   -> [{name: "Butter", store: "Spar"}, {name: "Cornflakes", store: null}, {name: "Schinken", store: null}]

const FILLERS = [
  /\b(ich|wir) (brauche|brauchen|bräuchte|bräuchten|hätte gern|hätten gern|möchte|möchten)\b/gi,
  /\b(bitte|noch|auch|dann|außerdem|ausserdem|und zwar)\b/gi,
  /\bkauf(e|t)?\b/gi,
];
const STORE_PATTERN = /\s+(?:vom|von|beim|bei|im|aus dem|aus der|in der)\s+(.+)$/i;
const ARTICLES = /^(?:ein paar|ein|eine|einen|einem|der|die|das|den|etwas|paar)\s+/i;

export const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const nameKey = (s) => clean(s).toLocaleLowerCase("de-AT");
export const niceName = (s) => {
  const c = clean(s);
  return c ? c.charAt(0).toLocaleUpperCase("de-AT") + c.slice(1) : "";
};

export function parseShoppingText(input, knownStores = []) {
  let text = ` ${clean(input)} `;
  for (const filler of FILLERS) text = text.replace(filler, " ");
  const storeByKey = new Map(knownStores.map((s) => [nameKey(s), s]));
  const seen = new Set();
  const items = [];
  for (const raw of text.split(/,|;|\.|\bund\b|\bsowie\b/i)) {
    let name = clean(raw);
    let store = null;
    const match = name.match(STORE_PATTERN);
    if (match) {
      store = clean(match[1].replace(ARTICLES, ""));
      name = name.slice(0, match.index);
    }
    name = niceName(name.replace(ARTICLES, ""));
    if (!name || seen.has(nameKey(name))) continue;
    seen.add(nameKey(name));
    if (store) store = storeByKey.get(nameKey(store)) ?? niceName(store);
    items.push({ name, store: store || null });
  }
  return items;
}
