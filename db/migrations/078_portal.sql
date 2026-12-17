-- Portal auf hajime-pro.de (Dashboard und Modulwahl der Vereine): öffentlicher PKCE-Client ohne Secret.
-- Scopes: Vereine lesen/ändern (Module buchen, Recht vereine:AENDERN); lesend für die Kacheln: Mitglieder und Aufnahmeanträge,
-- Trainingsgruppen, Prüfungen, offene Forderungen und ablaufende Lizenzen des Vereins.
-- Läuft unter hajime-pro.de neben der Landing-Page von Hajime Pro (Proxy-Pfade in docs/zentrale-anmeldung.md, Abschnitt 7).
insert into anwendungen (schluessel, name, scopes, client_scopes, lizenz_arten, redirect_uris, url)
values ('hajime-portal', 'Hajime Pro Portal', '{vereine:lesen,vereine:schreiben,mitglieder:lesen,gruppen:lesen,graduierungen:lesen,forderungen:verein,lizenzen:lesen}', '{}', '{}',
        '{http://localhost:4000/portal,https://hajime-pro.de/portal,https://sd.hajime-pro.de/portal}', 'https://hajime-pro.de/')
on conflict (schluessel) do nothing;

