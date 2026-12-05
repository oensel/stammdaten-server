-- Story 3.12 (FR-12, FR-78): Leere Personen werden per Soft Delete entfernt; Personen mit Daten nur durch Zusammenführen.
alter table personen add column geloescht_am timestamptz;
alter table personen add constraint person_geloescht_ohne_verweis check (geloescht_am is null or zusammengefuehrt_in is null);

-- Gelöschte Personen werden nicht mehr über die Judopass-ID gefunden
create or replace function personen_zu_judopass(p_nummer text) returns setof uuid language sql stable as $$
  select p.id from lizenzen l join mitglieder m on m.id = l.mitglied_id join personen p on p.id = m.person_id
   where l.art = 'judopass' and l.geloescht_am is null and l.nummer = btrim(p_nummer) and m.geloescht_am is null and m.anonymisiert_am is null
     and p.zusammengefuehrt_in is null and p.geloescht_am is null
  union
  select id from personen where judopass_hinweis = btrim(p_nummer) and zusammengefuehrt_in is null and geloescht_am is null
$$;

-- Eigene Daten einer Person: alles, was beim Löschen verloren ginge. Leere Liste = leere Person.
create function person_daten(p_id uuid) returns text[] language sql stable as $$
  select array_remove(array[
    case when exists (select 1 from graduierungen g join mitglieder m on m.id = g.mitglied_id
                       where m.person_id = p_id and g.geloescht_am is null and not (g.art = 'kyu' and g.stufe = 9)) then 'graduierung' end,
    case when exists (select 1 from lizenzen l join mitglieder m on m.id = l.mitglied_id where m.person_id = p_id and l.geloescht_am is null) then 'lizenz' end,
    case when exists (select 1 from dokumente where person_id = p_id and geloescht_am is null) then 'dokument' end,
    case when exists (select 1 from fuehrungszeugnis_einsichten f join mitglieder m on m.id = f.mitglied_id where m.person_id = p_id) then 'fuehrungszeugnis' end,
    case when exists (select 1 from erziehungsberechtigte e join mitglieder m on m.id = e.mitglied_id where m.person_id = p_id) then 'erziehungsberechtigte' end,
    case when (select count(*) from mitglieder where person_id = p_id) > 1
           or exists (select 1 from mitglieder where person_id = p_id and (status <> 'aktiv' or austritt is not null)) then 'mitgliedschaftshistorie' end,
    case when exists (select 1 from personen where id = p_id and benutzer_id is not null) then 'konto' end,
    case when exists (select 1 from personen_zugriffe where person_id = p_id) then 'zugriff' end,
    case when exists (select 1 from mitgliedschaftsantraege where person_id = p_id) then 'antrag' end,
    case when exists (select 1 from transfers where person_id = p_id) then 'transfer' end,
    case when exists (select 1 from personen where zusammengefuehrt_in = p_id) then 'zusammenfuehrung' end
  ], null)
$$;
