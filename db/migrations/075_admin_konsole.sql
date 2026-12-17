-- Super-Admin-Konsole: Vertretung im Audit (Ansicht als Benutzer) und Gebührenart für die Plattformabrechnung.
alter table protokoll add column vertreten_durch uuid;   -- Super-Admin, der im Namen von benutzer_id gehandelt hat (RFC 8693 act.sub)
create index protokoll_vertreten_idx on protokoll (vertreten_durch) where vertreten_durch is not null;

-- Nutzung der Plattform: je Verein, Monat und registrierter Anwendung eine Forderung des Dachverbands an den Verein (Betrag legt der Lauf fest)
insert into gebuehrenarten (schluessel, name, ziel_art, setzende_ebene, entscheidungsebene, standard_zahler, standard_empfaenger)
values ('plattformnutzung', 'Plattformnutzung je Anwendung und Monat', null, 1, 1, 'verein', 'djb')
on conflict (schluessel) do nothing;

-- Oberfläche der Super-Admin-Konsole (/admin): öffentlicher PKCE-Client ohne Secret, keine Lizenzauslieferung (damit auch keine Prüfer-PIN-Pflicht)
insert into anwendungen (schluessel, name, scopes, client_scopes, lizenz_arten, redirect_uris, url)
values ('stammdaten-konsole', 'Stammdaten-Konsole', '{}', '{}', '{}', '{http://localhost:4000/admin,https://sd.hajime-pro.de/admin}', 'https://sd.hajime-pro.de/admin')
on conflict (schluessel) do nothing;
