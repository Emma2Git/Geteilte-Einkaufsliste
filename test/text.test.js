import { test } from "node:test";
import assert from "node:assert/strict";
import { nameKey, displayName, normalizeJoinCode } from "../src/text.js";
import { parseWithRules } from "../src/ai.js";

test("Groß-/Kleinschreibung und Leerzeichen ergeben denselben Schlüssel", () => {
  assert.equal(nameKey("Gurke"), nameKey("  gURKE "));
  assert.equal(displayName("gurke"), "Gurke");
  assert.equal(normalizeJoinCode("k7m-4qx"), "K7M4QX");
});

test("Regel-Erkennung trennt Produkte und erkennt den Supermarkt", () => {
  const items = parseWithRules("Ich brauche Butter vom Spar, Cornflakes und Schinken", ["Spar"]);
  assert.deepEqual(items, [
    { name: "Butter", store: "Spar" },
    { name: "Cornflakes", store: null },
    { name: "Schinken", store: null },
  ]);
});
