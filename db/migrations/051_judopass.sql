-- Epic 9 (FR-30 bis FR-33, FR-45, AD-14): digitaler Judopass mit signierten Codes, Anträgen, Sperrliste und Jahressichtmarken
create sequence judopass_nr_seq start 100000;

-- Eigene Schlüsselreihe, getrennt von den Token-Schlüsseln; alte öffentliche Schlüssel bleiben abrufbar (Rotation)
create table judopass_schluessel (
  kid               text primary key,
  oeffentlich       text not null,                    -- Ed25519, PEM (SPKI)
  privat_enc        text not null,                    -- Ed25519, PKCS8, mit dem KEK verschlüsselt
  symmetrisch_enc   text not null,                    -- AES-256-Schlüssel für den Code-Inhalt, mit dem KEK verschlüsselt
  status            text not null default 'aktiv' check (status in ('aktiv', 'rotiert')),
  erstellt_am       timestamptz not null default now()
);
create unique index judopass_schluessel_aktiv_uq on judopass_schluessel (status) where status = 'aktiv';

create table judopass_antraege (
  id              uuid primary key default gen_random_uuid(),
  person_id       uuid not null references personen(id),
  verein_id       uuid not null references vereine(id),         -- Heimatverein; der Landesverband ergibt sich aus dem Verbandsbaum (folgt dem Verbandswechsel)
  art             text not null check (art in ('erteilung', 'aenderung', 'verlaengerung')),
  status          text not null default 'offen' check (status in ('offen', 'genehmigt', 'abgelehnt', 'zurueckgezogen')),
  daten           jsonb not null default '{}',                  -- Vorname, Nachname, Geburtsdatum, Nationalität (Änderung/Erteilung)
  stand           text not null,                                -- Fingerabdruck der Passdaten bei der Antragstellung
  jahr            integer,                                      -- Verlängerung: bis 31.12. dieses Jahres
  grund           text,
  gestellt_von    uuid,
  entschieden_von uuid,
  entschieden_am  timestamptz,
  erstellt_am     timestamptz not null default now(),
  change_seq      bigint not null default nextval('change_seq'),
  change_xid      xid8 not null default pg_current_xact_id(),
  geaendert_am    timestamptz not null default now(),
  check ((art = 'verlaengerung') = (jahr is not null))
);
create trigger judopass_antraege_touch before insert or update on judopass_antraege for each row execute function stammdaten_touch();
create index judopass_antraege_verein_idx on judopass_antraege (verein_id, status);
create unique index judopass_antrag_offen_uq on judopass_antraege (person_id, art, coalesce(jahr, 0)) where status = 'offen';

create table judopass_codes (
  id          uuid primary key default gen_random_uuid(),
  lizenz_id   uuid not null references lizenzen(id),
  kid         text not null references judopass_schluessel(kid),
  code        text not null,
  status      text not null default 'aktuell' check (status in ('aktuell', 'ersetzt', 'widerrufen', 'ausgesetzt')),
  erzeugt_am  timestamptz not null default now(),
  ungueltig_seit timestamptz
);
create unique index judopass_code_aktuell_uq on judopass_codes (lizenz_id) where status = 'aktuell';
create index judopass_codes_sperre_idx on judopass_codes (status) where status <> 'aktuell';

-- Genau eine Jahressichtmarke je Pass und Jahr (NFR-19)
create table judopass_sichtmarken (
  id            uuid not null unique default gen_random_uuid(),
  lizenz_id     uuid not null references lizenzen(id),
  jahr          integer not null,
  status        text not null default 'gebucht' check (status in ('gebucht', 'storniert')),
  gueltig_bis_vorher date,
  gebucht_am    timestamptz not null default now(),
  primary key (lizenz_id, jahr)
);

-- Ein wirksamer Judopass je Person (Klärung F12): der zweite wird von der Datenbank abgewiesen
update lizenzen l set widerrufen_am = now(), widerruf_grund = 'Doppelter Pass bei der Umstellung'
  from (select id, row_number() over (partition by person_id order by gueltig_bis desc nulls first, erstellt_am desc, id) as rn
          from lizenzen where art = 'judopass' and widerrufen_am is null and geloescht_am is null) d
 where l.id = d.id and d.rn > 1;
create unique index lizenzen_judopass_einmal_uq on lizenzen (person_id) where art = 'judopass' and widerrufen_am is null and geloescht_am is null;

-- Passdaten der Person: das Modul judopass liest und schreibt sie nur über diese Funktionen
create function person_passdaten(p_id uuid) returns jsonb language sql stable as $$
  select jsonb_build_object('vorname', vorname, 'nachname', nachname, 'geburtsdatum', geburtsdatum, 'nationalitaet', nationalitaet) from personen where id = p_id
$$;
create function person_passdaten_setzen(p_id uuid, p jsonb, p_von uuid) returns void language sql as $$
  update personen set vorname = coalesce(p->>'vorname', vorname), nachname = coalesce(p->>'nachname', nachname),
         geburtsdatum = coalesce((p->>'geburtsdatum')::date, geburtsdatum), nationalitaet = coalesce(p->>'nationalitaet', nationalitaet), geaendert_von = p_von
   where id = p_id
$$;
create function personen_im_verein(p_personen uuid[], p_verein uuid) returns setof uuid language sql stable as $$
  select p from unnest(p_personen) p where person_heimatverein(p) = p_verein
$$;
