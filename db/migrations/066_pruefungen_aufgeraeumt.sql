-- Prüfungen nur noch hier: „mit Gürtel“ wird eine Spalte des Prüflings (statt eigener Tabelle kyu_guertel_meldungen),
-- damit Meldungen mit ihrer Prüfung verschwinden. Meldet der Kyu-Manager, bevor die Prüfung aus DokuMe gelesen wurde,
-- entsteht ein Platzhalter (gelesen_am = null), den der nächste Import vervollständigt.
alter table dokume_prueflinge
  add column mit_guertel             boolean,
  add column guertel_gemeldet_von_app text,
  add column guertel_gemeldet_am     timestamptz;

alter table dokume_pruefungen alter column gelesen_am drop not null;

-- bisherige Meldungen übernehmen (fehlende Prüfungen/Prüflinge als Platzhalter)
insert into dokume_pruefungen (verein_id, dokume_pruefung_nr, gelesen_am)
  select distinct verein_id, dokume_pruefung_nr, null::timestamptz from kyu_guertel_meldungen
  on conflict do nothing;
insert into dokume_prueflinge (verein_id, dokume_pruefung_nr, djb_id, mit_guertel, guertel_gemeldet_von_app, guertel_gemeldet_am)
  select verein_id, dokume_pruefung_nr, djb_id, mit_guertel, gemeldet_von_app, gemeldet_am from kyu_guertel_meldungen
  on conflict (verein_id, dokume_pruefung_nr, djb_id) do update set mit_guertel = excluded.mit_guertel,
    guertel_gemeldet_von_app = excluded.guertel_gemeldet_von_app, guertel_gemeldet_am = excluded.guertel_gemeldet_am;
drop table kyu_guertel_meldungen;

-- Termine mit Zeitzone (bisher Ortszeit ohne Zone)
alter table dokume_pruefungen
  alter column pruefung_am            type timestamptz using pruefung_am at time zone 'Europe/Berlin',
  alter column in_dokume_geaendert_am type timestamptz using in_dokume_geaendert_am at time zone 'Europe/Berlin';

-- gültige Werte
alter table dokume_pruefungen add constraint dokume_pruefungen_nr_ziffern check (dokume_pruefung_nr ~ '^[0-9]+$');
alter table dokume_prueflinge
  add constraint dokume_prueflinge_djb_ziffern check (djb_id ~ '^[0-9]+$'),
  add constraint dokume_prueflinge_ziel_kyu check (ziel_kyu between 1 and 8);

-- fehlende Fremdschlüssel (verwaiste Zeilen vorher bereinigen)
delete from einmal_tokens t where mitglied_id is not null and not exists (select 1 from mitglieder m where m.id = t.mitglied_id);
alter table einmal_tokens add constraint einmal_tokens_mitglied_fk foreign key (mitglied_id) references mitglieder(id) on delete cascade;

delete from lehrgang_organisatoren o where not exists (select 1 from benutzer b where b.id = o.benutzer_id);
alter table lehrgang_organisatoren add constraint lehrgang_organisatoren_benutzer_fk foreign key (benutzer_id) references benutzer(id) on delete cascade;

update forderung_verlauf v set benutzer_id = null where benutzer_id is not null and not exists (select 1 from benutzer b where b.id = v.benutzer_id);
alter table forderung_verlauf add constraint forderung_verlauf_benutzer_fk foreign key (benutzer_id) references benutzer(id) on delete set null;
