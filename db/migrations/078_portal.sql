-- Portal auf hajime-pro.de (Dashboard und Modulwahl der Vereine): öffentlicher PKCE-Client ohne Secret.
-- Scopes: Vereine lesen/ändern (Module buchen, Recht vereine:AENDERN) und Mitglieder lesen (Kennzahl Mitglieder).
insert into anwendungen (schluessel, name, scopes, client_scopes, lizenz_arten, redirect_uris, url)
values ('hajime-portal', 'Hajime Pro Portal', '{vereine:lesen,vereine:schreiben,mitglieder:lesen}', '{}', '{}',
        '{http://localhost:4000/portal,https://hajime-pro.de/portal,https://sd.hajime-pro.de/portal}', 'https://hajime-pro.de/')
on conflict (schluessel) do nothing;

-- Der Turnier- und Event-Manager (Hajime Pro) zieht von hajime-pro.de auf turnier.hajime-pro.de; hajime-pro.de wird das Portal.
update anwendungen
   set redirect_uris = array_append(redirect_uris, 'https://turnier.hajime-pro.de/auth/zurueck'),
       url = case when url like 'https://hajime-pro.de%' then 'https://turnier.hajime-pro.de' else url end
 where schluessel = 'hajime-pro' and not ('https://turnier.hajime-pro.de/auth/zurueck' = any(redirect_uris));
