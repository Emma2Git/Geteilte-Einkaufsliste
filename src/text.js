// Hilfsfunktionen für Namen von Produkten und Supermärkten.

/** Entfernt überflüssige Leerzeichen und begrenzt die Länge. */
export function cleanName(value, maxLength = 60) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().slice(0, maxLength);
}

/**
 * Schlüssel für den Vergleich: Groß-/Kleinschreibung und Leerzeichen spielen
 * keine Rolle. "Gurke", "gurke" und "  GURKE " ergeben denselben Schlüssel.
 */
export function nameKey(value) {
  return cleanName(value).toLocaleLowerCase("de-AT");
}

/** Erster Buchstabe groß, der Rest bleibt so, wie er eingegeben wurde. */
export function displayName(value) {
  const name = cleanName(value);
  if (!name) return "";
  return name.charAt(0).toLocaleUpperCase("de-AT") + name.slice(1);
}

/** Familien-Code: 6 Zeichen ohne leicht verwechselbare Zeichen (0/O, 1/I/L). */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function generateJoinCode(randomBytes) {
  const bytes = randomBytes(6);
  let code = "";
  for (const b of bytes) code += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return code;
}

/** Codes werden ohne Leerzeichen/Bindestriche und in Großbuchstaben verglichen. */
export function normalizeJoinCode(value) {
  if (typeof value !== "string") return "";
  return value.replace(/[\s-]/g, "").toUpperCase();
}
