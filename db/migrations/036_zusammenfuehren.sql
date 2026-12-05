-- Story 3.11 (FR-11, E37, E79, E100): Dubletten zusammenführen. Die ältere Person führt; die Dublette bleibt als Verweis stehen
-- (für den Abgleich der Apps), ohne Mitgliedschaften und ohne Heimatverein.
alter table personen add column zusammengefuehrt_in uuid references personen(id), add column zusammengefuehrt_am timestamptz,
  add constraint person_nicht_in_sich_selbst check (zusammengefuehrt_in is distinct from id);
alter table personen alter column heimatverein_id drop not null;
-- Nie leer, außer bei einem Verweis (der Fremdschlüssel person_braucht_mitgliedschaft überspringt NULL)
alter table personen add constraint person_braucht_heimatverein check (heimatverein_id is not null or zusammengefuehrt_in is not null),
  add constraint person_verweis_vollstaendig check ((zusammengefuehrt_in is null) = (zusammengefuehrt_am is null));
create index personen_zusammengefuehrt_idx on personen (zusammengefuehrt_in) where zusammengefuehrt_in is not null;

-- Wandert eine Mitgliedschaft zur führenden Person, folgen die Transfers, die auf sie zeigen
do $$
declare c record;
begin
  for c in select conname from pg_constraint where conrelid = 'transfers'::regclass and contype = 'f' and confrelid = 'mitglieder'::regclass loop
    execute format('alter table transfers drop constraint %I', c.conname);
  end loop;
end $$;
alter table transfers
  add constraint transfers_von_mitgliedschaft_fkey foreign key (von_mitgliedschaft, person_id, von_verein_id) references mitglieder (id, person_id, verein_id) on update cascade deferrable initially deferred,
  add constraint transfers_nach_mitgliedschaft_fkey foreign key (nach_mitgliedschaft, person_id, nach_verein_id) references mitglieder (id, person_id, verein_id) on update cascade deferrable initially deferred;

-- Zusammengeführte Personen werden nicht mehr über die Judopass-ID gefunden
create or replace function personen_zu_judopass(p_nummer text) returns setof uuid language sql stable as $$
  select p.id from lizenzen l join mitglieder m on m.id = l.mitglied_id join personen p on p.id = m.person_id
   where l.art = 'judopass' and l.geloescht_am is null and l.nummer = btrim(p_nummer) and m.geloescht_am is null and m.anonymisiert_am is null
     and p.zusammengefuehrt_in is null
  union
  select id from personen where judopass_hinweis = btrim(p_nummer) and zusammengefuehrt_in is null
$$;
