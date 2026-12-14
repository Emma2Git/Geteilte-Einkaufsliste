// Datenbank (SQLite, in Node.js eingebaut). Alles wird dauerhaft in einer
// Datei gespeichert: Konten, Familien, die Einkaufsliste und das "Gehirn".
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export function openDatabase(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS families (
      id          INTEGER PRIMARY KEY,
      name        TEXT NOT NULL,
      join_code   TEXT NOT NULL UNIQUE,
      created_by  INTEGER,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY,
      username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name  TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      family_id     INTEGER REFERENCES families(id) ON DELETE SET NULL,
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token       TEXT PRIMARY KEY,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Das "Gehirn": jedes Produkt, das jemals auf der Liste war, genau einmal
    -- pro Familie (Groß-/Kleinschreibung egal, dafür sorgt name_key).
    CREATE TABLE IF NOT EXISTS memory (
      id          INTEGER PRIMARY KEY,
      family_id   INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      name_key    TEXT NOT NULL,
      use_count   INTEGER NOT NULL DEFAULT 1,
      last_store  TEXT,
      last_used   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE (family_id, name_key)
    );

    -- Bekannte Supermärkte pro Familie, ebenfalls ohne Doppelte.
    CREATE TABLE IF NOT EXISTS stores (
      id          INTEGER PRIMARY KEY,
      family_id   INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      name_key    TEXT NOT NULL,
      UNIQUE (family_id, name_key)
    );

    -- Die aktuelle Einkaufsliste.
    CREATE TABLE IF NOT EXISTS items (
      id          INTEGER PRIMARY KEY,
      family_id   INTEGER NOT NULL REFERENCES families(id) ON DELETE CASCADE,
      name        TEXT NOT NULL,
      name_key    TEXT NOT NULL,
      store       TEXT,
      added_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
      done        INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL DEFAULT (datetime('now')),
      done_at     TEXT
    );
    CREATE INDEX IF NOT EXISTS items_family ON items(family_id, done);
  `);
  return db;
}
