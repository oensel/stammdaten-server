-- Lücken aus Epic 6: Kerndaten der Prüflinge, eigener Grad der Prüfer, Hinweis bei eigenen Kindern
create function person_kerndaten(p_id uuid) returns jsonb language sql stable as $$
  select jsonb_build_object('id', id, 'vorname', vorname, 'nachname', nachname, 'geburtsdatum', geburtsdatum) from personen where id = p_id
$$;
-- Gürtelrang der Person: 9. Kyu = 1 … 1. Kyu = 9, 1. Dan = 10 … 10. Dan = 19; null ohne Grad
create function person_rang(p_id uuid) returns integer language sql stable as $$
  select max(case when art = 'kyu' then 10 - stufe else 9 + stufe end)::int from graduierungen where person_id = p_id and geloescht_am is null and zurueckgenommen_am is null
$$;
create function benutzer_hat_zugriff(p_benutzer uuid, p_person uuid) returns boolean language sql stable as $$
  select exists (select 1 from personen_zugriffe where benutzer_id = p_benutzer and person_id = p_person and widerrufen_am is null)
$$;
-- Dan-Prüfer nehmen nur bis einschließlich ihres eigenen Dan-Grades ab
insert into datenfilter (schluessel, name, nur_aktive, wert_art, wert_bis_eigener_grad) values ('pruefung_dan_bis_eigener_grad', 'Dan-Prüfungen bis zum eigenen Grad', false, 'dan', true);
update lizenzart_berechtigungen b set datenfilter_id = (select id from datenfilter where schluessel = 'pruefung_dan_bis_eigener_grad')
 where b.lizenzart_id = (select id from lizenzarten where schluessel = 'dan_pruefer') and b.recht = 'pruefung_abnahme' and b.operation = 'AENDERN';
