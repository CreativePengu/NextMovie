# NextMovie – öffentliche Website

Filme und Serien von Netflix, Prime Video, Disney+ und RTL+ mit deutschem
Trailer durchwischen: links geguckt, rechts noch gucken, Später oben rechts,
Geguckt + Gefällt mir Richtung Gefällt-mir-Liste, Gefällt mir gar nicht
unten links. Plattformen oben als Grundfilter, Zusatzkanäle/andere Abos/
Kauf-Leihe dazuschaltbar, Reiter in der Reihenfolge Entdecken, Noch
gucken, Geguckt, Gefällt mir, Gefällt mir gar nicht, Offen (der
Gar-nicht-Ordner zwischen „Gefällt mir" und „Offen", genauso groß wie
die anderen Ordner-Reiter), Account-Leiste („Angemeldet als …",
Abmelden) ganz oben über allem anderen, Stichwort-Filter,
Zufalls-Pick. Account nur mit E-Mail und Passwort.

Stand 2026-12-29 (gleicher Stand wie die App): Anmeldefunktion –
jeder braucht einen eigenen Account mit E-Mail + Passwort, startet
frisch mit allen Titeln offen, Listen werden pro Account gespeichert
(kein Gast-Modus, keine gemeinsame Liste). Der Betreiber bekommt pro
bestätigten Registrierung (Account wird erst nach dem Link in der Bestätigungs-Mail freigeschaltet, damit niemand eine fremde E-Mail-Adresse benutzen kann) eine Benachrichtigung per E-Mail nur mit der
E-Mail-Adresse, niemals mit dem Passwort (Resend + Supabase-Vault,
siehe ANLEITUNG Schritt 2b; Registrierungen zusätzlich in der
Tabelle `registrations`). Suchleiste bei Entdecken wie bei Netflix –
beim Tippen grenzen sich die verfügbaren Treffer sofort ein (G, GU,
GUA … Guardians), mehrere Teile in Reihenfolge, Treffer antippen
zeigt Karte und Trailer. Kompakte, übersichtliche Ansicht für Handy
und PC ohne große leere Fläche auf der Karte (am PC Trefferliste
bzw. „Als Nächstes“ rechts neben der Karte, Listen zweispaltig).
Mini-Bilder an jedem Titel: offizielles YouTube-Vorschaubild des
Trailers, direkt von YouTube geladen (i.ytimg.com), keine kopierten
Poster; fehlende Bilder werden im Hintergrund nachgeladen.

**Anleitung zum Online-Stellen: siehe `ANLEITUNG.txt`** (Schritt für Schritt,
auf Deutsch, ohne Vorkenntnisse).

## Technik

- Statische Website ohne Build-Schritt: `index.html`, `styles.css`, `app.js`
  → Cloudflare Pages (Build-Befehl leer, Output `/`).
- Datenbank + Accounts: Supabase (Postgres + Auth). Struktur in
  `supabase/schema.sql`, Titel-Startbestand (1.547 Titel, davon 401 schon mit
  Mini-Bild, Verfügbarkeit
  Deutschland geprüft am 2026-12-29) in `supabase/seed.sql`.
  Row Level Security: Titel öffentlich lesbar, Entscheidungen nur für den
  Besitzer. Passwörter verwaltet Supabase Auth, sie stehen nirgends im Code.
- Ohne eingetragene Supabase-Daten in `config.js` sind Accounts noch
  nicht eingerichtet und die Seite zeigt nur den Anmelde-Bildschirm.
  Entscheidungen stehen nur im eigenen Account in der Datenbank,
  neuer Account = alles offen.
- Trailer: Cloudflare Pages Function `functions/api/trailer.js` findet die
  YouTube-Video-ID (Deutsch Standard, Englisch umschaltbar); abgespielt wird
  nur die offizielle YouTube-Einbettung (youtube-nocookie.com). Es werden
  keine Trailer-Dateien kopiert oder ausgeliefert.
- Nächtliche Prüfung um 3:00 Uhr deutscher Zeit:
  `.github/workflows/nightly-check.yml` + `scripts/nightly-check.mjs`
  prüfen jeden Titel gegen JustWatch Deutschland und korrigieren
  Plattformen, Zusatzkanäle, andere Abos, kostenlos und Kauf-/Leihpreise
  direkt in der Datenbank. Die Website bleibt online und liest frische
  Daten. Secrets: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (nur GitHub).

## Rechtliches

Unabhängiges Projekt, keine Verbindung zu Netflix, Amazon, Disney oder RTL.
Nur Fakten (Titel, Jahr, Genre, Plattform), keine kopierten
Poster/Logos. Mini-Bilder sind die offiziellen YouTube-
Vorschaubilder der Trailer (direkt von YouTube geladen, gespeichert
wird nur die Video-ID), sonst eigene Buchstaben-Platzhalter. Rechtliches
ohne Platzhalter und ohne Namen (Malik, 2026-12-29): Hinweis im Footer,
`datenschutz.html` beschreibt, was wirklich gespeichert wird. Eine
Impressum-Seite mit persönlichen Daten gibt es bewusst nicht. Ehrlich:
Eine öffentliche Website in Deutschland braucht normalerweise ein
Impressum mit echtem Namen und Anschrift – ohne das ist die Seite nicht
vollständig rechtssicher.
