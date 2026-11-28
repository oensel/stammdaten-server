-- Stories 8.2, 8.4: Konfliktliste für Treffer nur nach Name und Geburtsdatum; Zuordnung zur Quelle bei der Migration; Läufe mit Rückweg-Snapshot
create table import_konflikte (
  id           uuid primary key default gen_random_uuid(),
  quelle       text not null check (quelle in ('djb-import', 'hajime-pro', 'dojo-master-pro', 'ist-stand')),
  verein_id    uuid not null references vereine(id),
  quelle_ref   text,                                  -- DJB-ID bzw. Kennung in der Quelle
  zeile        integer,
  vorname      text not null,
  nachname     text not null,
  geburtsdatum date,
  kandidat_mitglied_id uuid references mitglieder(id),
  status       text not null default 'offen' check (status in ('offen', 'zugeordnet', 'neu_angelegt', 'verworfen')),
  erfasst_am   timestamptz not null default now(),
  entschieden_am timestamptz,
  entschieden_von uuid
);
create index import_konflikte_verein_idx on import_konflikte (verein_id, status);

create table migration_laeufe (
  id                  uuid primary key default gen_random_uuid(),
  quelle              text not null,
  trockenlauf         boolean not null,
  snapshot_bestaetigt boolean not null default false,
  gestartet_am        timestamptz not null default now(),
  bericht             jsonb
);
create table migration_zuordnung (
  quelle        text not null,
  quelle_id     text not null,
  person_id     uuid not null references personen(id),
  mitglied_id   uuid references mitglieder(id),
  lauf_id       uuid references migration_laeufe(id),
  primary key (quelle, quelle_id)
);
