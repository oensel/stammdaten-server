-- Kyu-Manager-Pro nutzt die E-Mail-Adresse der Mitglieder für den Lernzugang (Einladung von Schülern/Eltern, Entscheidung 2026-12-07).
-- Eigener, enger Scope `mitglieder:email`: gilt nur für den Server-zu-Server-Abgleich (GET /v1/abgleich liefert dann `email` je Mitglied).
-- Bewusst NICHT `mitglieder:kontakt`: der gäbe Kyu-Benutzern über GET /mitglieder auch Anschrift und Telefon. `mitglieder:email` steht nicht in
-- ALLE_SCOPES/benutzerScopes, Benutzer bekommen ihn nie. In `scopes` nur wegen check (client_scopes <@ scopes).
update anwendungen set scopes = array_append(scopes, 'mitglieder:email')
 where schluessel = 'kyu-manager-pro' and not ('mitglieder:email' = any(scopes));
update anwendungen set client_scopes = array_append(client_scopes, 'mitglieder:email')
 where schluessel = 'kyu-manager-pro' and not ('mitglieder:email' = any(client_scopes));
