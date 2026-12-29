# Geteilte Einkaufsliste

Eine gemeinsame Einkaufsliste für die ganze Familie: am Handy, in Echtzeit, mit Gedächtnis und Sprachfunktion.
Die Seite läuft kostenlos auf **GitHub Pages**, die Daten liegen kostenlos bei **Supabase**.

## Was die App kann

- **Konten:** Jede Person legt ein Konto an (E-Mail + Passwort + Name). Man bleibt angemeldet.
- **Familie:** Eine Person erstellt eine Familie und bekommt einen **Familien-Code** (z.B. `K7M4QX`). Die anderen geben den Code ein und sind dann **dauerhaft** in der Familie. Das ist im Konto gespeichert und bleibt auch nach dem Abmelden oder auf einem anderen Gerät erhalten.
- **Gemeinsame Liste:** Alle in der Familie sehen dieselbe Liste. Änderungen erscheinen sofort bei allen.
- **Gedächtnis („Gehirn“):** Jedes Produkt, das jemals auf der Liste war, wird gemerkt, und zwar **nur einmal**, egal ob `Gurke`, `gurke` oder `GURKE`. Beim Tippen erscheinen darüber kleine Vorschläge. Tippfehler kann man unter ⚙️ → Gedächtnis löschen.
- **Keine Doppelten:** Was schon offen auf der Liste steht, wird nicht noch einmal hinzugefügt. War es abgehakt, wird es einfach wieder offen.
- **Bearbeiten:** Auf einen Eintrag tippen, dann kann man den **Namen** ändern, einen **Supermarkt** wählen (optional) und einen **Link** einfügen (optional, z.B. zu einem Rezept). Die Liste wird nach Supermärkten gruppiert.
- **Erledigtes räumt sich selbst auf:** Abgehakte Einträge verschwinden mit Wochenbeginn (Montag 0:00 Uhr).
- **Eigene Liste:** Mit dem Schloss neben dem Eingabefeld kommt ein Produkt auf die eigene, private Liste. Die sieht nur man selbst, die anderen in der Familie nicht. Das Schloss ist immer zuerst aus. Auch nachträglich lässt sich ein Eintrag beim Bearbeiten mit „Nur für mich sichtbar“ privat machen.
- **Offline:** Ohne Internet zeigt die App den zuletzt geladenen Stand. Abhaken, Hinzufügen, Löschen und Bearbeiten werden auf dem Gerät gemerkt und übertragen, sobald wieder Internet da ist.
- **Supermärkte verwalten:** Gespeicherte Supermärkte lassen sich unter ⚙️ → Supermärkte löschen.
- **Familienname** lässt sich unter ⚙️ ändern.
- **Sprachfunktion 🎤:** z.B. *„Ich brauche Butter vom Spar, Cornflakes und Schinken“*. Daraus wird Butter → Spar, Cornflakes und Schinken ohne Supermarkt. Mit KI (Google Gemini) klappt das auch bei komplizierten Sätzen, ohne KI gibt es eine einfachere Erkennung.

---

## Einrichtung (einmalig, ca. 15 Minuten)

### 1. Supabase-Projekt anlegen
1. Auf [supabase.com](https://supabase.com) ein kostenloses Konto erstellen.
2. **New project** anlegen: Name z.B. `einkaufsliste`, ein Datenbank-Passwort ausdenken (gut aufheben), Region **Central EU (Frankfurt)**.
3. Warten, bis das Projekt fertig ist (1–2 Minuten).

### 2. Datenbank einrichten
1. Links auf **SQL Editor** → **New query**.
2. Den ganzen Inhalt der Datei [`supabase/schema.sql`](supabase/schema.sql) hineinkopieren.
3. Auf **Run** klicken. Es sollte „Success“ erscheinen.

### 3. Anmeldung einstellen
1. Links auf **Authentication** → **Sign In / Providers** → **Email**.
2. **Confirm email** ausschalten und speichern. Dann kann man sich sofort nach dem Registrieren anmelden, ohne Bestätigungs-Mail. (Wer die Bestätigung behalten will: unter **Authentication → URL Configuration** als **Site URL** die GitHub-Pages-Adresse aus Schritt 5 eintragen.)

### 4. App mit Supabase verbinden
1. Links auf **Project Settings** (Zahnrad) → **Data API**: die **Project URL** kopieren (sieht aus wie `https://abcdefgh.supabase.co`).
2. **Project Settings** → **API Keys**: den **anon public** bzw. **publishable** Schlüssel kopieren.
3. Beide in [`web/config.js`](web/config.js) eintragen (oder an Claude schicken).
   ⚠️ Nur diesen öffentlichen Schlüssel verwenden, **niemals** den `service_role`/`secret`-Schlüssel!

### 5. GitHub Pages einschalten
1. Im GitHub-Repository auf **Settings** → **Pages**.
2. Bei **Source** „**GitHub Actions**“ auswählen.
3. Bei jeder Änderung im Hauptzweig `main` wird die Seite automatisch veröffentlicht (Reiter **Actions** zeigt den Fortschritt).
   Die Adresse ist dann: **https://emma2git.github.io/Geteilte-Einkaufsliste/**

**Als App aufs Handy:** Seite im Browser öffnen → Teilen/Menü → „Zum Home-Bildschirm“ bzw. „Zum Startbildschirm hinzufügen“.

### 6. KI-Sprachfunktion (optional, gratis)
Ohne diesen Schritt funktioniert die Sprachfunktion mit der einfacheren Erkennung. Die KI ist Gemini von Google und im kostenlosen Kontingent gratis. Im Gratis-Zugang darf Google die gesendeten Sätze zur Verbesserung seiner Produkte verwenden.

1. Auf [aistudio.google.com](https://aistudio.google.com) mit einem Google-Konto anmelden, links auf **Get API key** → **Create API key** klicken und den Schlüssel kopieren (keine Zahlungsdaten nötig).
2. In Supabase links auf **Edge Functions** → **Secrets**: neues Secret `GEMINI_API_KEY` mit dem Schlüssel anlegen.
3. **Edge Functions** → **Deploy a new function** → **Via Editor**: Name `parse-shopping`, den Inhalt von [`supabase/functions/parse-shopping/index.ts`](supabase/functions/parse-shopping/index.ts) hineinkopieren und **Deploy** klicken. Gibt es die Funktion schon: sie öffnen, **Code** wählen, Inhalt ersetzen, **Deploy updates**.
4. Bei der Funktion unter **Details** den Schalter **Verify JWT** ausschalten und speichern. Die Funktion prüft selbst, ob jemand angemeldet ist.

Die Funktion sucht sich selbst ein passendes Gemini-Modell aus (zuerst „Flash-Lite“, das das größte Gratis-Kontingent hat). Ist das Tageskontingent aufgebraucht, nimmt die App automatisch die einfache Erkennung.

Nur angemeldete Mitglieder einer Familie können die KI benutzen.

---

## Gut zu wissen

- **Supabase kostenlos:** Ein kostenloses Projekt wird pausiert, wenn es etwa eine Woche lang gar nicht benutzt wurde. Dann im Supabase-Dashboard auf „Restore“ klicken, die Daten bleiben erhalten.
- **Spracherkennung** braucht einen Browser, der das kann: am besten Chrome (Android) oder Safari (iPhone). Sonst kann man den Satz eintippen.
- **Datenbank-Update:** Nach einem Update der App den ganzen Inhalt von `supabase/schema.sql` nochmal im SQL Editor ausführen. Es geht nichts verloren.

## Technik

- `web/`: die Seite (HTML, CSS, JavaScript, ohne Build-Schritt), wird über `.github/workflows/pages.yml` auf GitHub Pages veröffentlicht
- `web/vendor/supabase.js`: Supabase-Bibliothek (lokale Kopie, `npm run vendor` aktualisiert sie)
- `supabase/schema.sql`: Tabellen, Zugriffsregeln (jeder sieht nur die eigene Familie) und alle Funktionen zum Ändern der Liste
- `supabase/functions/parse-shopping/`: Sprachfunktion mit Google Gemini (Modell wird automatisch gewählt)
- Tests: `npm test`
