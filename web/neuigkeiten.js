// "Das ist neu" – wird nach einem Update einmal beim Öffnen der App angezeigt.
//
// Bei jedem Update OBEN einen neuen Eintrag mit der nächsthöheren Nummer einfügen.
// Angezeigt wird alles, was neuer ist als das, was man zuletzt gesehen hat.
export const NEUIGKEITEN = [
  {
    version: 10,
    datum: "29.12.2026",
    punkte: [
      "Kein lästiges Reinzoomen mehr beim Tippen in Fenstern.",
      "Fühlt sich mehr wie eine App an: Fenster gleiten von unten herein, die Tastatur springt nicht mehr sofort auf, und ein Tipp daneben schließt das Fenster.",
    ],
  },
  {
    version: 9,
    datum: "29.12.2026",
    punkte: [
      "Funktioniert jetzt auch ohne Internet: Abhaken, Hinzufügen, Löschen und Bearbeiten werden gemerkt und übertragen, sobald du wieder online bist.",
      "Gespeicherte Supermärkte kannst du unter ⚙️ → Supermärkte löschen.",
    ],
  },
  {
    version: 8,
    datum: "18.12.2026",
    punkte: [
      "Deine eigene Liste: Tippe beim Hinzufügen auf das Schloss neben dem Eingabefeld. Dann kommt das Produkt auf deine private Liste, die nur du siehst.",
      "Ein Eintrag lässt sich auch nachträglich privat machen: auf den Eintrag tippen und „Nur für mich sichtbar“ einschalten.",
    ],
  },
  {
    version: 7,
    datum: "18.12.2026",
    punkte: ["Neue, schlichtere Symbole für Einstellungen, Mikrofon und Links."],
  },
  {
    version: 6,
    datum: "18.12.2026",
    punkte: [
      "Abhaken macht jetzt Spaß: Der Haken springt auf, es sprühen kleine Funken und der Eintrag gleitet weg.",
      "Die Sprachfunktion versteht dich jetzt mit KI noch besser.",
    ],
  },
  {
    version: 5,
    datum: "17.12.2026",
    punkte: [
      "Nach dem ABC sortieren: Oben über der Liste auf „🔤 A–Z sortieren“ tippen. Mit „↩ Wie vorher“ kommt die alte Reihenfolge zurück.",
    ],
  },
  {
    version: 4,
    datum: "16.12.2026",
    punkte: [
      "Dieser Hinweis: Nach einem Update siehst du hier, was neu ist.",
      "Sprachfunktion: Du kannst jetzt mehrmals hintereinander sprechen. Neue Produkte werden an die schon erkannten angehängt.",
    ],
  },
  {
    version: 3,
    datum: "16.12.2026",
    punkte: [
      "Familienname ändern: Man sieht jetzt, was man tippt.",
      "Am iPhone passen sich die Fenster an die Tastatur an.",
      "Nach einem Update bleibt die Seite nicht mehr leer.",
    ],
  },
  {
    version: 2,
    datum: "16.12.2026",
    punkte: [
      "Einträge bearbeiten: Auf einen Eintrag tippen, um Namen, Supermarkt oder einen Link zu ändern.",
      "Links: Zu jedem Eintrag kann ein Link gespeichert werden (🔗).",
      "Der Familienname lässt sich unter ⚙️ ändern.",
      "Erledigtes verschwindet automatisch jeden Montag.",
      "Bessere Spracherkennung, z.B. „Mehl und Zucker vom Spar“.",
      "Zum Home-Bildschirm hinzufügen funktioniert jetzt am iPhone.",
    ],
  },
];

export const NEUESTE_VERSION = NEUIGKEITEN[0].version;
