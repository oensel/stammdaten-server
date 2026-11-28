-- Stories 7.2, 7.3: Hilfsfunktion für den Abgleich der Lizenzen, die an der Person hängen
create function person_in_vereinen(p_person uuid, p_vereine uuid[]) returns boolean language sql stable as $$
  select exists (select 1 from mitglieder where person_id = p_person and verein_id = any(p_vereine) and anonymisiert_am is null)
$$;
