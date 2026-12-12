-- Lernzugang (Entscheidung 2026-12-07): Eltern/Kinder ohne DokuMe lernen in Kyu-Manager-Pro. Ein Trainer lädt über Kyu per E-Mail ein
-- (POST /v2/lernzugang/einladungen); der Einmal-Link verknüpft das Konto beim Einlösen (POST /auth/lernzugang-einloesen) mit den Kindern.
-- Eigener, enger App-Scope `lernzugang:einladen` (nur Client-Credentials; Benutzer bekommen ihn nie, steht nicht in ALLE_SCOPES).
-- `nutzlast` hält, wen der Link verknüpft: { selbst: mitglied_id|null, kinder: [mitglied_id], anrede, empfaenger }.
alter table einmal_tokens add column nutzlast jsonb;
alter table einmal_tokens drop constraint einmal_tokens_zweck_check;
alter table einmal_tokens add constraint einmal_tokens_zweck_check check (zweck in ('email_bestaetigung', 'passwort_reset', 'passwort_zuruecksetzen', 'einladung', 'dokume_reset_abbrechen', 'dokume_zuruecksetzen_abbrechen', 'lernzugang'));

update anwendungen set scopes = array_append(scopes, 'lernzugang:einladen')
 where schluessel = 'kyu-manager-pro' and not ('lernzugang:einladen' = any(scopes));
update anwendungen set client_scopes = array_append(client_scopes, 'lernzugang:einladen')
 where schluessel = 'kyu-manager-pro' and not ('lernzugang:einladen' = any(client_scopes));
