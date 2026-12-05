-- Registrierung über DokuMe (Kyu-Manager-Pro docs/PLAN-dokume-abgleich.md, Schritt 3): ein DokuMe-Benutzer = ein Konto.
-- angefragt_ueber bekommt den Wert 'dokume' (Spalte ohne Check, nur Kommentar im Schema).
alter table benutzer add column dokume_benutzer_id text;
create unique index benutzer_dokume_benutzer_id_uq on benutzer (dokume_benutzer_id) where dokume_benutzer_id is not null;
