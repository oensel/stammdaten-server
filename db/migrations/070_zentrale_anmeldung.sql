-- Zentrale Anmeldung (docs/zentrale-anmeldung.md): Prüfer-PIN am Konto und Einmal-Codes für den Rücksprung in die Apps.
-- Die Prüfer-PIN (4–8 Ziffern) ist unabhängig von der Geräte-PIN (pin_hash): Sie wird nie entwertet, die App prüft sie offline.
alter table benutzer add column pruefer_pin_hash text;
alter table benutzer add column pruefer_pin_geaendert_am timestamptz;

create table anmelde_codes (
  code_hash       text primary key,                -- sha256 des Codes; der Code selbst wird nie gespeichert
  benutzer_id     uuid not null references benutzer(id) on delete cascade,
  familie_id      uuid not null,                   -- Anmeldesitzung (sid) der zentralen Seite: Abmelden gilt für alle Apps
  anwendung_id    uuid not null references anwendungen(id),
  redirect_uri    text not null,
  code_challenge  text,                            -- PKCE S256 (Pflicht ohne client_secret)
  laeuft_ab_am    timestamptz not null,
  eingeloest_am   timestamptz,
  erstellt_am     timestamptz not null default now()
);
create index anmelde_codes_ablauf_idx on anmelde_codes (laeuft_ab_am);
