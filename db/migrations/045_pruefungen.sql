-- Stories 6.5 bis 6.7 (FR-36, FR-38, FR-39, FR-46): Prüfungen, Teilnehmer, Modulergebnisse; der Abschluss erzeugt Graduierung und Forderungen in einem Vorgang.
create table pruefungen (
  id                  uuid primary key default gen_random_uuid(),
  verein_id           uuid references vereine(id),
  verband_id          uuid references verbaende(id),
  art                 text not null check (art in ('kyu', 'dan')),
  pruefungsordnung_id uuid references pruefungsordnungen(id),
  titel               text,
  datum               date,
  ort                 text,
  ist_1_kyu_pruefung  boolean not null default false,
  status              text not null default 'geplant' check (status in ('geplant', 'durchgefuehrt', 'abgeschlossen', 'abgesagt', 'korrigiert')),
  angelegt_von        uuid,
  abgeschlossen_von   uuid,
  abgeschlossen_am    timestamptz,
  erstellt_am         timestamptz not null default now(),
  geaendert_am        timestamptz not null default now(),
  geaendert_von       uuid,
  change_seq          bigint not null default nextval('change_seq'),
  change_xid          xid8 not null default pg_current_xact_id(),
  check (num_nonnulls(verein_id, verband_id) = 1),
  check (not ist_1_kyu_pruefung or art = 'kyu'),
  check (status in ('geplant', 'abgesagt') or (datum is not null and pruefungsordnung_id is not null))
);
create trigger pruefungen_touch before insert or update on pruefungen for each row execute function stammdaten_touch();
create index pruefungen_verein_idx on pruefungen (verein_id, status);
create index pruefungen_verband_idx on pruefungen (verband_id, status);

create table pruefung_teilnehmer (
  id               uuid primary key default gen_random_uuid(),
  pruefung_id      uuid not null references pruefungen(id),
  person_id        uuid not null references personen(id),
  verein_id        uuid not null references vereine(id),                  -- Verein der Mitgliedschaft, über die die Person teilnimmt
  angestrebt_art   text not null check (angestrebt_art in ('kyu', 'dan')),
  angestrebt_stufe smallint not null check (angestrebt_stufe between 1 and 10),
  abgenommen_von   uuid,
  graduierung_id   uuid references graduierungen(id),
  unique (pruefung_id, person_id),
  constraint pruefung_teilnehmer_mitglied_fkey foreign key (person_id, verein_id) references mitglieder (person_id, verein_id)
);
create table pruefung_teilnehmer_module (
  id             uuid primary key default gen_random_uuid(),
  teilnehmer_id  uuid not null references pruefung_teilnehmer(id),
  modul_id       uuid not null references module(id),
  ergebnis       text check (ergebnis in ('bestanden', 'nicht_bestanden', 'nicht_erschienen')),
  abgenommen_von uuid,
  unique (teilnehmer_id, modul_id)
);
create table modul_ergebnisse (
  id             uuid primary key default gen_random_uuid(),
  person_id      uuid not null references personen(id),
  modul_id       uuid not null references module(id),
  bestanden_am   date not null,
  pruefung_id    uuid references pruefungen(id),
  abgenommen_von uuid,
  quelle         text not null default 'pruefung' check (quelle in ('pruefung', 'import', 'nacherfassung')),
  geloescht_am   timestamptz,
  erstellt_am    timestamptz not null default now()
);
create unique index modul_einmal on modul_ergebnisse (person_id, modul_id) where geloescht_am is null;
alter table graduierungen add constraint graduierungen_pruefung_fkey foreign key (pruefung_id) references pruefungen(id);

-- Daten der Personen, die das Modul graduierung nicht selbst liest (Geburtsdatum für das Mindestalter, Heimatverein als Bezugsverein der Gebühren)
create function person_geburtsdatum(p_id uuid) returns date language sql stable as $$ select geburtsdatum from personen where id = p_id $$;
create function person_heimatverein(p_id uuid) returns uuid language sql stable as $$ select heimatverein_id from personen where id = p_id $$;
create function person_mitglied(p_person uuid, p_verein uuid) returns uuid language sql stable as $$ select id from mitglieder where person_id = p_person and verein_id = p_verein and geloescht_am is null and anonymisiert_am is null $$;
