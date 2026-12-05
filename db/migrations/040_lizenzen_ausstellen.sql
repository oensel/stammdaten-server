-- Story 4.2 (FR-27): Lizenzen ausstellen, aussetzen, widerrufen; Ablaufwarnungen genau einmal je Stufe.
create extension if not exists btree_gist;

alter table lizenzen
  add column fuer_verein_id   uuid references vereine(id),     -- Startrechte gelten für einen Verein (Story 4.3)
  add column widerruf_grund   text,
  add column saison           text;
-- Nummern der neuen Lizenzen (ohne Verein) sind je Art eindeutig; die Altnummern bleiben je Verein eindeutig
create unique index lizenzen_art_nummer_uq on lizenzen (lizenzart_id, nummer)
  where nummer is not null and geloescht_am is null and widerrufen_am is null and verein_id is null;

create table lizenz_aussetzungen (
  id              uuid primary key default gen_random_uuid(),
  lizenz_id       uuid not null references lizenzen(id),
  von             date not null,
  bis             date,                                         -- leer = bis auf Weiteres
  grund           text,
  ausgesetzt_von  uuid,
  erstellt_am     timestamptz not null default now(),
  check (bis is null or bis >= von),
  constraint lizenz_aussetzung_ueberlappt exclude using gist (lizenz_id with =, daterange(von, coalesce(bis, 'infinity'::date), '[]') with &&)
);
create index lizenz_aussetzungen_lizenz_idx on lizenz_aussetzungen (lizenz_id);

-- Eine Warnung je Lizenz, Ablaufdatum und Stufe (Tage vor Ablauf); eine Verlängerung ändert das Datum und beginnt neu
create table lizenz_warnungen (
  lizenz_id    uuid not null references lizenzen(id),
  gueltig_bis  date not null,
  stufe        smallint not null,
  gesendet_am  timestamptz not null,
  primary key (lizenz_id, gueltig_bis, stufe)
);

-- Landesverbände setzen Lizenzen aus (Aussteller der Lizenzart)
insert into rollen_berechtigungen (rolle_id, recht, operation)
select r.id, 'lizenz_aussetzung', o.operation from rollen r, (values ('ANLEGEN'), ('AENDERN')) as o (operation)
 where r.schluessel = 'lv_admin' and r.verein_id is null
on conflict do nothing;
