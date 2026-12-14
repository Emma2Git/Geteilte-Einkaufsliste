import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server.js";

delete process.env.ANTHROPIC_API_KEY; // Tests ohne KI

function client(base) {
  let cookie = "";
  return async (path, method = "GET", body) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), cookie },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return { status: res.status, data: await res.json().catch(() => null) };
  };
}

test("Familie, gemeinsame Liste und Gedächtnis ohne Doppelte", async (t) => {
  const { app } = createApp({ dbFile: ":memory:" });
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const anna = client(base);
  const ben = client(base);

  assert.equal((await anna("/register", "POST", { username: "anna", password: "geheim123", displayName: "Anna" })).status, 201);
  assert.equal((await ben("/register", "POST", { username: "Ben", password: "geheim123" })).status, 201);
  assert.equal((await ben("/register", "POST", { username: "ben", password: "xxxxxx" })).status, 409);

  const { data: fam } = await anna("/families", "POST", { name: "Familie Test" });
  assert.match(fam.code, /^[A-Z0-9]{6}$/);
  assert.equal((await ben("/families/join", "POST", { code: "falsch" })).status, 404);
  assert.equal((await ben("/families/join", "POST", { code: fam.code.toLowerCase() })).status, 200);

  // Anna fügt Gurke hinzu, Ben sieht sie
  assert.equal((await anna("/items", "POST", { name: "gurke" })).status, 201);
  let state = (await ben("/state")).data;
  assert.equal(state.items[0].name, "Gurke");
  assert.deepEqual(state.members.sort(), ["Anna", "ben"]);

  // Doppelt auf der Liste geht nicht, egal wie geschrieben
  assert.equal((await ben("/items", "POST", { name: "GURKE" })).status, 409);

  // Erledigt -> nochmal hinzufügen geht, Gedächtnis bleibt bei einem Eintrag
  await anna(`/items/${state.items[0].id}`, "PATCH", { done: true });
  assert.equal((await ben("/items", "POST", { name: " GURKE ", store: "spar" })).status, 201);
  state = (await anna("/state")).data;
  assert.equal(state.memory.filter((m) => m.name.toLowerCase() === "gurke").length, 1);
  assert.equal(state.memory[0].use_count, 2);
  assert.equal(state.items.length, 1); // die abgehakte Gurke wurde wieder offen, nicht doppelt
  assert.equal(state.items[0].done, false);
  assert.deepEqual(state.stores, ["Spar"]);

  // Sprachfunktion (Regel-Erkennung) + mehrere auf einmal
  const voice = (await anna("/voice", "POST", { text: "Ich brauche Butter vom SPAR, Cornflakes und Schinken" })).data;
  assert.deepEqual(voice.items, [
    { name: "Butter", store: "Spar" },
    { name: "Cornflakes", store: null },
    { name: "Schinken", store: null },
  ]);
  const bulk = (await anna("/items/bulk", "POST", { items: [...voice.items, { name: "gurke" }] })).data;
  assert.equal(bulk.added.length, 3);
  assert.deepEqual(bulk.skipped, ["Gurke"]);

  // Mitgliedschaft bleibt nach Ab- und Anmelden erhalten
  await ben("/logout", "POST");
  assert.equal((await ben("/me")).status, 401);
  await ben("/login", "POST", { username: "BEN", password: "geheim123" });
  assert.equal((await ben("/me")).data.family.name, "Familie Test");
});
