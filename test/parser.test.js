import { test } from "node:test";
import assert from "node:assert/strict";
import { parseShoppingText, nameKey } from "../web/parser.js";

test("Groß-/Kleinschreibung egal", () => {
  assert.equal(nameKey("Gurke"), nameKey("  gURKE "));
});

test("Produkte und Supermarkt werden erkannt", () => {
  assert.deepEqual(parseShoppingText("Ich brauche Butter vom SPAR, Cornflakes und Schinken", ["Spar"]), [
    { name: "Butter", store: "Spar" },
    { name: "Cornflakes", store: null },
    { name: "Schinken", store: null },
  ]);
});

test("Doppelte im selben Satz nur einmal", () => {
  assert.deepEqual(parseShoppingText("gurke und Gurke"), [{ name: "Gurke", store: null }]);
});
