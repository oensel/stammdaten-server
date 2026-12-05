-- Stories 6.3, 6.4 (FR-35, FR-74): versionierte Prüfungsordnungen mit Graden, Modulen und Voraussetzungen.
create extension if not exists btree_gist;

create table pruefungsordnungen (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  art           text not null check (art in ('kyu', 'dan')),
  gueltig_ab    date not null,
  gueltig_bis   date,
  quelle        text not null default 'manuell' check (quelle in ('manuell', 'kyu-manager-pro')),
  paket_version text,                                           -- Programmpaket der Quelle, z. B. djb-2025
  erstellt_am   timestamptz not null default now(),
  erstellt_von  uuid,
  check (gueltig_bis is null or gueltig_bis >= gueltig_ab),
  constraint pruefungsordnung_ueberlappt exclude using gist (art with =, daterange(gueltig_ab, coalesce(gueltig_bis, 'infinity'::date), '[]') with &&)
);
create unique index pruefungsordnung_paket_uq on pruefungsordnungen (quelle, paket_version) where paket_version is not null;

create table module (
  id                   uuid primary key default gen_random_uuid(),
  pruefungsordnung_id  uuid not null references pruefungsordnungen(id),
  ziel_art             text not null check (ziel_art in ('kyu', 'dan')),
  ziel_stufe           smallint not null check (ziel_stufe between 1 and 10),
  schluessel           text not null check (schluessel ~ '^[A-Za-z0-9_.-]{1,40}$'),
  name                 text not null,
  pflicht              boolean not null default true,
  sortierung           int not null default 100,
  unique (pruefungsordnung_id, ziel_art, ziel_stufe, schluessel)
);
create index module_ordnung_idx on module (pruefungsordnung_id, ziel_art, ziel_stufe);

-- Bestandene Module der alten Ordnung zählen weiter: ein altes Modul zählt als neues Modul (höchstens für eines)
create table modul_anrechnungen (
  altes_modul_id uuid not null references module(id),
  neues_modul_id uuid not null references module(id),
  primary key (altes_modul_id, neues_modul_id),
  check (altes_modul_id <> neues_modul_id)
);
create unique index modul_anrechnung_alt_uq on modul_anrechnungen (altes_modul_id);
create function modul_anrechnung_pruefen() returns trigger language plpgsql as $$
declare a module; n module;
begin
  select * into a from module where id = new.altes_modul_id;
  select * into n from module where id = new.neues_modul_id;
  if a.ziel_art <> n.ziel_art or a.ziel_stufe <> n.ziel_stufe or a.pruefungsordnung_id = n.pruefungsordnung_id then
    raise exception 'Anrechnung nur zwischen Ordnungen und für denselben Grad' using errcode = 'check_violation', constraint = 'anrechnung_unzulaessig';
  end if;
  return new;
end $$;
create trigger modul_anrechnung_pruefen before insert or update on modul_anrechnungen for each row execute function modul_anrechnung_pruefen();

create table grad_voraussetzungen (
  pruefungsordnung_id uuid not null references pruefungsordnungen(id),
  ziel_art            text not null check (ziel_art in ('kyu', 'dan')),
  ziel_stufe          smallint not null,
  wartezeit_monate    int check (wartezeit_monate >= 0),             -- seit der letzten Graduierung
  mindestalter_jahre  int check (mindestalter_jahre >= 0),
  quelle              text not null default 'manuell' check (quelle in ('manuell', 'kyu-manager-pro')),
  primary key (pruefungsordnung_id, ziel_art, ziel_stufe)
);
-- Pflichtlehrgänge sind erfassbar; geprüft werden sie ab Epic 11 (Lehrgangstypen)
create table grad_voraussetzung_lehrgaenge (
  pruefungsordnung_id  uuid not null,
  ziel_art             text not null,
  ziel_stufe           smallint not null,
  lehrgangstyp         text not null,
  hoechstens_monate_alt int check (hoechstens_monate_alt > 0),
  primary key (pruefungsordnung_id, ziel_art, ziel_stufe, lehrgangstyp),
  foreign key (pruefungsordnung_id, ziel_art, ziel_stufe) references grad_voraussetzungen (pruefungsordnung_id, ziel_art, ziel_stufe)
);

insert into katalog_rechte (schluessel, name, vereinsrolle_erlaubt) values ('pruefungsordnung', 'Prüfungsordnungen', false);
insert into rechte_operationen (recht, operation) values ('pruefungsordnung', 'LESEN'), ('pruefungsordnung', 'ANLEGEN'), ('pruefungsordnung', 'AENDERN');
insert into rollen_berechtigungen (rolle_id, recht, operation)
select r.id, 'pruefungsordnung', o.operation from rollen r, (values ('LESEN'), ('ANLEGEN'), ('AENDERN')) as o (operation) where r.schluessel = 'djb_admin' and r.verein_id is null;
