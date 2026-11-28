-- Epic 10 (FR-47 bis FR-55): Konten, Mandate, Zahlungsweise, Monatsabrechnung, Rechnungslauf, Bankumsätze
create table konten (
  id             uuid primary key default gen_random_uuid(),
  person_id      uuid references personen(id),
  verein_id      uuid references vereine(id),
  verband_id     uuid references verbaende(id),
  kontoinhaber   text not null,
  iban_enc       text not null,                                -- AES-256-GCM, nie im Klartext in Logs, Antworten oder Exporten außer der SEPA-Datei
  iban_hash      text not null,                                -- HMAC-SHA-256 für Dubletten je Inhaber
  iban_maske     text not null,                                -- z. B. DE89 **** **** **** **30 00
  bic            text,
  erstellt_am    timestamptz not null default now(),
  geloescht_am   timestamptz,
  check (num_nonnulls(person_id, verein_id, verband_id) = 1)
);
create unique index konten_je_inhaber_uq on konten (coalesce(person_id, verein_id, verband_id), iban_hash) where geloescht_am is null;

create table mandate (
  id                     uuid primary key default gen_random_uuid(),
  konto_id               uuid not null references konten(id),
  glaeubiger_verband_id  uuid references verbaende(id),
  glaeubiger_verein_id   uuid references vereine(id),
  referenz               text not null unique,
  art                    text not null default 'core' check (art in ('core', 'b2b')),
  status                 text not null default 'aktiv' check (status in ('aktiv', 'bankbestaetigung_ausstehend', 'widerrufen', 'verfallen')),
  quelle                 text not null default 'online' check (quelle in ('online', 'papier', 'migration')),
  text_version           text,
  text_volltext          text,
  haekchen               boolean,                                -- online: nicht vorausgewählt, ausdrücklich gesetzt
  erteilt_von            uuid,
  erteilt_am             timestamptz not null default now(),
  widerrufen_am          timestamptz,
  zuletzt_genutzt_am     timestamptz,
  vorwarnung_am          timestamptz,
  aufbewahren_bis        date,
  check (num_nonnulls(glaeubiger_verband_id, glaeubiger_verein_id) = 1),
  check (quelle <> 'online' or (haekchen is true and text_version is not null and text_volltext is not null and erteilt_von is not null))
);
-- Höchstens ein aktives Mandat je Konto und Gläubiger
create unique index mandat_aktiv_uq on mandate (konto_id, coalesce(glaeubiger_verband_id, glaeubiger_verein_id)) where status in ('aktiv', 'bankbestaetigung_ausstehend');

-- Der Gläubiger braucht Gläubiger-ID und Konto (jeder Verband muss Lastschrift anbieten)
create table glaeubiger (
  verband_id     uuid primary key references verbaende(id),
  glaeubiger_id  text not null,
  konto_id       uuid references konten(id)
);
-- Das Mandat muss zum Gläubiger gehören: ein Verbandsgläubiger hat Gläubiger-ID und Konto, das Konto gehört dem Gläubiger
create function mandat_glaeubiger_pruefen() returns trigger language plpgsql as $$
begin
  if new.glaeubiger_verband_id is not null and not exists (select 1 from glaeubiger g where g.verband_id = new.glaeubiger_verband_id) then
    raise exception 'Der Gläubiger hat keine Gläubiger-ID' using errcode = 'check_violation', constraint = 'mandat_glaeubiger_unbekannt';
  end if;
  return new;
end $$;
create trigger mandat_glaeubiger before insert on mandate for each row execute function mandat_glaeubiger_pruefen();

create table verein_zahlungsweise (
  id           uuid primary key default gen_random_uuid(),
  verein_id    uuid not null references vereine(id),
  verband_id   uuid not null references verbaende(id),
  art          text not null check (art in ('ueberweisung', 'lastschrift')),
  mandat_id    uuid references mandate(id),
  gueltig_ab   date not null check (extract(day from gueltig_ab) = 1),
  geaendert_von uuid,
  grund        text,
  unique (verein_id, verband_id, gueltig_ab),
  check (art = 'ueberweisung' or mandat_id is not null)
);

create table rechnungslaeufe (
  id           uuid primary key default gen_random_uuid(),
  verband_id   uuid not null references verbaende(id),
  status       text not null default 'erstellt' check (status in ('erstellt', 'eingereicht', 'storniert')),
  gestartet_von uuid,
  erstellt_am  timestamptz not null default now(),
  eingereicht_am timestamptz,
  dateien      jsonb not null default '{}'
);
create table abrechnungen (
  id            uuid primary key default gen_random_uuid(),
  verein_id     uuid not null references vereine(id),
  verband_id    uuid not null references verbaende(id),
  monat         date not null check (extract(day from monat) = 1),
  betrag_cent   integer not null,
  vortrag_cent  integer not null default 0,
  zahlungsweise text not null check (zahlungsweise in ('lastschrift', 'ueberweisung')),
  status        text not null default 'erstellt' check (status in ('erstellt', 'versendet', 'eingezogen', 'bezahlt', 'zurueckgebucht', 'storniert')),
  faellig_am    date,
  rechnungslauf_id uuid references rechnungslaeufe(id),
  beleg_csv     text,
  erstellt_am   timestamptz not null default now(),
  aufbewahren_bis date,
  unique (verein_id, verband_id, monat)
);
alter table forderungen
  add column abrechnung_id uuid references abrechnungen(id),
  add column rechnungslauf_id uuid references rechnungslaeufe(id),
  add column zahlungsweise text check (zahlungsweise in ('lastschrift', 'ueberweisung')),
  add column mandat_id uuid references mandate(id),
  add column mahnstufe smallint not null default 0 check (mahnstufe in (0, 1)),
  add column gemahnt_am date,
  add column referenz text generated always as ('FD' || upper(substr(replace(id::text, '-', ''), 1, 14))) stored;
create unique index forderungen_referenz_uq on forderungen (referenz);
create index forderungen_lauf_idx on forderungen (rechnungslauf_id);

-- Bankumsätze (FinTS/CAMT): wiederholbar ohne Dubletten über den Bankschlüssel
create table bank_umsaetze (
  id            uuid primary key default gen_random_uuid(),
  verband_id    uuid not null references verbaende(id),
  bank_ref      text not null,
  betrag_cent   integer not null,
  buchungsdatum date not null,
  verwendungszweck text,
  status        text not null check (status in ('zugeordnet', 'klaerung', 'ruecklastschrift')),
  forderung_id  uuid references forderungen(id),
  erfasst_am    timestamptz not null default now(),
  unique (verband_id, bank_ref)
);

-- neue Rechte: FinTS-Freigabe; Scope für Vereinsmandate (Dojo Master Pro)
insert into katalog_rechte (schluessel, name, vereinsrolle_erlaubt) values ('fints', 'FinTS-Anbindung', false) on conflict do nothing;
insert into rechte_operationen (recht, operation) values ('fints', 'ANLEGEN'), ('fints', 'LESEN') on conflict do nothing;
insert into rollen_berechtigungen (rolle_id, recht, operation)
select r.id, 'fints', o.operation from rollen r, (values ('ANLEGEN'), ('LESEN')) as o (operation) where r.schluessel = 'verbandskassierer' and r.verein_id is null on conflict do nothing;
update anwendungen set scopes = scopes || '{zahlungen:mandate}' where schluessel = 'dojo-master-pro' and not ('zahlungen:mandate' = any(scopes));

-- Hilfsfunktionen für Daten der Person, die das Modul finanzen nicht selbst liest
create function person_email(p_id uuid) returns text language sql stable as $$ select email from personen where id = p_id $$;
create function person_benutzer(p_id uuid) returns uuid language sql stable as $$ select benutzer_id from personen where id = p_id $$;
insert into fristen (art, wert, einheit) values ('beleg_aufbewahrung', 120, 'monate'), ('mandat_aufbewahrung', 14, 'monate'), ('zahlungserinnerung', 30, 'tage') on conflict do nothing;

-- Zusammenführen (Story 3.11): dasselbe Konto bleibt einmal, die Mandate hängen um; die übrigen Konten wandern zur führenden Person
create function person_konten_umhaengen() returns trigger language plpgsql as $$
declare g record;
begin
  for g in select a.id as alt, b.id as neu from konten a join konten b on b.iban_hash = a.iban_hash and b.person_id = new.zusammengefuehrt_in and b.geloescht_am is null
            where a.person_id = new.id and a.geloescht_am is null loop
    update mandate set konto_id = g.neu where konto_id = g.alt and not exists (select 1 from mandate m where m.konto_id = g.neu and coalesce(m.glaeubiger_verband_id, m.glaeubiger_verein_id) = coalesce(mandate.glaeubiger_verband_id, mandate.glaeubiger_verein_id) and m.status in ('aktiv', 'bankbestaetigung_ausstehend'));
    update konten set geloescht_am = now() where id = g.alt;
  end loop;
  update konten set person_id = new.zusammengefuehrt_in where person_id = new.id and geloescht_am is null;
  return new;
end $$;
create trigger personen_konten after update of zusammengefuehrt_in on personen for each row
  when (old.zusammengefuehrt_in is null and new.zusammengefuehrt_in is not null) execute function person_konten_umhaengen();

-- Vereine (Admin, Kassierer) lesen Mandate, bei denen sie Gläubiger sind (Dojo Master Pro, Mitgliedsbeiträge)
insert into rollen_berechtigungen (rolle_id, recht, operation)
select r.id, 'mandate', 'LESEN' from rollen r where r.schluessel in ('admin', 'kassierer') and r.verein_id is null on conflict do nothing;
