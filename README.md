# Geteilte Einkaufsliste

Eine gemeinsame Einkaufsliste für die ganze Familie: am Handy, in Echtzeit, mit Gedächtnis und Sprachfunktion.

## Was die App kann

- **Konten:** Jede Person legt ein eigenes Konto an (Benutzername + Passwort). Man bleibt angemeldet, auch wenn man die App schließt.
- **Familie:** Eine Person erstellt eine Familie und bekommt einen **Familien-Code** (z.B. `K7M4QX`). Die anderen geben den Code ein und sind dann **dauerhaft** in der Familie. Das ist im Konto gespeichert und bleibt auch nach Abmelden oder auf einem anderen Gerät erhalten.
- **Gemeinsame Liste:** Alle in der Familie sehen dieselbe Liste. Änderungen erscheinen sofort bei allen.
- **Gedächtnis („Gehirn“):** Jedes Produkt, das jemals auf der Liste war, wird gemerkt, und zwar **nur einmal**, egal ob `Gurke`, `gurke` oder `GURKE`. Beim Tippen erscheinen darüber kleine Vorschläge (ab dem ersten Buchstaben). Tippfehler kann man unter ⚙️ → Gedächtnis löschen.
- **Keine Doppelten:** Steht etwas schon offen auf der Liste, wird es nicht noch einmal hinzugefügt. War es schon abgehakt, wird es einfach wieder offen.
- **Supermarkt (optional):** Nach dem Hinzufügen erscheint „Supermarkt wählen“. Man kann aber auch jederzeit auf „+ Supermarkt“ tippen. Die Liste wird nach Supermärkten gruppiert, bekannte Supermärkte werden vorgeschlagen.
- **Sprachfunktion 🎤:** Mikrofon drücken und z.B. sagen: *„Ich brauche Butter vom Spar, Cornflakes und Schinken“*. Die KI (Claude) erkennt daraus:
  - Butter → Spar
  - Cornflakes → ohne Supermarkt
  - Schinken → ohne Supermarkt

  Vor dem Hinzufügen kann man noch alles ausbessern.

## Starten (auf dem eigenen Computer)

Voraussetzung: [Node.js](https://nodejs.org) ab Version 22.13.

```bash
npm install
npm start
```

Dann im Browser http://localhost:3000 öffnen.

Für die KI-Sprachfunktion vorher den Schlüssel setzen:

```bash
export ANTHROPIC_API_KEY=dein-schlüssel
```

Ohne Schlüssel funktioniert alles auch. Die Sprache wird dann mit einfachen Regeln erkannt („vom/beim/bei …“ = Supermarkt; „und“ bzw. Komma trennen die Produkte).

## Online stellen (damit alle am Handy mitmachen können)

Die App ist ein kleiner Node.js-Server mit einer Datenbank-Datei (SQLite). Wichtig beim Hosting: Der Ordner `DATA_DIR` muss **dauerhaft** gespeichert bleiben (ein „Volume“ bzw. „Persistent Disk“), sonst gehen Konten und Liste bei jedem Neustart verloren.

Mögliche Anbieter, die Node.js oder Docker mit dauerhaftem Speicher können: Railway, Fly.io, Render (mit Disk) oder ein eigener kleiner Server. Ein `Dockerfile` liegt bei.

Einstellungen beim Anbieter:

| Variable | Wert |
|---|---|
| `ANTHROPIC_API_KEY` | Schlüssel für Claude (optional) |
| `DATA_DIR` | Pfad zum dauerhaften Speicher, z.B. `/data` |
| `PORT` | wird meist vom Anbieter gesetzt |

Die Sprach-Erkennung im Browser braucht **HTTPS**. Das stellen die genannten Anbieter automatisch bereit. Am besten funktioniert sie in Chrome (Android) und Safari (iPhone).

**Als App aufs Handy:** Seite im Browser öffnen → „Zum Startbildschirm hinzufügen“.

## Technik

- `src/server.js`: Server (Express), Anmeldung, Familien, Liste, Live-Aktualisierung
- `src/db.js`: Datenbank (SQLite, in Node.js eingebaut)
- `src/ai.js`: Sprachfunktion mit Claude (Modell `claude-opus-5-5`) plus einfache Ersatz-Erkennung
- `public/`: Oberfläche (HTML, CSS, JavaScript, ohne Build-Schritt)
- Tests: `npm test`
