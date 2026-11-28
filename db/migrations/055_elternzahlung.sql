-- Story 10.2 (Rest): Ein Elternteil zahlt die Forderungen seines Kindes mit eigenem Konto; endet sein Zugriff (Kind wird 18), gehen sie auf Überweisung.
alter table forderungen add column zahlungspflichtiger_person_id uuid references personen(id);
create or replace function benutzer_hat_zugriff(p_benutzer uuid, p_person uuid) returns boolean language sql stable as $$
  select exists (select 1 from personen_zugriffe where benutzer_id = p_benutzer and person_id = p_person and widerrufen_am is null and ruht_seit is null)
$$;
