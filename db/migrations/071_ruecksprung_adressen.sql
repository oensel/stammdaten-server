-- Zentrale Anmeldung (docs/zentrale-anmeldung.md): Rücksprung-Adressen der Apps. Feste Route je App: <App-Adresse>/auth/zurueck.
-- Produktion, lokale Entwicklung (Ports wie Migration 007 und seed.js) und die Android-App von Hajime (Capacitor: https://localhost).
-- Ergänzt nur (vorhandene Einträge bleiben); weitere Adressen pflegt der Super-Admin per PATCH /v2/anwendungen/<schluessel>.
update anwendungen a set redirect_uris = array(select distinct x from unnest(a.redirect_uris || n.uris) x order by x)
  from (values
    ('hajime-pro',      array['https://hajime-pro.de/auth/zurueck', 'http://localhost:3000/auth/zurueck', 'https://localhost/auth/zurueck']),
    ('dojo-master-pro', array['https://dojo.hajime-pro.de/auth/zurueck', 'http://localhost:3001/auth/zurueck']),
    ('kyu-manager-pro', array['https://kyu.hajime-pro.de/auth/zurueck', 'http://localhost:5173/auth/zurueck'])
  ) as n(schluessel, uris)
 where a.schluessel = n.schluessel;
