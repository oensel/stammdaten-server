-- Kyu-Prüfungen des Vereins aus DokuMe (Menü „Prüfungen“, licensemanager/reviews/host/exams) mit ihren Prüflingen,
-- gelesen beim DokuMe-Import wie das Guthaben. Dazu je Prüfling „mit Gürtel“, gemeldet vom Kyu-Manager (er legt die Prüfung
-- in DokuMe an und kennt deren Nummer). Prüflinge werden über die DJB-ID (= DokuMe-Mitgliedsnummer, mitglieder.djb_id) zugeordnet.
create table dokume_pruefungen (
  verein_id              uuid not null references vereine(id) on delete cascade,
  dokume_pruefung_nr     text not null,          -- Nummer der Prüfung in DokuMe
  pruefung_am            timestamp,              -- Termin (Ortszeit)
  ort                    text,
  abgeschlossen          boolean not null default false,  -- DokuMe STATUS 4
  bezahlt                boolean not null default false,  -- DokuMe PAYMENT_STATUS 4
  pruefer_dokume_nr      text,                   -- DokuMe-Nummer des Prüfers (EXAMINER_ID)
  in_dokume_geaendert_am timestamp,              -- LAST_UPDATE: Prüflinge nur neu lesen, wenn sich das ändert
  roh                    jsonb,                  -- Antwort von DokuMe ohne Prüflinge (mit den Status-Codes)
  gelesen_am             timestamptz not null default now(),
  primary key (verein_id, dokume_pruefung_nr)
);
create table dokume_prueflinge (
  verein_id          uuid not null,
  dokume_pruefung_nr text not null,
  djb_id             text not null,              -- MEMBER_ID in DokuMe
  name               text,
  ziel_kyu           smallint,                   -- aus der DokuMe-Lizenzart (56 = 8. Kyu … 68 = 1. Kyu)
  bestanden          boolean,
  primary key (verein_id, dokume_pruefung_nr, djb_id),
  foreign key (verein_id, dokume_pruefung_nr) references dokume_pruefungen (verein_id, dokume_pruefung_nr) on delete cascade
);
-- Eigene Tabelle: der Kyu-Manager kann melden, bevor die Prüfung hier aus DokuMe gelesen wurde
create table kyu_guertel_meldungen (
  verein_id          uuid not null references vereine(id) on delete cascade,
  dokume_pruefung_nr text not null,
  djb_id             text not null,
  mit_guertel        boolean not null,
  gemeldet_von_app   text,                       -- Schlüssel der meldenden Anwendung
  gemeldet_am        timestamptz not null default now(),
  primary key (verein_id, dokume_pruefung_nr, djb_id)
);
