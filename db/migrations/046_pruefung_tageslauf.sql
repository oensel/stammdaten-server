-- Stories 6.8, 6.9: Tageslauf (Wartezeit, Mindestalter), Meldung bei fehlendem Geburtsdatum, Korrektur von Prüfungen
alter table pruefung_teilnehmer add column meldung_am timestamptz;
