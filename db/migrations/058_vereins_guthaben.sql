-- Guthaben des Vereins aus DokuMe (Menü „Guthaben“ im DJB-Portal: Kyumarken, 8.-Kyu-Marken, Beitragsmarken je Jahr, JudoPass …).
-- Der DokuMe-Import (POST /mitglieder/import-dokume) ersetzt den Stand je Verein vollständig; Apps lesen ihn über GET /v1/guthaben.
create table vereins_guthaben (
  verein_id   uuid not null references vereine(id) on delete cascade,
  schluessel  text not null,          -- DokuMe-Produkt-ID (+ Zusatz), stabil je Guthabenart
  produkt_id  text,
  name        text not null,          -- z. B. „Kyumarke“, „Beitragsmarke“
  zusatz      text,                   -- z. B. Jahr „2026“
  menge       numeric not null,
  quelle      text not null default 'dokume',
  stand_am    timestamptz not null default now(),
  roh         jsonb,                  -- Antwort von DokuMe (für spätere Auswertung)
  primary key (verein_id, schluessel)
);
