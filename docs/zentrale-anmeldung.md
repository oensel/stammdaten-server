# Zentrale Anmeldung und Prüfer-PIN – Schnittstelle für die Apps (Stand 12.12.2026)

Die Anmelde- und Registriermaske gibt es nur noch einmal: auf dem Stammdaten-Server (`https://sd.hajime-pro.de/anmelden`).
Hajime Pro, Dojo Master Pro und Kyu-Manager Pro zeigen keine eigene Maske mehr, sondern leiten dorthin um und bekommen
beim Rücksprung einen Einmal-Code, den sie gegen Tokens tauschen (Authorization-Code-Fluss, OIDC-artig, mit PKCE).
Grundlage: `docs/sso-entscheidung.md` (Token-Inhalt, Refresh, Back-Channel bleiben unverändert).

## 1. Ablauf

```
App                                  Stammdaten-Server (sd)
 |  302 → /anmelden?client=…&redirect_uri=…&state=…&code_challenge=…
 |------------------------------------>|  Maske: Anmelden | Registrieren (oder laufende Sitzung per Cookie übernehmen)
 |                                     |  Kyu-Prüfer ohne PIN: PIN festlegen (Pflicht)
 |  302 ← redirect_uri?code=…&state=…  |
 |<------------------------------------|
 |  POST /v2/anmeldung/token {client, code, redirect_uri, code_verifier | client_secret}
 |------------------------------------>|
 |  { access_token, refresh_token, … } |
```

## 2. Weiterleitung zur Anmeldeseite

`GET https://sd.hajime-pro.de/anmelden`

| Parameter | Pflicht | Inhalt |
|---|---|---|
| `client` | ja | Schlüssel der App: `hajime-pro`, `dojo-master-pro`, `kyu-manager-pro` (Name und Symbol der App erscheinen auf der Seite) |
| `redirect_uri` | ja | Rücksprung-Adresse. Muss **genau** in `anwendungen.redirect_uris` der App stehen (kein Präfix, keine Muster) |
| `state` | empfohlen | Zufallswert der App gegen CSRF; kommt unverändert zurück |
| `code_challenge` | ja ohne Client-Secret | PKCE S256: `base64url(sha256(code_verifier))`, 43 Zeichen |
| `modus` | nein | `anmelden` (Standard), `registrieren` (öffnet den Reiter Registrieren), `pin` (Prüfer-PIN ändern, siehe 5) |
| `token` | nein | QR-Code-Token eines Vereins: Registrierung direkt mit Name/Benutzername statt über DokuMe |

- Besteht im Browser schon eine Sitzung (`sd_refresh`-Cookie), springt die Seite ohne Eingabe sofort zurück (Single Sign-on).
- Rücksprung-Route jeder App ist **`/auth/zurueck`**. Eingetragen (Migration 071):

  | App | Produktion | lokal |
  |---|---|---|
  | `hajime-pro` | `https://hajime-pro.de/auth/zurueck` | `http://localhost:3000/auth/zurueck`, Android `https://localhost/auth/zurueck` |
  | `dojo-master-pro` | `https://dojo.hajime-pro.de/auth/zurueck` | `http://localhost:3001/auth/zurueck` |
  | `kyu-manager-pro` | `https://kyu.hajime-pro.de/auth/zurueck` | `http://localhost:5173/auth/zurueck` |

  Weitere Adressen trägt der Super-Admin ein: `PATCH /v2/anwendungen/<schluessel>` mit `redirect_uris`.
- Vorab prüfen (optional, öffentlich): `GET /v2/anmeldung/client?client=&redirect_uri=` → `{ schluessel, name, symbol, url }` oder `400 redirect_uri_ungueltig`.
- Android (Hajime): Anmeldung im System-Browser/Custom Tab mit PKCE statt eigener Maske.

## 3. Rücksprung und Token

Die Seite leitet um auf `redirect_uri?code=<code>&state=<state>`. Der Code gilt **60 Sekunden** und **genau einmal**;
auch ein gescheiterter Einlöseversuch entwertet ihn.

`POST /v2/anmeldung/token` (öffentlich, JSON):

| Feld | Inhalt |
|---|---|
| `client`, `code`, `redirect_uri` | wie bei der Weiterleitung (gleiche `redirect_uri`) |
| `code_verifier` | PKCE-Verifier (43–128 Zeichen `[A-Za-z0-9_-]`); Pflicht, wenn eine `code_challenge` mitkam |
| `client_secret` | alternativ zu PKCE, nur von einem App-**Server** (nie im Browser) |

Antwort `200` wie `POST /auth/login` mit `client_typ: app`: `{ access_token, token_type, expires_in, refresh_token, scope, verein_id, benutzer, muss_passwort_aendern }`.
Fehler: `400 code_ungueltig` (falsch, abgelaufen, schon eingelöst, falscher Verifier), `401 client_ungueltig`, `401 sitzung_beendet`.

- Die Tokens gehören zur **selben Anmeldesitzung** (`sid`) wie die zentrale Seite: Abmelden an einer Stelle (`POST /auth/logout`)
  beendet alle Apps; jede App mit `backchannel_url` bekommt das Logout-Token wie bisher.
- Erneuern wie bisher: `POST /oauth/token { grant_type: refresh_token, refresh_token, client_id }`.
- Abmelden aus der App: `POST /auth/logout { refresh_token }`, danach auf `/anmelden?client=…` umleiten.

## 4. Neue Claims im Access-Token

Beide fehlen, wenn sie nichts aussagen (alte Tokens behalten ihre Form, `test/vertrag/form.json` bleibt gleich).

| Claim | Inhalt |
|---|---|
| `lizenzen` | Array der wirksamen Konto-Lizenzen, derzeit nur `"kyu_pruefer"` (Lizenzart `kyu_pruefer` an der Person des Kontos: nicht widerrufen, nicht ausgesetzt, im Gültigkeitszeitraum) |
| `pin_pflicht` | `true`, wenn `kyu_pruefer` vorliegt, aber noch keine Prüfer-PIN gesetzt ist |

Solange `pin_pflicht` gilt, gibt `POST /v2/anmeldung/code` `409 pin_pflicht` zurück: Die Anmeldeseite lässt niemanden ohne PIN
zurück in eine App. Das gilt bei der Registrierung und bei jeder späteren Anmeldung, sobald die Lizenz dazukommt.

## 5. Prüfer-PIN

- 4 bis 8 Ziffern, Länge frei. Gespeichert nur als Hash (`benutzer.pruefer_pin_hash`), getrennt von der Geräte-PIN (`/auth/pin`).
- Hash-Format: **argon2id im PHC-Format** (`$argon2id$v=19$m=65536,t=3,p=4$<salt>$<hash>`). Offline prüfen z. B. mit
  `argon2.verify(hash, pin)` (Node, Paket `argon2`) oder `argon2Verify({ password: pin, hash })` (Browser, Paket `hash-wasm`).
  Die Sperre nach Fehlversuchen macht die App lokal (der Server zählt offline nichts mit).

| Endpunkt | Inhalt |
|---|---|
| `GET /v2/pruefer-pin` | eigener Stand: `{ kyu_pruefer, pin_pflicht, gesetzt, pin_hash, geaendert_am }` |
| `PUT /v2/pruefer-pin` | `{ pin, passwort }` → `200 { gesetzt: true, geaendert_am }`; `400 pin_ungueltig`, `401 passwort_falsch`, `403 nur_sitzung` (Geräte-Token) |
| `GET /v2/vereine/<verein_id>/pruefer` | Prüfer des Vereins für den Offline-Betrieb: `{ pruefer: [{ benutzer_id, vorname, nachname, mitglied_id, pin_hash, pin_geaendert_am }] }`. Recht `mitglieder:LESEN` im Verein, sonst 404. `pin_hash` ist `null`, solange der Prüfer keine PIN gesetzt hat |

PIN ändern aus einer App: auf `/anmelden?client=<app>&redirect_uri=<…>&modus=pin` umleiten (Passwort wird dort abgefragt),
oder selbst `PUT /v2/pruefer-pin` mit dem Access-Token aufrufen und das Passwort mitschicken.

## 6. Pflichten der Apps

1. Eigene Anmelde-/Registriermaske entfernen; nicht angemeldet → `302 /anmelden?client=…&redirect_uri=…&state=…&code_challenge=…`.
2. Rücksprung-Route: `state` prüfen, Code mit `code_verifier` (oder serverseitig mit `client_secret`) einlösen.
3. Rücksprung-Adressen für Produktion und lokale Entwicklung beim Super-Admin eintragen lassen (`redirect_uris`).
4. Kyu-Manager: `GET /v2/vereine/<verein>/pruefer` beim Abgleich in die Offline-Daten übernehmen; vor jedem Prüfungsstart die
   PIN des gewählten Prüfers gegen `pin_hash` prüfen; Trainer ohne `kyu_pruefer` dürfen vorbereiten, aber keine Prüfung starten.
5. Registrierung und „Passwort vergessen“ über DokuMe macht nur noch die zentrale Seite. Sie spricht die Browser-Erweiterung
   per `postMessage` an (`kmp-dokume-hallo`, `kmp-dokume-auftrag` mit `art: registrierung | passwort` und
   `ziel = https://sd…/v2/registrierung/dokume`). `sd.hajime-pro.de` deckt das Manifest über `*.hajime-pro.de` schon ab;
   die Auftragsart `passwort` kommt mit Erweiterung 0.6.0 (Kyu-Manager Pro, PR #7).
6. Passwort vergessen: Das neue Passwort gilt erst nach 24 Stunden (`DOKUME_RESET_STUNDEN`); bis dahin gilt das alte, und der
   Kontoinhaber bekommt eine Mail mit Abbruch-Link. Die Apps brauchen dafür nichts zu tun.

## 7. Portal und Konsole unter hajime-pro.de

- **Alles läuft unter `hajime-pro.de`.** Die Startseite `/` bleibt die Landing-Page von Hajime Pro; der Turnier- und Event-Manager
  zieht nicht um. Der Proxy vor hajime-pro.de leitet nur diese Pfade an den Stammdaten-Server, alles andere an Hajime Pro:
  `/anmelden` (Maske und `/anmelden/logo/…`), `/portal` (Dashboard und Dateien), `/admin` (Konsole), `/v2/` (API),
  sowie genau `/oauth/token` und `/auth/logout` (Token erneuern, abmelden; Hajime Pro selbst nutzt unter `/auth` nur `/auth/zurueck`).
  Das Cookie `sd_refresh` gilt damit für hajime-pro.de. Wer den Stammdaten-Server direkt aufruft (`/`), landet im Portal.
- **Portal** (`GET /portal`, Client `hajime-portal`, Migration 078): Dashboard des Vereins und Modulwahl. Wer `/anmelden` ohne `client`
  aufruft, landet dort; nach Login oder Registrierung geht es immer ins Dashboard. Module (Verwaltung & Finanzen = `dojo-master-pro`,
  Turnier- und Event-Manager = `hajime-pro`, Training & Prüfung = `kyu-manager-pro`) bucht nur, wer im Verein `vereine:AENDERN` hat
  (Vereins-Admin), mit Preisbestätigung (`PUT /v2/portal/module { module, bestaetigt: true }`, Verein per `X-Verein`); jede Änderung
  steht im Audit (`anwendung_freigabe`, `quelle: portal`).
- **Kacheln:** `GET /v2/portal` liefert je gebuchtem Modul `daten` (Kennzahlen aus den Stammdaten: Mitglieder, offene Forderungen und
  Aufnahmeanträge; Trainingsgruppen und Prüfungen). Jede Zahl prüft das Recht im Dienst ihres Moduls; was das Konto nicht sehen darf, fehlt.
  Der Pfeil öffnet die App (`anwendungen.url`) im neuen Tab.
- **Eine Maske für alle Apps** im Hajime-Pro-Design; Registrierung nur mit E-Mail und Passwort, Name, Verein und Rolle kommen aus DokuMe.
  Die Registrierung aus dem Portal gibt keiner App eine Freigabe; gebucht wird im Portal.
- **Stammdaten-Konsole** nur über den Direktlink `https://hajime-pro.de/admin` (eigene schlichte Maske, nur Super-Admins).

## 8. Offene Punkte

- Der AGB-/Kostenhinweis der Hajime-Registrierung gehört nicht auf die Anmeldeseite; er kommt später an anderer Stelle (Entscheidung des Nutzers).
- `/anmelden` ist eine Oberfläche, keine API, und liegt darum ohne `/v2`-Präfix.
