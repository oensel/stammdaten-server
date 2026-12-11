-- Hajime-Pro meldet Kämpfer aus den Stammdaten (GET /v2/vereine/:id/wettkaempfer): dafür braucht es den aktuellen Grad
-- (Gürtelfarbe in der Meldeliste) und neben Judopass und Wettkampflizenz auch die Start­rechte einzeln/Mannschaft.
update anwendungen
   set scopes = (select array_agg(distinct s) from unnest(scopes || '{graduierungen:lesen}'::text[]) s),
       lizenz_arten = (select array_agg(distinct a) from unnest(coalesce(lizenz_arten, '{}') || '{judopass,wettkampflizenz,wettkampflizenz_einzel,wettkampflizenz_mannschaft}'::text[]) a)
 where schluessel = 'hajime-pro';
