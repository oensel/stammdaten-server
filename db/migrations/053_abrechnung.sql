-- Stories 10.5, 10.6: Abrechnung mit SEPA-Datei, Fälligkeit je Forderung, Statusverlauf der Läufe
alter table abrechnungen add column sepa_datei text;
alter table rechnungslaeufe add column fehlerliste jsonb not null default '[]', add column einzug_am date;
alter table forderungen add column faellig_am date;
