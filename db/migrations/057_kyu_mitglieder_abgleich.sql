-- Kyu-Manager-Pro übernimmt beim DokuMe-Abgleich gewählte DokuMe-Werte (Name, Geburtsdatum, Judopass-Nr., DJB-ID) per
-- PATCH /v1/mitglieder/:id (src/routes/mitglied-app.js). Eigener, enger Scope `mitglieder:abgleich`: nur dieser Endpunkt
-- (nur Client-Credentials) prüft ihn; Benutzer bekommen ihn nie (steht nicht in benutzerScopes/ALLE_SCOPES).
-- In `scopes` nur wegen check (client_scopes <@ scopes).
update anwendungen set scopes = array_append(scopes, 'mitglieder:abgleich')
 where schluessel = 'kyu-manager-pro' and not ('mitglieder:abgleich' = any(scopes));
update anwendungen set client_scopes = array_append(client_scopes, 'mitglieder:abgleich')
 where schluessel = 'kyu-manager-pro' and not ('mitglieder:abgleich' = any(client_scopes));
