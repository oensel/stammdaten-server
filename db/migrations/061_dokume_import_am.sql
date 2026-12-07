-- Zeitpunkt des letzten erfolgreichen DokuMe-Imports je Verein (POST /mitglieder/import-dokume). Die Registrierung über DokuMe
-- holt die Vereinsdaten gleich mit, wenn es noch keinen Import gab oder er älter als 7 Tage ist.
alter table vereine add column dokume_import_am timestamptz;
