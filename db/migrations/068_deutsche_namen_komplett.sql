-- Deutsche Namen, Rest (Begriffsverzeichnis): Änderungsstand, Tabellen, Spalten, Indizes, Constraints, Funktionen und
-- gespeicherte Schlüsselwerte (Recht „transfer“, Nachrichtenarten, Einmal-Token-Zwecke). Alte Namen gelten nicht weiter.

-- 1. Änderungsstand: change_seq/change_xid → aenderungs_nr/aenderungs_xid (Spalten in allen Tabellen, Sequenz)
alter sequence change_seq rename to aenderungs_nr;
do $$
declare t text;
begin
  for t in select c.table_name from information_schema.columns c
             join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name and b.table_type = 'BASE TABLE'
            where c.table_schema = 'public' and c.column_name = 'change_seq' loop
    execute format('alter table public.%I rename column change_seq to aenderungs_nr', t);
  end loop;
  for t in select c.table_name from information_schema.columns c
             join information_schema.tables b on b.table_schema = c.table_schema and b.table_name = c.table_name and b.table_type = 'BASE TABLE'
            where c.table_schema = 'public' and c.column_name = 'change_xid' loop
    execute format('alter table public.%I rename column change_xid to aenderungs_xid', t);
  end loop;
end $$;

-- 2. Tabellen
alter table refresh_tokens rename to erneuerungs_tokens;
alter table totp_backup_codes rename to totp_ersatz_codes;

-- 3. Spalten
alter table anwendungen rename column client_secret_hash to client_geheimnis_hash;
alter table anwendungen rename column icon to symbol;
alter table webhook_abos rename column secret_verschluesselt to geheimnis_verschluesselt;
alter table benutzer rename column totp_secret_verschluesselt to totp_geheimnis_verschluesselt;
alter table signaturschluessel rename column public_key_jwk to oeffentlicher_schluessel_jwk;
alter table signaturschluessel rename column private_key_verschluesselt to privater_schluessel_verschluesselt;
alter table judopass_schluessel rename column privat_enc to privat_verschluesselt;
alter table judopass_schluessel rename column symmetrisch_enc to symmetrisch_verschluesselt;
alter table konten rename column iban_enc to iban_verschluesselt;
alter table bank_umsaetze rename column bank_ref to bank_referenz;
alter table import_konflikte rename column quelle_ref to quelle_referenz;
alter table geraete rename column letzter_sync_am to letzter_abgleich_am;
alter table migration_laeufe rename column snapshot_bestaetigt to abzug_bestaetigt;
alter table vereine rename column website to webseite;

-- 4. Indizes und Constraints mit alten Namensteilen
do $$
declare r record; neu text;
begin
  for r in select c.conrelid::regclass as tab, c.conname as alt from pg_constraint c
            where c.connamespace = 'public'::regnamespace
              and c.conname ~ '^(audit_log|transfers?|refresh_tokens|totp_backup_codes)_|bank_ref|_sync_' loop
    neu := regexp_replace(r.alt, '^audit_log_', 'protokoll_');
    neu := regexp_replace(neu, '^transfers?_', 'vereinswechsel_');
    neu := regexp_replace(neu, '^refresh_tokens_', 'erneuerungs_tokens_');
    neu := regexp_replace(neu, '^totp_backup_codes_', 'totp_ersatz_codes_');
    neu := replace(neu, 'bank_ref', 'bank_referenz');
    neu := replace(neu, '_sync_', '_abgleich_');
    execute format('alter table %s rename constraint %I to %I', r.tab, r.alt, neu);  -- benennt den zugehörigen Index mit um
  end loop;
  for r in select indexname as alt from pg_indexes
            where schemaname = 'public'
              and (indexname ~ '^(audit_log|transfers?|refresh_tokens|totp_backup_codes)_' or indexname ~ '_sync_idx$') loop
    neu := regexp_replace(r.alt, '^audit_log_', 'protokoll_');
    neu := regexp_replace(neu, '^transfers?_', 'vereinswechsel_');
    neu := regexp_replace(neu, '^refresh_tokens_', 'erneuerungs_tokens_');
    neu := regexp_replace(neu, '^totp_backup_codes_', 'totp_ersatz_codes_');
    neu := regexp_replace(neu, '_sync_idx$', '_abgleich_idx');
    execute format('alter index public.%I rename to %I', r.alt, neu);
  end loop;
  -- NOT-NULL-Constraints tragen den Spaltennamen: an die neuen Spalten- und Tabellennamen angleichen
  for r in select c.conrelid::regclass as tab, c.conname as alt, cl.relname || '_' || a.attname || '_not_null' as soll
             from pg_constraint c join pg_class cl on cl.oid = c.conrelid
             join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
            where c.connamespace = 'public'::regnamespace and c.contype = 'n' and c.conname ~ '_not_null$'
              and c.conname <> cl.relname || '_' || a.attname || '_not_null' loop
    execute format('alter table %s rename constraint %I to %I', r.tab, r.alt, r.soll);
  end loop;
end $$;

-- 5. Recht „transfer“ → „vereinswechsel“ (Schlüssel in Katalog, Operationen und allen Verweisen)
do $$
declare r record; defs text[] := '{}'; upd text[] := '{}'; spalte text;
begin
  for r in select c.conrelid::regclass as tab, c.conname, pg_get_constraintdef(c.oid) as def,
                  (select a.attname from pg_attribute a where a.attrelid = c.conrelid and a.attnum = c.conkey[1]) as sp
             from pg_constraint c
            where c.contype = 'f' and c.confrelid in ('katalog_rechte'::regclass, 'rechte_operationen'::regclass) loop
    defs := defs || format('alter table %s add constraint %I %s', r.tab, r.conname, r.def);
    upd := upd || format('update %s set %I = ''vereinswechsel'' where %I = ''transfer''', r.tab, r.sp, r.sp);
    execute format('alter table %s drop constraint %I', r.tab, r.conname);
  end loop;
  foreach spalte in array upd loop execute spalte; end loop;
  update katalog_rechte set schluessel = 'vereinswechsel', name = 'Vereinswechsel' where schluessel = 'transfer';
  foreach spalte in array defs loop execute spalte; end loop;
end $$;

-- 6. Gespeicherte Arten und Zwecke
update nachrichten set art = replace(art, 'transfer_', 'vereinswechsel_') where art like 'transfer\_%';
alter table einmal_tokens drop constraint einmal_tokens_zweck_check;
update einmal_tokens set zweck = 'passwort_zuruecksetzen' where zweck = 'passwort_reset';
update einmal_tokens set zweck = 'dokume_zuruecksetzen_abbrechen' where zweck = 'dokume_reset_abbrechen';
alter table einmal_tokens add constraint einmal_tokens_zweck_check
  check (zweck in ('email_bestaetigung', 'passwort_zuruecksetzen', 'einladung', 'dokume_zuruecksetzen_abbrechen', 'lernzugang'));

-- 7. Funktionen und Trigger
alter function dokume_reset_verwerfen() rename to dokume_zuruecksetzen_verwerfen;
alter trigger benutzer_dokume_reset_verwerfen on benutzer rename to benutzer_dokume_zuruecksetzen_verwerfen;

create or replace function stammdaten_touch() returns trigger language plpgsql as $$
begin
  new.aenderungs_nr := nextval('aenderungs_nr');
  new.aenderungs_xid := pg_current_xact_id();
  if tg_op = 'UPDATE' then new.geaendert_am := now(); end if;
  return new;
end $$;

-- Funktionen, die alte Namen im Text tragen, neu anlegen
do $$
declare f record; quelle text;
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname <> 'stammdaten_touch'
              and p.prosrc ~ '(\mchange_seq\M|\mchange_xid\M|\mrefresh_tokens\M|''transfer'')' loop
    quelle := pg_get_functiondef(f.oid);
    quelle := regexp_replace(quelle, '\mchange_seq\M', 'aenderungs_nr', 'g');
    quelle := regexp_replace(quelle, '\mchange_xid\M', 'aenderungs_xid', 'g');
    quelle := regexp_replace(quelle, '\mrefresh_tokens\M', 'erneuerungs_tokens', 'g');
    quelle := replace(quelle, '''transfer''', '''vereinswechsel''');
    execute quelle;
  end loop;
end $$;
