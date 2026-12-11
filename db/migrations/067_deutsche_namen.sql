-- Deutsche Tabellennamen: audit_log → protokoll, transfers → vereinswechsel.
-- change_seq/change_xid bleiben: sie sind Teil der Schnittstelle (Version/ETag und Abgleich-Cursor der Apps).
alter table audit_log rename to protokoll;
alter index audit_log_verein_idx rename to protokoll_verein_idx;
alter index if exists audit_log_datensatz_idx rename to protokoll_datensatz_idx;
alter table transfers rename to vereinswechsel;
alter index transfers_von_idx rename to vereinswechsel_von_idx;
alter index transfers_nach_idx rename to vereinswechsel_nach_idx;
alter index transfers_faellig_idx rename to vereinswechsel_faellig_idx;
alter index transfer_je_person_offen rename to vereinswechsel_je_person_offen;
alter trigger transfers_touch on vereinswechsel rename to vereinswechsel_touch;

-- Aufbewahrungsfrist unter neuem Namen
update aufbewahrungsfristen set schluessel = 'protokoll' where schluessel = 'audit_log';

-- Datenbankfunktionen, die die alten Namen im Text tragen, neu anlegen
do $$
declare f record; quelle text;
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and (p.prosrc ~ '\maudit_log\M' or p.prosrc ~ '\mtransfers\M') loop
    quelle := pg_get_functiondef(f.oid);
    quelle := regexp_replace(quelle, '\maudit_log\M', 'protokoll', 'g');
    quelle := regexp_replace(quelle, '\mtransfers\M', 'vereinswechsel', 'g');
    execute quelle;
  end loop;
end $$;
