-- Epic 11 (FR-56 bis FR-60, FR-39): Lehrgangstypen, Lehrgänge, Freigabe, Anmeldung mit Warteliste, signierte Nachweise
create table lehrgangstypen (
  id                    uuid primary key default gen_random_uuid(),
  verband_id            uuid not null references verbaende(id),          -- wer den Typ festlegt (DJB, Landesverband)
  schluessel            text not null check (schluessel ~ '^[a-z][a-z0-9_]{1,59}$'),
  name                  text not null,
  beschreibung          text,
  mit_erfolgskontrolle  boolean not null default false,
  lerneinheiten         numeric(4,1),
  aktiv                 boolean not null default true,
  erstellt_am           timestamptz not null default now(),
  geaendert_am          timestamptz not null default now(),
  change_seq            bigint not null default nextval('change_seq'),
  change_xid            xid8 not null default pg_current_xact_id(),
  unique (verband_id, schluessel)
);
create trigger lehrgangstypen_touch before insert or update on lehrgangstypen for each row execute function stammdaten_touch();
create table lehrgangstyp_voraussetzungen (
  id                       uuid primary key default gen_random_uuid(),
  lehrgangstyp_id          uuid not null references lehrgangstypen(id) on delete cascade,
  art                      text not null check (art in ('graduierung', 'lizenz', 'mindestalter')),
  min_rang                 smallint check (min_rang between 1 and 19),
  lizenzart_id             uuid references lizenzarten(id),
  lizenz_muss_gueltig_sein boolean not null default true,
  mindestalter_jahre       integer check (mindestalter_jahre >= 0),
  check ((art = 'graduierung') = (min_rang is not null)),
  check ((art = 'lizenz') = (lizenzart_id is not null)),
  check ((art = 'mindestalter') = (mindestalter_jahre is not null))
);
create table lehrgangstyp_ergebnisse (
  lehrgangstyp_id uuid not null references lehrgangstypen(id) on delete cascade,
  lizenzart_id    uuid not null references lizenzarten(id),
  laufzeit_monate integer check (laufzeit_monate > 0),
  primary key (lehrgangstyp_id, lizenzart_id)
);
create table lehrgangstyp_befugnisse (
  id              uuid primary key default gen_random_uuid(),
  lehrgangstyp_id uuid not null references lehrgangstypen(id) on delete cascade,
  aktion          text not null default 'erteilen' check (aktion = 'erteilen'),
  rolle           text,                                       -- Verbandsrolle (Schlüssel)
  lizenzart_id    uuid references lizenzarten(id),
  check (num_nonnulls(rolle, lizenzart_id) = 1)
);

create table lehrgaenge (
  id                       uuid primary key default gen_random_uuid(),
  lehrgangstyp_id          uuid not null references lehrgangstypen(id),
  veranstalter_verein_id   uuid references vereine(id),
  veranstalter_verband_id  uuid references verbaende(id),
  offen_fuer_verband_id    uuid not null references verbaende(id),
  titel                    text not null,
  beschreibung             text,
  beginn                   timestamptz not null,
  ende                     timestamptz not null,
  ort                      text,
  leitung                  text,
  max_teilnehmer           integer check (max_teilnehmer is null or max_teilnehmer > 0),
  anmeldeschluss           timestamptz,
  mindestalter_jahre       integer check (mindestalter_jahre >= 0),
  gebuehr_cent             integer not null default 0 check (gebuehr_cent >= 0),
  abrechnender_verband_id  uuid not null references verbaende(id),
  zustaendiger_verband_id  uuid not null references verbaende(id),   -- Stelle der Freigabe nach der Zuständigkeitstabelle (P20)
  voraussetzungen_stand    jsonb,
  teilnehmer_anzahl        integer,
  status                   text not null default 'entwurf' check (status in ('entwurf', 'eingereicht', 'freigegeben', 'abgelehnt', 'veroeffentlicht', 'durchgefuehrt', 'abgeschlossen', 'abgesagt')),
  beantragt_von            uuid not null,
  eingereicht_am           timestamptz,
  freigegeben_von          uuid,
  freigegeben_am           timestamptz,
  abgeschlossen_von        uuid,
  abgeschlossen_am         timestamptz,
  erinnert_am              timestamptz,
  eskaliert_am             timestamptz,
  aenderung_mitgeteilt_am  timestamptz,
  erstellt_am              timestamptz not null default now(),
  geaendert_am             timestamptz not null default now(),
  change_seq               bigint not null default nextval('change_seq'),
  change_xid               xid8 not null default pg_current_xact_id(),
  check (num_nonnulls(veranstalter_verein_id, veranstalter_verband_id) = 1),
  check (ende >= beginn),
  check (anmeldeschluss is null or anmeldeschluss <= beginn)
);
create trigger lehrgaenge_touch before insert or update on lehrgaenge for each row execute function stammdaten_touch();
create index lehrgaenge_status_idx on lehrgaenge (status, zustaendiger_verband_id);

create table lehrgang_freigaben (
  id             uuid primary key default gen_random_uuid(),
  lehrgang_id    uuid not null references lehrgaenge(id),
  entscheidung   text not null check (entscheidung in ('freigegeben', 'abgelehnt')),
  art            text not null default 'normal' check (art in ('normal', 'selbst', 'ersatz')),
  grund          text,
  gebuehr_alt_cent integer, gebuehr_neu_cent integer,
  entschieden_von uuid not null,
  entschieden_am timestamptz not null
);
create table lehrgang_organisatoren (
  lehrgang_id uuid not null references lehrgaenge(id) on delete cascade,
  benutzer_id uuid not null,
  primary key (lehrgang_id, benutzer_id)
);
create table lehrgang_anmeldungen (
  id             uuid primary key default gen_random_uuid(),
  lehrgang_id    uuid not null references lehrgaenge(id),
  person_id      uuid not null references personen(id),
  verein_id      uuid references vereine(id),
  angemeldet_von uuid not null,
  angemeldet_am  timestamptz not null,
  status         text not null default 'angemeldet' check (status in ('angemeldet', 'warteliste', 'abgemeldet', 'teilgenommen', 'nicht_erschienen')),
  ergebnis       text check (ergebnis in ('erfolgreich', 'nicht_erfolgreich')),
  anwesend       boolean,
  erteilte_lizenz_id uuid references lizenzen(id),
  bestaetigt_von uuid, bestaetigt_am timestamptz,
  verbindlich_am timestamptz,
  unique (lehrgang_id, person_id)
);
create index lehrgang_anmeldungen_status_idx on lehrgang_anmeldungen (lehrgang_id, status, angemeldet_am);
create table lehrgang_nachweise (
  id             uuid primary key default gen_random_uuid(),
  anmeldung_id   uuid not null references lehrgang_anmeldungen(id),
  person_id      uuid not null references personen(id),
  lehrgang_id    uuid not null references lehrgaenge(id),
  lehrgangstyp_id uuid not null references lehrgangstypen(id),
  titel          text not null,
  datum_von      date not null,
  datum_bis      date not null,
  veranstalter   text not null,
  lerneinheiten  numeric(4,1),
  ergebnis       text check (ergebnis in ('teilgenommen', 'erfolgreich', 'nicht_erfolgreich')),
  erteilte_lizenz text,
  ausgestellt_am timestamptz not null,
  signatur       text not null,
  schluessel_kid text not null,
  pruefcode      text not null unique,
  widerrufen_am  timestamptz,
  widerruf_grund text
);
create unique index nachweis_je_anmeldung_uq on lehrgang_nachweise (anmeldung_id) where widerrufen_am is null;
-- Nachweise ändert niemand außer dem Widerruf
create function nachweis_unveraenderlich() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then raise exception 'Nachweise werden nicht gelöscht' using errcode = 'check_violation', constraint = 'nachweis_unveraenderlich'; end if;
  if old.widerrufen_am is not null
     or (to_jsonb(new) - 'widerrufen_am' - 'widerruf_grund') is distinct from (to_jsonb(old) - 'widerrufen_am' - 'widerruf_grund')
     or (new.widerrufen_am is not null and coalesce(new.widerruf_grund, '') = '') then
    raise exception 'Ein Nachweis ist unveränderlich; nur der Widerruf mit Grund ist möglich' using errcode = 'check_violation', constraint = 'nachweis_unveraenderlich';
  end if;
  return new;
end $$;
create trigger nachweis_schutz before update or delete on lehrgang_nachweise for each row execute function nachweis_unveraenderlich();

-- Hilfsfunktionen: Daten, die das Modul lehrgaenge nicht selbst liest
create function person_im_verband(p_person uuid, p_verband uuid) returns boolean language sql stable as $$
  select exists (select 1 from mitglieder m join verband_pfade p on p.nachfahr_id = m.verein_id and p.vorfahr_id = p_verband
                  where m.person_id = p_person and m.geloescht_am is null and m.anonymisiert_am is null and m.status <> 'ausgetreten')
$$;
create function person_hat_lizenz(p_person uuid, p_lizenzart uuid, p_tag date, p_gueltig boolean) returns boolean language sql stable as $$
  select exists (select 1 from lizenzen l where l.person_id = p_person and l.lizenzart_id = p_lizenzart and l.geloescht_am is null and l.widerrufen_am is null
                    and (not p_gueltig or ((l.gueltig_von is null or l.gueltig_von <= p_tag) and (l.gueltig_bis is null or l.gueltig_bis >= p_tag))))
$$;
create function person_alter_am(p_id uuid, p_tag date) returns integer language sql stable as $$
  select extract(year from age(p_tag, geburtsdatum))::int from personen where id = p_id and geburtsdatum is not null
$$;
