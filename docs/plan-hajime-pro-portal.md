# Plan: Hajime Pro – zentrale Anmeldung, Portal, Apps im neuen Tab (Stand 07.12.2026)

Entscheidung des Vereins (07.12.2026): Die Gesamtsoftware heißt **Hajime Pro**. Anmeldung und Registrierung gibt es nur noch
einmal, neutral gestaltet, für alle Apps. Danach zeigt ein **Portal** eine Übersicht aus allen Apps; jede App öffnet sich in
einem **neuen Tab**, weil die Apps fachlich zu verschieden sind, um sie in einer Oberfläche zu vereinen.

Baut auf `sso-entscheidung.md` auf (eine Sitzung je Person und Browser, Cookie `sd_refresh`, ein Access-Token für alle Apps,
Back-Channel-Logout, `GET /v1/anwendungen`). Diese Entscheidung bleibt gültig; dieser Plan ändert nur, **wo** angemeldet wird.

## 1. Namen

| Anzeigename | Bisher | Kennung (`anwendungen.schluessel`, bleibt) | Projektordner |
|---|---|---|---|
| **Hajime Pro** (Dach: Anmeldung, Portal) | – | – (Teil des Stammdaten-Servers) | `Stammdaten-Server/` |
| **Training & Prüfung** | Kyu-Manager Pro | `kyu-manager-pro` | `Kyu-Manager Pro/` |
| **Mitglieder-Verwaltung** | Dojo Master Pro | `dojo-master-pro` | `Dojo Pro/` |
| **Turnier-Manager** | Hajime Pro | `hajime-pro` | `Hajime Pro/` |

- Anzeigenamen stehen **nur** in `anwendungen.name` (+ `icon`, `url`, neu `beschreibung`). Portal, App-Umschalter und Kopfzeilen lesen sie
  über `GET /v1/anwendungen`; keine App schreibt ihren Namen fest ein (Ausnahme: Offline-Fallback im Manifest/Titel).
- Kennungen, Client-IDs, Token-`aud`, Ordner und Repos bleiben unverändert (kein Umbau von Tokens, Freigaben, Rechten).
- Dan Manager Pro bleibt vorerst außerhalb; kann später als weitere Kachel dazukommen.
- Kopfzeile jeder App: „Hajime Pro · Training & Prüfung“, Logo/Name führt zurück zum Portal.

## 2. Zielbild

```
Browser ──► hajime-pro.de/                  Portal (Stammdaten-Server, statisch + /v1/portal/*)
            hajime-pro.de/anmelden          zentrale Anmeldung / Registrierung / Passwort vergessen / 2. Faktor
            hajime-pro.de/training/         Training & Prüfung (Kyu)           ┐
            hajime-pro.de/mitglieder/       Mitglieder-Verwaltung (Dojo)       ├ je App eigener Tab
            hajime-pro.de/turnier/          Turnier-Manager (Hajime)           ┘
            hajime-pro.de/sd/…              API Stammdaten-Server (Cookie sd_refresh, Pfad /sd)
```

- **Eine Domain** (wie in `sso-entscheidung.md`), Apps unter Pfaden. Dadurch: gemeinsames Cookie, kein CORS, kein PKCE nötig.
  Entwicklung: Vite-Proxys wie heute (`/sd`), Portal auf dem Stammdaten-Server (Port 4000).
- Der Hallen-Server des Turnier-Managers (offline in der Halle) bleibt eigenständig mit eigener Anmeldung; nur die Online-Seite hängt am Portal.

## 3. Zentrale Anmeldung (Stammdaten-Server)

Neue Seiten, vom Stammdaten-Server ausgeliefert (Vanilla-JS, Hajime-Pro-Design aus `hajime-design/`):

| Seite | Inhalt |
|---|---|
| `/anmelden?weiter=<pfad>` | E-Mail/Benutzername + Passwort, ggf. Vereinswahl, 2. Faktor (Super-Admin), Passwort ändern (Pflicht) |
| `/registrieren?weiter=<pfad>` | **Registrierung über DokuMe** (heute im Kyu-Dialog `client/src/components/authUi.js`): E-Mail, Passwort, Erweiterung erkennen/Download, Feldfehler, Warten auf DokuMe |
| `/passwort-vergessen`, `/passwort-neu?token=` | vorhandene Endpunkte, eigene Seiten |
| `/abmelden` | `POST /auth/logout` (ganze `sid`, Back-Channel), danach `/anmelden` |

- `weiter` nur **relativer Pfad derselben Domain** (Freigabe gegen `anwendungen.url`), sonst Portal – kein offener Redirect.
- Ablauf App-Start: App ruft `POST /sd/oauth/token` (Cookie). `401` → `location = /anmelden?weiter=<eigener Pfad>`. Nach dem Login
  setzt der Server das Cookie und leitet zurück; die App holt sich das Token wie bei jedem Start. **Keine App sieht mehr Passwörter.**
- Die vorhandenen Endpunkte (`/auth/login`, `/v2/registrierung/*`, `/oauth/token`) bleiben; neu ist nur die Oberfläche.
  `client_id` beim Login = `portal` (neuer Eintrag in `anwendungen`, ohne eigene Freigaben/Scopes, nur Protokoll).
- **Geräte-/PIN-Anmeldung** (Tablet am Mattenrand, Hallen-Geräte) bleibt in der jeweiligen App (an Verein und App gebunden, siehe SSO-Nachträge).
- **Native Apps** (Capacitor/Android später): Anmeldeseite im System-Browser, Rückkehr per App-Link; erst wenn nötig Authorization Code + PKCE
  (in `sso-entscheidung.md` Abschnitt 5 schon offen gelassen).
- Browser-Erweiterung DokuMe: `kyu.js` muss zusätzlich auf der Anmeldeseite laufen (gleiche Domain; `content_scripts.matches` um den Stammdaten-Pfad ergänzen),
  Name in der Erweiterung neutral: „Hajime Pro – DokuMe-Verbindung“.

## 4. Portal = Dashboard über alle Apps

Startseite nach der Anmeldung (`/`): Kopf mit „Hajime Pro“, Verein-Umschalter (aus Token `vereine`), Konto-Menü (Profil, Abmelden).
Das Dashboard zeigt **nicht je App eine Kachel, sondern eine gemeinsame Sicht** auf das, was den Benutzer betrifft – egal aus welcher App:

```
┌ Zu erledigen ─────────────────────────────────────────────┐   ┌ Demnächst ────────────────────────────┐
│ ⚠ 2 Prüfungen noch nicht an DokuMe übertragen  [Training]│   │ Sa 13.12. Kreiseinzel U15   [Turnier] │
│ ⚠ 3 offene Rechnungen, 145 €                [Mitglieder]│   │ Di 16.12. Kyu-Prüfung 18 Uhr [Training]│
│ • Meldeschluss Bezirksturnier in 4 Tagen      [Turnier] │   │ Mi 31.12. Beitragseinzug  [Mitglieder]│
└───────────────────────────────────────────────────────────┘   └───────────────────────────────────────┘
┌ Überblick ───────────────────────────────────────────────────────────────────────────────────────────┐
│ 12 Prüfbare · 214 aktive Mitglieder · 3 Turniere gemeldet · DokuMe-Abgleich heute                       │
└───────────────────────────────────────────────────────────────────────────────────────────────────────┘
Apps:  [Training & Prüfung ↗]  [Mitglieder-Verwaltung ↗]  [Turnier-Manager ↗]
```

- **Zu erledigen**: Aufgaben aller Apps, sortiert nach Dringlichkeit, dann Fälligkeit. Beispiele:
  - Training & Prüfung: abgeschlossene, noch nicht an DokuMe übertragene Prüfungen; DokuMe-Abgleich nötig (vor Prüfungsanlage); Prüfung ohne Prüfer.
  - Mitglieder-Verwaltung: offene Rechnungen (eigene bzw. als Kassenwart des Vereins), fehlende SEPA-Mandate, Anträge zur Freigabe.
  - Turnier-Manager: Meldeschluss eigener Turniere, unbestätigte Meldungen, Kampfrichter-Einteilung offen.
- **Demnächst**: Termine aller Apps auf einer Zeitleiste (eigene Turniere, Prüfungen, Einzüge, Lehrgänge), nächste 30 Tage.
- **Überblick**: wenige Kennzahlen je App in einer Zeile.
- **Apps**: Knöpfe zum Öffnen im **neuen, benannten Tab** (`window.open(<url>?verein=<uuid>, <schluessel>)`; ein zweiter Klick holt den vorhandenen Tab nach vorn).
  Jeder Eintrag hat einen Link, der direkt an die passende Stelle der App springt (ebenfalls im Tab der App).
- **„Eigene“ bezieht sich auf die Person**: Ein Schüler sieht seine nächste Prüfung und seine Turniere, Eltern die ihrer Kinder,
  ein Kassenwart die offenen Rechnungen des Vereins. Was jemand sieht, entscheidet jede App nach ihren Rechten.
- **Mehrere Vereine**: Standard ist der aktive Verein; Schalter „alle meine Vereine“ fragt die Apps je Verein ab und kennzeichnet die Einträge mit dem Verein.

## 5. Schnittstelle Portal ↔ Apps

Jede App liefert ihre Einträge selbst; das Portal mischt, sortiert und zeigt nur an – es kennt keine Fachdaten:

```
GET <app-api>/api/portal/uebersicht?bis=<datum>     Authorization: Bearer <Access-Token>   X-Verein: <uuid>
200 {
  "version": 1,
  "aufgaben": [ { "id": "pruefung-uebertragen:…", "stufe": "warnung|info", "titel": "2 Prüfungen nicht an DokuMe übertragen",
                  "faellig": "2026-12-10", "link": "/training/#pruefungen?filter=nicht-uebertragen" } ],
  "termine":  [ { "id": "turnier:…", "datum": "2026-12-13", "zeit": "09:00", "titel": "Kreiseinzel U15", "ort": "Musterstadt", "link": "/turnier/#t/…" } ],
  "kennzahlen": [ { "titel": "Prüfbare", "wert": 12, "link": "/training/#pruefbare" } ]
}
401/403 = App für diesen Benutzer/Verein nicht nutzbar (Portal blendet sie aus)
```

- Adresse aus neuer Spalte `anwendungen.portal_url`; das Portal ruft **im Browser** mit dem Token des Benutzers auf (gleiche Domain → kein CORS),
  alle Apps parallel, Zeitlimit 3 s. Antwortet eine App nicht, erscheint „Turnier-Manager gerade nicht erreichbar“ und der Rest bleibt vollständig.
- Mischen im Portal: `aufgaben` nach `stufe` (warnung vor info), dann `faellig`; `termine` nach `datum`/`zeit`. Jede Zeile trägt das App-Abzeichen.
- Rechte prüft jede App wie bei jedem anderen Aufruf (Token, `X-Verein`, eigene Rechte). Texte kommen fertig formuliert aus der App,
  das Portal wertet nichts aus und **escaped** alles. Links nur relativ auf die eigene App (Portal prüft das Präfix gegen `anwendungen.url`).
- Kein Server-zu-Server-Aufruf, keine Kopie der Fachdaten im Stammdaten-Server. Die Regel „keine App ruft eine andere auf“ bleibt erhalten.
- Antworten kurz halten (max. 20 Aufgaben, 30 Termine, 4 Kennzahlen je App); Zusammenfassen („3 offene Rechnungen“) ist Sache der App.
- Schema `portal-uebersicht.schema.json` im Stammdaten-Server (`docs/`); Konformitätstest je App.
- Später möglich: „erledigt/ausblenden“ je Aufgabe (im Portal, je Benutzer gespeichert über `id`).

## 6. Umsetzung in Schritten

| Schritt | Projekt | Inhalt | Fertig, wenn |
|---|---|---|---|
| 1 | Stammdaten | Spalten `anwendungen.beschreibung`, `portal_url`; Anwendung `portal`; Namen auf „Training & Prüfung“ usw.; `GET /v1/anwendungen` liefert neue Felder | Migration + Test |
| 2 | Stammdaten | Seiten `/anmelden`, `/abmelden`, `/passwort-*` mit `weiter`-Prüfung; Hajime-Pro-Design | E2E: Login → Rückkehr in die App, offener Redirect abgelehnt |
| 3 | Stammdaten + Kyu | Registrierung über DokuMe von `authUi.js` nach `/registrieren` umziehen; Erweiterung auf Anmeldeseite, neuer Name | Registrierung ohne Kyu-Oberfläche, Tests gegen nachgebautes DokuMe |
| 4 | Kyu | eigene Anmeldemaske entfernen → Weiterleitung auf `/anmelden`; Kopfzeile „Hajime Pro · Training & Prüfung“; PIN-/Geräteanmeldung bleibt | Kyu-Tests grün, Login nur zentral |
| 5 | Stammdaten | Portal `/`: Verein-Umschalter, Dashboard (Zu erledigen, Demnächst, Überblick) aus allen `portal_url`, Apps im benannten Tab | Portal mischt Einträge mehrerer Apps, Ausfall einer App stört nicht |
| 6 | Kyu | `GET /api/portal/uebersicht`: nicht übertragene Prüfungen, Abgleich nötig, anstehende Prüfungen, Prüfbare | Konformitätstest |
| 7 | Dojo | Login auf Stammdaten-Token umstellen (falls noch eigen), dann Kachel | wie 4 + 6 (offene Rechnungen, Mandate, Einzüge) |
| 8 | Hajime (Turnier) | Online-Teil auf Stammdaten-Token, Kachel; Hallen-Server unverändert | wie 4 + 6 (eigene Turniere, Meldeschlüsse) |
| 9 | alle | Betrieb: eine Domain, Reverse-Proxy (Caddy) mit Pfaden `/`, `/sd`, `/training`, `/mitglieder`, `/turnier`; `docs/BETRIEB.md` je Projekt | Docker-Test auf dem VPS |

Schritte 1–6 machen den Kyu-Weg komplett und sind unabhängig von Dojo/Turnier. 7 und 8 je nach Stand der Projekte (vorher prüfen, wie weit Dojo und Hajime schon Stammdaten-Tokens nutzen).

## 7. Offene Fragen

1. **Pfade oder Subdomains?** Plan geht von einer Domain mit Pfaden aus (passt zu `sso-entscheidung.md`). Subdomains bräuchten ein Cookie auf `.hajime-pro.de` und CORS.
2. **Welche Aufgaben und Termine je App und Rolle** mit Trainern/Vorstand abstimmen (Abschnitt 4 ist ein Vorschlag).
3. **Portal ohne Netz?** Vorschlag: nein – das Portal braucht den Server; die Apps (Training & Prüfung) bleiben offline-fähig, wenn sie schon offen/installiert sind.
4. **PWA-Installation**: je App eigene PWA (wie heute Kyu) oder eine PWA „Hajime Pro“? Vorschlag: je App, Portal als normale Webseite.
5. Umbenennung der Repos/Ordner: nicht nötig, nur Anzeige. Workspace-`CLAUDE.md` um die neuen Namen ergänzen.
6. Datenschutzerklärung: eine gemeinsame für Hajime Pro (Verantwortlicher je Verein) statt je App.
