# Umbenennung 068 – deutsche Namen (Änderungsdokument für Dojo Pro, Kyu-Manager Pro, Hajime Pro)

Stand: Branch `story/deutsche-namen`, Migration `db/migrations/068_deutsche_namen_komplett.sql` (baut auf 067 auf).
Verbindlich ist `../Begriffsverzeichnis.md`. **Alte Namen werden nicht parallel unterstützt.** Clients stellen gleichzeitig um.

## Unverändert (eingefroren bzw. Protokoll)

- `/v1/*`, `/auth/login`, `/auth/logout`, `/oauth/token`, `/ich`, `/.well-known/*`: Form und Felder bleiben exakt
  (`test/vertrag/form.json`), auch `super_admin`, `icon` in `/v1/anwendungen` und `limit` in `/v1/abgleich`.
- OAuth/OIDC-Felder: `access_token`, `refresh_token`, `id_token`, `token_type`, `expires_in`, `grant_type`,
  `client_id`, `client_secret` (im Token-Request), `scope`, `kid`, `redirect_uris`, `backchannel_url`.
- Vertragsschemas in `judo-common/stammdaten/contract` (Version 1.1.0) waren schon deutsch – keine Änderung.

## Routen

| Alt | Neu |
|---|---|
| `GET/POST /v2/vereine/:id/transfers` | `GET/POST /v2/vereine/:id/vereinswechsel` |
| `PATCH/DELETE /v2/vereine/:id/transfers/:transfer_id` | `PATCH/DELETE /v2/vereine/:id/vereinswechsel/:vereinswechsel_id` |
| `POST /auth/2fa/backup-codes` | `POST /auth/2fa/ersatz-codes` |
| Mail-Link `…/dokume-reset-abbrechen?token=` (Frontend-Pfad Dojo Pro) | `…/dokume-zuruecksetzen-abbrechen?token=` |

## Abfrageparameter

| Route | Alt | Neu |
|---|---|---|
| `GET /v2/abgleich` | `limit` | `hoechstens` (1–1000, Standard 500) |

## JSON-Felder (Anfragen und Antworten)

| Alt | Neu | Wo |
|---|---|---|
| `change_seq` | `aenderungs_nr` | alle `/v2`-Datensätze mit Version; Grundlage von `ETag`/`If-Match` (Wert unverändert) |
| `change_xid` | `aenderungs_xid` | intern (Abgleich-Cursor `stand`/`seit` bleibt als Feld gleich) |
| `transfers` | `vereinswechsel` | Liste `GET /v2/vereine/:id/vereinswechsel`, Auskunft `GET /v2/personen/:id/auskunft` |
| `transfer_id` | `vereinswechsel_id` | Pfadparameter |
| `backup_codes` | `ersatz_codes` | Antworten von `/auth/2fa/bestaetigen` und `/auth/2fa/ersatz-codes` |
| `client_secret` | `client_geheimnis` | Antwort von `POST /v2/anwendungen` (einmalig ausgegebenes Geheimnis) |
| `passwort_reset` | `passwort_zuruecksetzen` | Antwort der DokuMe-Registrierung bei Passwort-Zurücksetzen |
| `letzter_sync_am` | `letzter_abgleich_am` | `GET /geraete` |
| `bank_ref` | `bank_referenz` | `GET /v2/verbaende/:id/klaerliste` |
| `quelle_ref` | `quelle_referenz` | Import-Konflikte |
| `website` | `webseite` | Spalte `vereine.webseite` (vom Code noch nicht ausgeliefert, nur Entwurf `docs/entwurf-rollen-rechte-lizenzen.md`) |
| Wert `'transfer'` | `'vereinswechsel'` | Liste der Gründe, warum eine Person nicht gelöscht werden kann (`person_daten`) |

## Rechte, Nachrichtenarten, Fehlercodes, Jobs

| Art | Alt | Neu |
|---|---|---|
| Recht | `transfer:LESEN`, `transfer:ANLEGEN`, `transfer:AENDERN` | `vereinswechsel:LESEN`, `vereinswechsel:ANLEGEN`, `vereinswechsel:AENDERN` |
| Benachrichtigung | `transfer_eingegangen`, `transfer_entschieden` | `vereinswechsel_eingegangen`, `vereinswechsel_entschieden` |
| Fehlercode | `transfer_offen` | `vereinswechsel_offen` |
| Fehlercode | `snapshot_fehlt` | `abzug_fehlt` |
| Worker-Job | `transfers` | `vereinswechsel` |
| Einmal-Token-Zweck | `passwort_reset`, `dokume_reset_abbrechen` | `passwort_zuruecksetzen`, `dokume_zuruecksetzen_abbrechen` |
| Skript-Schalter | `scripts/migration.mjs --snapshot-bestaetigt` | `--abzug-bestaetigt` |

## Datenbank (068)

- Spalten `change_seq`/`change_xid` → `aenderungs_nr`/`aenderungs_xid` in allen Tabellen, Sequenz `change_seq` → `aenderungs_nr`,
  Trigger-Funktion `stammdaten_touch()` und `abgleich_neu_beginnen()` neu.
- Tabellen: `refresh_tokens` → `erneuerungs_tokens`, `totp_backup_codes` → `totp_ersatz_codes`.
- Spalten: `anwendungen.client_secret_hash` → `client_geheimnis_hash`, `anwendungen.icon` → `symbol`,
  `webhook_abos.secret_verschluesselt` → `geheimnis_verschluesselt`, `benutzer.totp_secret_verschluesselt` → `totp_geheimnis_verschluesselt`,
  `signaturschluessel.public_key_jwk`/`private_key_verschluesselt` → `oeffentlicher_schluessel_jwk`/`privater_schluessel_verschluesselt`,
  `judopass_schluessel.privat_enc`/`symmetrisch_enc` → `privat_verschluesselt`/`symmetrisch_verschluesselt`, `konten.iban_enc` → `iban_verschluesselt`,
  `bank_umsaetze.bank_ref` → `bank_referenz`, `import_konflikte.quelle_ref` → `quelle_referenz`, `geraete.letzter_sync_am` → `letzter_abgleich_am`,
  `migration_laeufe.snapshot_bestaetigt` → `abzug_bestaetigt`, `vereine.website` → `webseite`.
- Indizes/Constraints: `*_sync_idx` → `*_abgleich_idx`, Reste `audit_log_*`/`transfers_*`/`transfer_*` → `protokoll_*`/`vereinswechsel_*`,
  NOT-NULL-Constraints an neue Spaltennamen angeglichen.
- Funktion/Trigger `dokume_reset_verwerfen` → `dokume_zuruecksetzen_verwerfen`.

## Code (nur Server-intern)

Fehler-Helfer `HttpError`/`badRequest`/`unauthorized`/`forbidden`/`notFound`/`conflict`/`tooMany`/`errorHandler` →
`HttpFehler`/`ungueltigFehler`/`nichtAngemeldetFehler`/`verbotenFehler`/`nichtGefundenFehler`/`konfliktFehler`/`zuVieleFehler`/`fehlerBehandeln`;
`loadConfig` → `konfigurationLaden`, `createPool` → `poolErzeugen`, `createMailer` → `mailVersandErzeugen`, `buildApp` → `appBauen`,
`migrate` → `schemaMigrieren`, `signJwt`/`verifyJwt` → `jwtSignieren`/`jwtPruefen`, `hashSecret`/`verifySecret` → `geheimnisHashen`/`geheimnisPruefen`,
`seed*` → `…Anlegen`, `transfer*` → `vereinswechsel*`, `*Backup*` → `*Ersatz*`.
Umgebungsvariablen (`RESET_STUNDEN`, `DOKUME_RESET_STUNDEN`) bleiben, damit bestehende `.env` gültig bleiben.

## Abschaltung von /v1

`/v1/abgleich`, `/v1/anwendungen` und `/v1/graduierungen` sind entfernt. Ersatz:
- `GET /v2/abgleich` (Personen und Mitgliedschaften getrennt; `mitgliedschaften[].djb_id` wie früher an den Mitgliedern)
- `GET /v2/anwendungen/umschalter` → `[{ schluessel, name, url, symbol }]` (öffentlich; `symbol` statt `icon`)
- `POST /v2/graduierungen`, `DELETE /v2/graduierungen/:id?verein_id=` (Verhalten wie bisher)
Die Einträge zu `/v1` in `test/vertrag/form.json` sind entfernt.
