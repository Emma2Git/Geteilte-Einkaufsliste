// Server der geteilten Einkaufsliste.
import express from "express";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "./db.js";
import { aiAvailable, parseShoppingText } from "./ai.js";
import {
  cleanName,
  displayName,
  generateJoinCode,
  nameKey,
  normalizeJoinCode,
} from "./text.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SESSION_COOKIE = "sid";
const SESSION_MAX_AGE_DAYS = 400; // so lange bleibt man angemeldet (Browser-Höchstwert)

export function createApp({ dbFile }) {
  const db = openDatabase(dbFile);
  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(express.json({ limit: "20kb" }));
  app.use((req, res, next) => {
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Referrer-Policy", "same-origin");
    res.set("X-Frame-Options", "DENY");
    next();
  });

  // --- Echtzeit: alle Geräte einer Familie bekommen Bescheid -----------------
  const listeners = new Map(); // familyId -> Set<res>
  function notifyFamily(familyId) {
    for (const res of listeners.get(familyId) ?? []) res.write(`event: changed\ndata: {}\n\n`);
  }

  // --- Hilfsfunktionen ---------------------------------------------------------
  const q = {
    userById: db.prepare("SELECT id, username, display_name, family_id FROM users WHERE id = ?"),
    userByName: db.prepare("SELECT * FROM users WHERE username = ?"),
    insertUser: db.prepare(
      "INSERT INTO users (username, display_name, password_hash) VALUES (?, ?, ?)",
    ),
    insertSession: db.prepare("INSERT INTO sessions (token, user_id) VALUES (?, ?)"),
    sessionUser: db.prepare(
      `SELECT u.id, u.username, u.display_name, u.family_id FROM sessions s
       JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    ),
    deleteSession: db.prepare("DELETE FROM sessions WHERE token = ?"),
    familyById: db.prepare("SELECT id, name, join_code FROM families WHERE id = ?"),
    familyByCode: db.prepare("SELECT id, name, join_code FROM families WHERE join_code = ?"),
    insertFamily: db.prepare("INSERT INTO families (name, join_code, created_by) VALUES (?, ?, ?)"),
    setFamily: db.prepare("UPDATE users SET family_id = ? WHERE id = ?"),
    members: db.prepare(
      "SELECT id, display_name FROM users WHERE family_id = ? ORDER BY display_name COLLATE NOCASE",
    ),
    items: db.prepare(
      `SELECT i.id, i.name, i.store, i.done, i.created_at, u.display_name AS added_by
       FROM items i LEFT JOIN users u ON u.id = i.added_by
       WHERE i.family_id = ? ORDER BY i.done, i.id DESC`,
    ),
    itemById: db.prepare("SELECT * FROM items WHERE id = ? AND family_id = ?"),
    openItemByKey: db.prepare(
      "SELECT id FROM items WHERE family_id = ? AND name_key = ? AND done = 0",
    ),
    doneItemByKey: db.prepare(
      "SELECT id FROM items WHERE family_id = ? AND name_key = ? AND done = 1 LIMIT 1",
    ),
    reviveItem: db.prepare(
      `UPDATE items SET done = 0, done_at = NULL, store = ?, added_by = ?, created_at = datetime('now')
       WHERE id = ?`,
    ),
    insertItem: db.prepare(
      "INSERT INTO items (family_id, name, name_key, store, added_by) VALUES (?, ?, ?, ?, ?)",
    ),
    memory: db.prepare(
      `SELECT id, name, use_count, last_store FROM memory WHERE family_id = ?
       ORDER BY use_count DESC, name COLLATE NOCASE`,
    ),
    memoryByKey: db.prepare("SELECT name FROM memory WHERE family_id = ? AND name_key = ?"),
    upsertMemory: db.prepare(
      `INSERT INTO memory (family_id, name, name_key, last_store) VALUES (?, ?, ?, ?)
       ON CONFLICT (family_id, name_key) DO UPDATE SET
         use_count = use_count + 1,
         last_used = datetime('now'),
         last_store = COALESCE(excluded.last_store, memory.last_store)`,
    ),
    setMemoryStore: db.prepare(
      "UPDATE memory SET last_store = ? WHERE family_id = ? AND name_key = ?",
    ),
    deleteMemory: db.prepare("DELETE FROM memory WHERE id = ? AND family_id = ?"),
    stores: db.prepare("SELECT name FROM stores WHERE family_id = ? ORDER BY name COLLATE NOCASE"),
    storeByKey: db.prepare("SELECT name FROM stores WHERE family_id = ? AND name_key = ?"),
    insertStore: db.prepare(
      "INSERT INTO stores (family_id, name, name_key) VALUES (?, ?, ?) ON CONFLICT DO NOTHING",
    ),
  };

  function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(password, salt, 64);
    return `${salt.toString("hex")}:${hash.toString("hex")}`;
  }
  function checkPassword(password, stored) {
    const [saltHex, hashHex] = stored.split(":");
    const expected = Buffer.from(hashHex, "hex");
    const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
    return crypto.timingSafeEqual(expected, actual);
  }

  function startSession(req, res, userId) {
    const token = crypto.randomBytes(32).toString("hex");
    q.insertSession.run(token, userId);
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: req.secure,
      maxAge: SESSION_MAX_AGE_DAYS * 24 * 60 * 60 * 1000,
      path: "/",
    });
  }

  function readCookie(req, name) {
    const header = req.headers.cookie ?? "";
    for (const part of header.split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === name) return decodeURIComponent(v.join("="));
    }
    return null;
  }

  /** Bekannten Supermarkt in seiner gespeicherten Schreibweise liefern (oder neu anlegen). */
  function rememberStore(familyId, rawStore) {
    const store = displayName(cleanName(rawStore, 40));
    if (!store) return null;
    const key = nameKey(store);
    const existing = q.storeByKey.get(familyId, key);
    if (existing) return existing.name;
    q.insertStore.run(familyId, store, key);
    return store;
  }

  function addItem(familyId, userId, rawName, rawStore) {
    const typed = displayName(rawName);
    const key = nameKey(typed);
    if (!key) return { error: "Bitte gib ein Produkt ein." };
    if (q.openItemByKey.get(familyId, key)) {
      return { duplicate: true, name: q.memoryByKey.get(familyId, key)?.name ?? typed };
    }
    // Das Gehirn kennt das Produkt schon? Dann dessen Schreibweise verwenden.
    const name = q.memoryByKey.get(familyId, key)?.name ?? typed;
    const store = rawStore ? rememberStore(familyId, rawStore) : null;
    q.upsertMemory.run(familyId, name, key, store);
    // Steht es noch abgehakt auf der Liste? Dann wieder als offen markieren statt doppelt.
    const done = q.doneItemByKey.get(familyId, key);
    if (done) {
      q.reviveItem.run(store, userId, done.id);
      return { id: done.id, name, store };
    }
    const { lastInsertRowid } = q.insertItem.run(familyId, name, key, store, userId);
    return { id: Number(lastInsertRowid), name, store };
  }

  // --- Anmeldung ---------------------------------------------------------------
  const failedLogins = new Map(); // einfacher Schutz gegen Passwort-Raten
  function tooManyAttempts(key) {
    const entry = failedLogins.get(key);
    if (!entry) return false;
    if (Date.now() - entry.since > 15 * 60 * 1000) {
      failedLogins.delete(key);
      return false;
    }
    return entry.count >= 10;
  }
  function noteFailure(key) {
    const entry = failedLogins.get(key) ?? { count: 0, since: Date.now() };
    entry.count += 1;
    failedLogins.set(key, entry);
  }

  function requireUser(req, res, next) {
    const token = readCookie(req, SESSION_COOKIE);
    const user = token ? q.sessionUser.get(token) : null;
    if (!user) return res.status(401).json({ error: "Bitte melde dich an." });
    req.user = user;
    req.sessionToken = token;
    next();
  }
  function requireFamily(req, res, next) {
    if (!req.user.family_id) return res.status(403).json({ error: "Du bist noch in keiner Familie." });
    next();
  }

  app.post("/api/register", (req, res) => {
    const username = cleanName(req.body?.username, 40).toLocaleLowerCase("de-AT");
    const name = cleanName(req.body?.displayName, 40) || username;
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!/^[\p{L}\p{N}._-]{3,40}$/u.test(username)) {
      return res.status(400).json({
        error: "Der Benutzername braucht mindestens 3 Zeichen (Buchstaben, Zahlen, . _ -).",
      });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: "Das Passwort braucht mindestens 6 Zeichen." });
    }
    if (q.userByName.get(username)) {
      return res.status(409).json({ error: "Diesen Benutzernamen gibt es schon." });
    }
    const { lastInsertRowid } = q.insertUser.run(username, name, hashPassword(password));
    startSession(req, res, Number(lastInsertRowid));
    res.status(201).json({ ok: true });
  });

  app.post("/api/login", (req, res) => {
    const username = cleanName(req.body?.username, 40).toLocaleLowerCase("de-AT");
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const limitKey = `${req.ip}|${username}`;
    if (tooManyAttempts(limitKey)) {
      return res.status(429).json({ error: "Zu viele Versuche. Bitte warte 15 Minuten." });
    }
    const user = q.userByName.get(username);
    if (!user || !checkPassword(password, user.password_hash)) {
      noteFailure(limitKey);
      return res.status(401).json({ error: "Benutzername oder Passwort stimmt nicht." });
    }
    failedLogins.delete(limitKey);
    startSession(req, res, user.id);
    res.json({ ok: true });
  });

  app.post("/api/logout", requireUser, (req, res) => {
    q.deleteSession.run(req.sessionToken);
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.json({ ok: true });
  });

  app.get("/api/me", requireUser, (req, res) => {
    const family = req.user.family_id ? q.familyById.get(req.user.family_id) : null;
    res.json({
      user: { id: req.user.id, username: req.user.username, displayName: req.user.display_name },
      family: family ? { id: family.id, name: family.name, code: family.join_code } : null,
      aiAvailable: aiAvailable(),
    });
  });

  // --- Familien ----------------------------------------------------------------
  app.post("/api/families", requireUser, (req, res) => {
    if (req.user.family_id) return res.status(409).json({ error: "Du bist schon in einer Familie." });
    const name = cleanName(req.body?.name, 40);
    if (!name) return res.status(400).json({ error: "Bitte gib einen Namen für die Familie ein." });
    let code;
    do code = generateJoinCode(crypto.randomBytes);
    while (q.familyByCode.get(code));
    const { lastInsertRowid } = q.insertFamily.run(name, code, req.user.id);
    q.setFamily.run(Number(lastInsertRowid), req.user.id);
    res.status(201).json({ ok: true, code });
  });

  app.post("/api/families/join", requireUser, (req, res) => {
    if (req.user.family_id) return res.status(409).json({ error: "Du bist schon in einer Familie." });
    const limitKey = `join|${req.ip}`;
    if (tooManyAttempts(limitKey)) {
      return res.status(429).json({ error: "Zu viele Versuche. Bitte warte 15 Minuten." });
    }
    const family = q.familyByCode.get(normalizeJoinCode(req.body?.code));
    if (!family) {
      noteFailure(limitKey);
      return res.status(404).json({ error: "Diesen Familien-Code gibt es nicht." });
    }
    q.setFamily.run(family.id, req.user.id);
    notifyFamily(family.id);
    res.json({ ok: true, name: family.name });
  });

  app.post("/api/families/leave", requireUser, requireFamily, (req, res) => {
    const familyId = req.user.family_id;
    q.setFamily.run(null, req.user.id);
    notifyFamily(familyId);
    res.json({ ok: true });
  });

  // --- Liste & Gehirn ----------------------------------------------------------
  app.get("/api/state", requireUser, requireFamily, (req, res) => {
    const familyId = req.user.family_id;
    res.json({
      items: q.items.all(familyId).map((i) => ({ ...i, done: Boolean(i.done) })),
      memory: q.memory.all(familyId),
      stores: q.stores.all(familyId).map((s) => s.name),
      members: q.members.all(familyId).map((m) => m.display_name),
    });
  });

  app.post("/api/items", requireUser, requireFamily, (req, res) => {
    const result = addItem(req.user.family_id, req.user.id, req.body?.name, req.body?.store);
    if (result.error) return res.status(400).json(result);
    if (result.duplicate) {
      return res.status(409).json({ error: `${result.name} steht schon auf der Liste.` });
    }
    notifyFamily(req.user.family_id);
    res.status(201).json(result);
  });

  // Mehrere Produkte auf einmal (z.B. von der Sprachfunktion)
  app.post("/api/items/bulk", requireUser, requireFamily, (req, res) => {
    const list = Array.isArray(req.body?.items) ? req.body.items.slice(0, 50) : [];
    const added = [];
    const skipped = [];
    db.exec("BEGIN");
    try {
      for (const entry of list) {
        const result = addItem(req.user.family_id, req.user.id, entry?.name, entry?.store);
        if (result.duplicate) skipped.push(result.name);
        else if (!result.error) added.push(result);
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (added.length) notifyFamily(req.user.family_id);
    res.json({ added, skipped });
  });

  app.patch("/api/items/:id", requireUser, requireFamily, (req, res) => {
    const familyId = req.user.family_id;
    const item = q.itemById.get(Number(req.params.id), familyId);
    if (!item) return res.status(404).json({ error: "Diesen Eintrag gibt es nicht mehr." });
    if ("store" in (req.body ?? {})) {
      const store = req.body.store ? rememberStore(familyId, req.body.store) : null;
      db.prepare("UPDATE items SET store = ? WHERE id = ?").run(store, item.id);
      if (store) q.setMemoryStore.run(store, familyId, item.name_key);
    }
    if ("done" in (req.body ?? {})) {
      const done = req.body.done ? 1 : 0;
      db.prepare(
        "UPDATE items SET done = ?, done_at = CASE WHEN ? THEN datetime('now') END WHERE id = ?",
      ).run(done, done, item.id);
    }
    notifyFamily(familyId);
    res.json({ ok: true });
  });

  app.delete("/api/items/:id", requireUser, requireFamily, (req, res) => {
    db.prepare("DELETE FROM items WHERE id = ? AND family_id = ?").run(
      Number(req.params.id),
      req.user.family_id,
    );
    notifyFamily(req.user.family_id);
    res.json({ ok: true });
  });

  app.post("/api/items/clear-done", requireUser, requireFamily, (req, res) => {
    db.prepare("DELETE FROM items WHERE family_id = ? AND done = 1").run(req.user.family_id);
    notifyFamily(req.user.family_id);
    res.json({ ok: true });
  });

  // Tippfehler aus dem Gehirn entfernen
  app.delete("/api/memory/:id", requireUser, requireFamily, (req, res) => {
    q.deleteMemory.run(Number(req.params.id), req.user.family_id);
    notifyFamily(req.user.family_id);
    res.json({ ok: true });
  });

  // --- Sprachfunktion ----------------------------------------------------------
  app.post("/api/voice", requireUser, requireFamily, async (req, res) => {
    const text = cleanName(req.body?.text, 1000);
    if (!text) return res.status(400).json({ error: "Es wurde nichts erkannt." });
    const familyId = req.user.family_id;
    const result = await parseShoppingText(text, {
      knownItems: q.memory.all(familyId).map((m) => m.name),
      knownStores: q.stores.all(familyId).map((s) => s.name),
    });
    res.json(result);
  });

  // --- Live-Aktualisierung (Server-Sent Events) --------------------------------
  app.get("/api/events", requireUser, requireFamily, (req, res) => {
    const familyId = req.user.family_id;
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders();
    res.write(": verbunden\n\n");
    if (!listeners.has(familyId)) listeners.set(familyId, new Set());
    listeners.get(familyId).add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    req.on("close", () => {
      clearInterval(ping);
      listeners.get(familyId)?.delete(res);
    });
  });

  app.use("/api", (req, res) => res.status(404).json({ error: "Nicht gefunden." }));
  app.use(express.static(path.join(here, "..", "public")));

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    console.error(error);
    res.status(500).json({ error: "Da ist etwas schiefgelaufen. Bitte versuch es nochmal." });
  });

  return { app, db };
}

// Direkt gestartet (npm start)?
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dataDir = process.env.DATA_DIR || path.join(here, "..", "data");
  const { app } = createApp({ dbFile: path.join(dataDir, "einkaufsliste.db") });
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => {
    console.log(`Einkaufsliste läuft auf http://localhost:${port}`);
    console.log(aiAvailable() ? "Sprachfunktion: Claude aktiv" : "Sprachfunktion: einfache Erkennung (kein ANTHROPIC_API_KEY)");
  });
}
