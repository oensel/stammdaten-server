-- Story 4.1 (FR-26): Lizenzarten-Katalog; Lizenzen gehören der Person, ihre Berechtigungen wirken über darf() (E104).
-- Additiv: die Spalten verein_id/mitglied_id/art bleiben für /v1 und den Altabgleich, Trigger halten sie und die neuen Spalten im Gleichschritt.
create table lizenzarten (
  id                       uuid primary key default gen_random_uuid(),
  schluessel               text not null unique check (schluessel ~ '^[a-z][a-z0-9_]{1,59}$'),
  name                     text not null,
  geltung                  text not null check (geltung in ('bundesweit', 'verband')),
  ausstellende_ebenen      text[] not null default '{}' check (ausstellende_ebenen <@ array['dachverband', 'landesverband', 'bezirk', 'kreis', 'verein']),
  standard_laufzeit_monate int check (standard_laufzeit_monate > 0),
  gradart                  text check (gradart in ('kyu', 'dan')),
  einmal_je_person         boolean not null default false,
  aussetzbar               boolean not null default false,
  im_abgleich              boolean not null default true,
  braucht_verein           boolean not null default false,
  hat_aztec_code           boolean not null default false,
  verband_id               uuid references verbaende(id),
  erstellt_am              timestamptz not null default now(),
  geaendert_am             timestamptz not null default now(),
  geaendert_von            uuid,
  geloescht_am             timestamptz,
  change_seq               bigint not null default nextval('change_seq'),
  change_xid               xid8 not null default pg_current_xact_id()
);
create trigger lizenzarten_touch before insert or update on lizenzarten for each row execute function stammdaten_touch();

create table lizenzart_berechtigungen (
  lizenzart_id   uuid not null references lizenzarten(id) on delete cascade,
  recht          text not null,
  operation      text not null,
  datenfilter_id uuid references datenfilter(id),
  primary key (lizenzart_id, recht, operation),
  constraint operation_nicht_definiert foreign key (recht, operation) references rechte_operationen (recht, operation)
);

insert into lizenzarten (schluessel, name, geltung, ausstellende_ebenen, standard_laufzeit_monate, gradart, einmal_je_person, aussetzbar, im_abgleich, braucht_verein, hat_aztec_code) values
  ('judopass',                   'Judopass',                                'bundesweit', '{landesverband}',             12,   null,  true,  false, true,  false, true),
  ('wettkampflizenz',            'Wettkampflizenz',                         'bundesweit', '{dachverband}',               null, null,  false, false, true,  false, false),
  ('wettkampflizenz_einzel',     'Einzelstartrecht',                        'bundesweit', '{dachverband}',               12,   null,  false, false, true,  true,  false),
  ('wettkampflizenz_mannschaft', 'Mannschaftsstartrecht',                   'bundesweit', '{dachverband}',               12,   null,  false, true,  true,  true,  false),
  ('graduierungslizenz',         'Graduierungslizenz',                      'verband',    '{landesverband}',             null, null,  false, false, true,  false, false),
  ('pruefer_lizenz',             'Prüferlizenz',                            'verband',    '{landesverband}',             null, null,  false, false, true,  false, false),
  ('trainerlizenz',              'Trainerlizenz',                           'bundesweit', '{dachverband,landesverband}', null, null,  false, false, true,  false, false),
  ('trainer_a',                  'Trainer A',                               'bundesweit', '{dachverband,landesverband}', 48,   null,  false, false, true,  false, false),
  ('trainer_b',                  'Trainer B',                               'bundesweit', '{dachverband,landesverband}', 48,   null,  false, false, true,  false, false),
  ('trainer_c',                  'Trainer C',                               'bundesweit', '{dachverband,landesverband}', 48,   null,  false, false, true,  false, false),
  ('efz_pruefer',                'Prüfer für erweiterte Führungszeugnisse', 'verband',    '{landesverband}',             null, null,  false, false, true,  false, false),
  ('ehrenkodex',                 'Ehrenkodex',                              'bundesweit', '{}',                          null, null,  false, false, true,  false, false),
  ('erste_hilfe',                'Erste Hilfe',                             'bundesweit', '{}',                          24,   null,  false, false, true,  false, false),
  ('sonstige',                   'Sonstige Lizenz',                         'bundesweit', '{}',                          null, null,  false, false, true,  false, false),
  ('fuehrungszeugnis',           'Führungszeugnis (Einsicht)',              'bundesweit', '{}',                          null, null,  false, false, false, false, false),
  ('kyu_pruefer',                'Kyu-Prüfer',                              'verband',    '{landesverband}',             null, 'kyu', false, false, true,  false, false),
  ('kreis_dan_vorsitzender',     'Kreis-Dan-Vorsitzender',                  'verband',    '{landesverband}',             null, 'dan', false, false, true,  false, false),
  ('dan_pruefer',                'Dan-Prüfer',                              'verband',    '{landesverband}',             null, 'dan', false, false, true,  false, false),
  ('dan_pruefungsbeauftragter',  'Dan-Prüfungsbeauftragter',                'verband',    '{landesverband}',             null, 'dan', false, false, true,  false, false);

-- Prüferlizenzen gewähren Prüfungsrechte; alle übrigen Arten sind reine Nachweise (E23)
insert into lizenzart_berechtigungen (lizenzart_id, recht, operation, datenfilter_id)
select a.id, b.recht, b.operation, (select id from datenfilter where schluessel = b.filter)
  from lizenzarten a join (values
    ('kyu_pruefer', 'pruefung', 'LESEN', 'pruefung_8_bis_2_kyu'), ('kyu_pruefer', 'pruefung', 'ANLEGEN', 'pruefung_8_bis_2_kyu'),
    ('kyu_pruefer', 'pruefung', 'AENDERN', 'pruefung_8_bis_2_kyu'), ('kyu_pruefer', 'pruefung_abnahme', 'AENDERN', 'pruefung_8_bis_2_kyu'),
    ('kyu_pruefer', 'pruefung_abschluss', 'AENDERN', 'pruefung_8_bis_2_kyu'),
    ('kreis_dan_vorsitzender', 'pruefung', 'LESEN', 'pruefung_1_kyu'), ('kreis_dan_vorsitzender', 'pruefung', 'ANLEGEN', 'pruefung_1_kyu'),
    ('kreis_dan_vorsitzender', 'pruefung', 'AENDERN', 'pruefung_1_kyu'), ('kreis_dan_vorsitzender', 'pruefung_abnahme', 'AENDERN', 'pruefung_1_kyu'),
    ('kreis_dan_vorsitzender', 'pruefung_abschluss', 'AENDERN', 'pruefung_1_kyu'),
    ('dan_pruefer', 'pruefung', 'LESEN', 'pruefung_dan'), ('dan_pruefer', 'pruefung_abnahme', 'AENDERN', 'pruefung_dan'),
    ('dan_pruefungsbeauftragter', 'pruefung', 'LESEN', 'pruefung_dan'), ('dan_pruefungsbeauftragter', 'pruefung', 'ANLEGEN', 'pruefung_dan'),
    ('dan_pruefungsbeauftragter', 'pruefung', 'AENDERN', 'pruefung_dan'), ('dan_pruefungsbeauftragter', 'pruefung_abschluss', 'AENDERN', 'pruefung_dan')
  ) as b (art, recht, operation, filter) on b.art = a.schluessel;

-- Lizenzen: Inhaber ist die Person; der Geltungsbereich steht an der Lizenz
alter table lizenzen
  add column lizenzart_id               uuid references lizenzarten(id),
  add column person_id                  uuid references personen(id),
  add column gilt_in_verband_id         uuid references verbaende(id),
  add column ausgestellt_von_verband_id uuid references verbaende(id),
  add column gueltig_von                date,
  add column widerrufen_am              timestamptz;
alter table lizenzen drop constraint lizenzen_art_check;
alter table lizenzen alter column verein_id drop not null, alter column mitglied_id drop not null;
update lizenzen l set lizenzart_id = a.id from lizenzarten a where a.schluessel = l.art;
update lizenzen l set person_id = m.person_id from mitglieder m where m.id = l.mitglied_id;
alter table lizenzen alter column lizenzart_id set not null, alter column person_id set not null;
alter table lizenzen add constraint lizenz_verein_und_mitglied check ((verein_id is null) = (mitglied_id is null));
alter table lizenzen add constraint lizenz_zeitraum check (gueltig_bis is null or gueltig_von is null or gueltig_bis >= gueltig_von);
create index lizenzen_person_idx on lizenzen (person_id, lizenzart_id);

-- Altweg (/v1, Import) setzt mitglied_id und art; neue Wege setzen person_id und lizenzart_id. Der Trigger gleicht beide ab.
create function lizenz_ableiten() returns trigger language plpgsql as $$
begin
  if new.person_id is null and new.mitglied_id is not null then
    select person_id into new.person_id from mitglieder where id = new.mitglied_id;
  end if;
  if new.lizenzart_id is null then
    select id into new.lizenzart_id from lizenzarten where schluessel = new.art;
  end if;
  if new.art is null then
    select schluessel into new.art from lizenzarten where id = new.lizenzart_id;
  end if;
  return new;
end $$;
create trigger lizenzen_ableiten before insert or update on lizenzen for each row execute function lizenz_ableiten();

-- Die Zusammenführung (Story 3.11) hängt Mitgliedschaften um; ihre Lizenzen folgen der Person
create function mitglied_person_lizenzen() returns trigger language plpgsql as $$
begin
  update lizenzen set person_id = new.person_id where mitglied_id = new.id and person_id <> new.person_id;
  return new;
end $$;
create trigger mitglieder_person_lizenzen after update of person_id on mitglieder for each row
  when (old.person_id is distinct from new.person_id) execute function mitglied_person_lizenzen();

-- Die Judopass-Suche liest Lizenzen jetzt über die Person
create or replace function personen_zu_judopass(p_nummer text) returns setof uuid language sql stable as $$
  select p.id from lizenzen l join personen p on p.id = l.person_id
   where l.art = 'judopass' and l.geloescht_am is null and l.nummer = btrim(p_nummer)
     and p.zusammengefuehrt_in is null and p.geloescht_am is null
  union
  select id from personen where judopass_hinweis = btrim(p_nummer) and zusammengefuehrt_in is null and geloescht_am is null
$$;
