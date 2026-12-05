-- Epic 5 (FR-40 bis FR-44, FR-49): Gebührenarten mit Entscheidungsebene, Regeln je Ebene, Forderungen.
-- Ebenen: 1 DJB, 2 Landesverband, 3 Bezirk, 4 Kreis, 5 Verein.
create table gebuehrenarten (
  schluessel           text primary key check (schluessel ~ '^[a-z][a-z0-9_]{1,59}$'),
  name                 text not null,
  ziel_art             text check (ziel_art in ('kyu', 'dan')),
  setzende_ebene       smallint not null check (setzende_ebene between 1 and 5),       -- höchste Ebene, die Regeln dieser Art setzt
  entscheidungsebene   smallint not null check (entscheidungsebene between 1 and 5),   -- tiefste Ebene, die setzen oder überschreiben darf
  standard_zahler      text not null check (standard_zahler in ('verein', 'person')),
  standard_empfaenger  text not null check (standard_empfaenger in ('verein', 'kreis', 'bezirk', 'landesverband', 'djb', 'veranstalter')),
  geaendert_am         timestamptz not null default now(),
  geaendert_von        uuid,
  check (setzende_ebene <= entscheidungsebene)
);
insert into gebuehrenarten (schluessel, name, ziel_art, setzende_ebene, entscheidungsebene, standard_zahler, standard_empfaenger) values
  ('judopass',                 'Judopass',                            null,  1, 4, 'verein', 'landesverband'),
  ('jahressichtmarke',         'Jahressichtmarke',                    null,  1, 4, 'verein', 'landesverband'),
  ('pruefungsgebuehr_kyu',     'Prüfungsgebühr Kyu',                  'kyu', 1, 5, 'person', 'verein'),
  ('modulgebuehr_kyu',         'Modulgebühr Kyu',                     'kyu', 1, 5, 'person', 'verein'),
  ('graduierungsgebuehr_kyu',  'Graduierungsgebühr Kyu (Prüfungsmarke)', 'kyu', 1, 4, 'verein', 'landesverband'),
  ('modulgebuehr_dan',         'Modulgebühr Dan',                     'dan', 1, 5, 'person', 'landesverband'),
  ('graduierungsgebuehr_dan',  'Graduierungsgebühr Dan',              'dan', 1, 2, 'person', 'landesverband'),
  ('mitgliedsbeitrag',         'Mitgliedsbeitrag',                    null,  5, 5, 'person', 'verein'),
  ('lehrgangsgebuehr',         'Lehrgangsgebühr',                     null,  1, 5, 'person', 'veranstalter'),
  ('startgeld',                'Startgeld',                           null,  1, 5, 'verein', 'veranstalter'),
  ('veranstaltungsgebuehr',    'Veranstaltungsgebühr',                null,  1, 5, 'person', 'veranstalter');

create table gebuehrenregeln (
  id                uuid primary key default gen_random_uuid(),
  art               text not null references gebuehrenarten(schluessel),
  setzer_verband_id uuid references verbaende(id),
  setzer_verein_id  uuid references vereine(id),
  ebene             smallint not null check (ebene between 1 and 5),
  preis_cent        int not null check (preis_cent >= 0),                   -- 0 ist erlaubt
  modul             text,                                                    -- abweichender Preis eines Moduls (Bezeichner aus Epic 6)
  ziel_stufe        smallint,                                                -- Preis eines Zielgrades; leer = Standardpreis der Gradart
  zahler            text not null check (zahler in ('verein', 'person')),
  empfaenger        text not null check (empfaenger in ('verein', 'kreis', 'bezirk', 'landesverband', 'djb', 'veranstalter')),
  gueltig_ab        date not null,
  festgelegt_von    uuid,
  erstellt_am       timestamptz not null default now(),
  check (num_nonnulls(setzer_verband_id, setzer_verein_id) = 1)
);
create unique index gebuehrenregeln_eindeutig on gebuehrenregeln (coalesce(setzer_verband_id, setzer_verein_id), art, coalesce(modul, ''), coalesce(ziel_stufe, 0), gueltig_ab);
create index gebuehrenregeln_art_idx on gebuehrenregeln (art, gueltig_ab);

create table forderungen (
  id                   uuid primary key default gen_random_uuid(),
  art                  text not null references gebuehrenarten(schluessel),
  bezug_art            text not null,
  bezug_id             uuid not null,
  person_id            uuid references personen(id),                        -- Teilnehmer bzw. Prüfling
  zahler_verein_id     uuid references vereine(id),
  zahler_person_id     uuid references personen(id),
  empfaenger_verein_id uuid references vereine(id),
  empfaenger_verband_id uuid references verbaende(id),
  bezugsverein_id      uuid not null references vereine(id),
  leistungsdatum       date not null,
  betrag_cent          int,
  modul                text,
  ziel_stufe           smallint,
  gutschrift_fuer_id   uuid references forderungen(id),
  status               text not null default 'offen'
                       check (status in ('zurueckgestellt', 'offen', 'abgerechnet', 'eingezogen', 'bezahlt', 'zurueckgebucht', 'erlassen', 'storniert')),
  storniert_am         timestamptz,
  erstellt_am          timestamptz not null default now(),
  change_seq           bigint not null default nextval('change_seq'),
  change_xid           xid8 not null default pg_current_xact_id(),
  geaendert_am         timestamptz not null default now(),
  check (num_nonnulls(zahler_verein_id, zahler_person_id) = 1),
  check (num_nonnulls(empfaenger_verein_id, empfaenger_verband_id) = 1),
  check ((status = 'zurueckgestellt') = (betrag_cent is null))
);
create trigger forderungen_touch before insert or update on forderungen for each row execute function stammdaten_touch();
-- Je Bezug und Art keine zweite nicht stornierte Forderung; nach dem Storno ist eine neue möglich (Gutschriften zählen eigenständig)
create unique index forderung_einmal on forderungen (bezug_art, bezug_id, art, coalesce(modul, ''), coalesce(gutschrift_fuer_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where status <> 'storniert';
create index forderungen_empfaenger_verein_idx on forderungen (empfaenger_verein_id, status);
create index forderungen_zahler_person_idx on forderungen (zahler_person_id);

create table forderung_verlauf (
  id            bigint generated always as identity primary key,
  forderung_id  uuid not null references forderungen(id),
  von_status    text,
  nach_status   text not null,
  grund         text,
  benutzer_id   uuid,
  zeitpunkt     timestamptz not null
);
create index forderung_verlauf_idx on forderung_verlauf (forderung_id);

-- Die Zusammenführung (Story 3.11) hängt Personen um: ihre Forderungen folgen, die Beträge bleiben
create function person_forderungen_umhaengen() returns trigger language plpgsql as $$
begin
  update forderungen set person_id = new.zusammengefuehrt_in where person_id = new.id;
  update forderungen set zahler_person_id = new.zusammengefuehrt_in where zahler_person_id = new.id;
  return new;
end $$;
create trigger personen_forderungen after update of zusammengefuehrt_in on personen for each row
  when (old.zusammengefuehrt_in is null and new.zusammengefuehrt_in is not null) execute function person_forderungen_umhaengen();

-- Vereine sehen und melden ihre Forderungen (Dojo Master Pro, FR-49)
insert into rollen_berechtigungen (rolle_id, recht, operation)
select r.id, 'forderungen', o.operation from rollen r, (values ('LESEN'), ('AENDERN')) as o (operation)
 where r.schluessel in ('admin', 'kassierer') and r.verein_id is null
on conflict do nothing;
update anwendungen set scopes = scopes || '{forderungen:verein}' where schluessel = 'dojo-master-pro' and not ('forderungen:verein' = any(scopes));
