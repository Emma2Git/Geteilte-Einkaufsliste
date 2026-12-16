import { test } from "node:test";
import assert from "node:assert/strict";
import { parseShoppingText, nameKey, tidyItems } from "../web/parser.js";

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

const show = (items) => items.map((i) => i.name + (i.store ? ` [${i.store}]` : "")).join(" | ");

test("Supermarkt am Ende gilt für alle Produkte davor", () => {
  assert.equal(show(parseShoppingText("wir brauchen Mehl und Zucker vom Spar")), "Mehl [Spar] | Zucker [Spar]");
});

test("Supermarkt ohne Komma danach", () => {
  assert.equal(
    show(parseShoppingText("Ich brauche Butter vom Spar Cornflakes und Schinken")),
    "Butter [Spar] | Cornflakes | Schinken",
  );
});

test("Supermarkt am Anfang", () => {
  assert.equal(show(parseShoppingText("vom Hofer brauche ich Milch und Brot, und Äpfel")), "Milch [Hofer] | Brot [Hofer] | Äpfel");
});

test("Mehrere Supermärkte und Mengen", () => {
  assert.equal(show(parseShoppingText("Bananen vom Billa und Brot vom Bäcker")), "Bananen [Billa] | Brot [Bäcker]");
  assert.equal(show(parseShoppingText("2 Liter Milch, 6 Eier und ein Joghurt")), "2 Liter Milch | 6 Eier | Joghurt");
});

test("KI-Antwort wird nachgebessert", () => {
  assert.equal(show(tidyItems([{ name: "wir brauchen Mehl und Zucker", store: "Spar" }])), "Mehl [Spar] | Zucker [Spar]");
});
