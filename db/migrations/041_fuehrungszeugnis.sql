-- Story 4.4 (FR-29): Führungszeugnis-Einsicht als Lizenz je einsehendem Verein, ohne Dokument (§ 72a SGB VIII).
insert into katalog_rechte (schluessel, name, vereinsrolle_erlaubt) values ('fuehrungszeugnis', 'Führungszeugnis-Einsicht', false);
insert into rechte_operationen (recht, operation) values ('fuehrungszeugnis', 'LESEN'), ('fuehrungszeugnis', 'ANLEGEN'), ('fuehrungszeugnis', 'AENDERN');
insert into rollen_berechtigungen (rolle_id, recht, operation)
select r.id, 'fuehrungszeugnis', o.operation from rollen r, (values ('LESEN'), ('ANLEGEN'), ('AENDERN')) as o (operation)
 where r.schluessel = 'admin' and r.verein_id is null;

alter table lizenzen
  add column einschlaegig_verurteilt  boolean,
  add column eingesehen_von_verein_id uuid references vereine(id),
  add column eingesehen_am            date,
  add column taetigkeit_beendet_am    date,
  add column loeschen_ab              date,
  add column erinnert_am              date;
-- Je Person und einsehendem Verein höchstens eine Einsicht; eine neue Einsicht desselben Vereins ersetzt die Angaben
create unique index lizenzen_fuehrungszeugnis_uq on lizenzen (person_id, lizenzart_id, eingesehen_von_verein_id) where eingesehen_von_verein_id is not null;

-- Bestand: die bisherige Tabelle geht in den Lizenzen auf (Gültigkeit: fünf Jahre ab Einsicht)
insert into lizenzen (lizenzart_id, person_id, ausgestellt_am, gueltig_von, gueltig_bis, einschlaegig_verurteilt, eingesehen_von_verein_id, eingesehen_am, taetigkeit_beendet_am, loeschen_ab, geaendert_von)
select a.id, m.person_id, f.zeugnis_datum, f.eingesehen_am, (f.eingesehen_am + interval '5 years')::date, f.einschlaegig_verurteilt, f.verein_id, f.eingesehen_am,
       f.taetigkeit_beendet_am, f.loeschen_ab, f.eingesehen_von
  from fuehrungszeugnis_einsichten f join mitglieder m on m.id = f.mitglied_id, lizenzarten a
 where a.schluessel = 'fuehrungszeugnis'
on conflict do nothing;
comment on table fuehrungszeugnis_einsichten is 'Bestand vor Story 4.4; geführt wird die Einsicht in lizenzen (Art fuehrungszeugnis)';
