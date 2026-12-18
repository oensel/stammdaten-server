-- Dan-Manager-Pro aus dem Anwendungsregister entfernen (angelegt in 007, nie in Betrieb gegangen).
-- Abhängige Einträge zuerst; in Produktion gab es keine. Der Wert 'dan-manager-pro' bleibt in
-- graduierungen.quelle erlaubt, damit ältere Datensätze gültig bleiben.
delete from anmelde_codes      where anwendung_id in (select id from anwendungen where schluessel = 'dan-manager-pro');
delete from erneuerungs_tokens where anwendung_id in (select id from anwendungen where schluessel = 'dan-manager-pro');
delete from geraete            where anwendung_id in (select id from anwendungen where schluessel = 'dan-manager-pro');
delete from webhook_abos       where anwendung_id in (select id from anwendungen where schluessel = 'dan-manager-pro');
delete from anwendung_vereine  where anwendung_id in (select id from anwendungen where schluessel = 'dan-manager-pro');
delete from anwendungspreise   where anwendung = 'dan-manager-pro';
delete from anwendungen        where schluessel = 'dan-manager-pro';
