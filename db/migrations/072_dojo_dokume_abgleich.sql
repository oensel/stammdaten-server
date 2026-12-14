-- Dojo Master Pro stößt den DokuMe-Abgleich aus der Browser-Erweiterung an (POST /api/dokume/import → POST /mitglieder/import-dokume
-- mit den von der Erweiterung gelesenen Daten). Dafür braucht die App den Scope `mitglieder:abgleich` (Client-Credentials, Verein freigegeben).
-- In `scopes` nur wegen check (client_scopes <@ scopes). Idempotent.
update anwendungen set scopes = array_append(scopes, 'mitglieder:abgleich')
 where schluessel = 'dojo-master-pro' and not ('mitglieder:abgleich' = any(scopes));
update anwendungen set client_scopes = array_append(client_scopes, 'mitglieder:abgleich')
 where schluessel = 'dojo-master-pro' and not ('mitglieder:abgleich' = any(client_scopes));
