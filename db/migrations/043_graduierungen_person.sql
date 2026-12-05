-- Stories 6.1, 6.2 (FR-34, FR-82, E76): Graduierungen gehören der Person, führen ihre Quellen und vermeiden Doppelungen.
-- Additiv: mitglied_id/verein_id bleiben für /v1; person_id wird abgeleitet und folgt der Mitgliedschaft.
alter table graduierungen
  add column person_id             uuid references personen(id),
  add column pruefung_id           uuid,
  add column automatisch           boolean not null default false,          -- 9. Kyu bei der Anlage, ohne Prüfung und Forderung
  add column zurueckgenommen_am    timestamptz,
  add column zurueckgenommen_grund text;
alter table graduierungen drop constraint graduierungen_quelle_check;
alter table graduierungen add constraint graduierungen_quelle_check
  check (quelle in ('manuell', 'import', 'dojo-master-pro', 'kyu-manager-pro', 'dan-manager-pro', 'pruefung', 'admin', 'migration', 'hajime-pro', 'automatisch'));
update graduierungen g set person_id = m.person_id from mitglieder m where m.id = g.mitglied_id;
alter table graduierungen alter column person_id set not null;

-- Bestand: gleicher Schlüssel bei einer Person nur einmal; die älteste Zeile bleibt, die übrigen gelten als gelöscht
update graduierungen g set geloescht_am = now()
  from (select id, row_number() over (partition by person_id, art, stufe order by datum nulls last, erstellt_am, id) as rn
          from graduierungen where geloescht_am is null) d
 where g.id = d.id and d.rn > 1;
create unique index graduierung_schluessel_uq on graduierungen (person_id, art, stufe) where geloescht_am is null and zurueckgenommen_am is null;
create index graduierungen_person_idx on graduierungen (person_id);

-- Urkunden-Nr. vergibt der Server fortlaufend je Gradart ("KYU-13230")
create sequence urkunde_kyu_seq;
create sequence urkunde_dan_seq;
select setval('urkunde_kyu_seq', coalesce((select max(substring(urkunden_nr from '\d+$')::bigint) from graduierungen where urkunden_nr ~ '^KYU-\d+$'), 0) + 1, false);
select setval('urkunde_dan_seq', coalesce((select max(substring(urkunden_nr from '\d+$')::bigint) from graduierungen where urkunden_nr ~ '^DAN-\d+$'), 0) + 1, false);

-- Alle Quellen einer Graduierung (eine Graduierung existiert genau einmal, gleich aus welcher Quelle)
create table graduierung_quellen (
  graduierung_id uuid not null references graduierungen(id),
  quelle         text not null,
  datum          date,
  erfasst_am     timestamptz not null default now(),
  primary key (graduierung_id, quelle)
);
insert into graduierung_quellen (graduierung_id, quelle, datum, erfasst_am) select id, quelle, datum, erstellt_am from graduierungen on conflict do nothing;

-- Abweichendes Datum bei gleichem Schlüssel: nichts wird still überschrieben, der Landesverband entscheidet
create table graduierung_konflikte (
  id             uuid primary key default gen_random_uuid(),
  graduierung_id uuid not null references graduierungen(id),
  person_id      uuid not null references personen(id),
  verein_id      uuid references vereine(id),
  art            text not null,
  stufe          smallint not null,
  quelle         text not null,
  datum_neu      date,
  erfasst_am     timestamptz not null,
  status         text not null default 'offen' check (status in ('offen', 'bestehend_behalten', 'uebernommen')),
  entschieden_am timestamptz,
  entschieden_von uuid
);
create index graduierung_konflikte_verein_idx on graduierung_konflikte (verein_id, status);

create function graduierung_person_ableiten() returns trigger language plpgsql as $$
begin
  if new.person_id is null then
    select person_id into new.person_id from mitglieder where id = new.mitglied_id;
  end if;
  return new;
end $$;
create trigger graduierungen_person before insert on graduierungen for each row execute function graduierung_person_ableiten();

-- Die Zusammenführung hängt Mitgliedschaften um; ihre Graduierungen folgen der Person
create function mitglied_person_graduierungen() returns trigger language plpgsql as $$
begin
  update graduierungen set person_id = new.person_id where mitglied_id = new.id and person_id <> new.person_id;
  return new;
end $$;
create trigger mitglieder_person_graduierungen after update of person_id on mitglieder for each row
  when (old.person_id is distinct from new.person_id) execute function mitglied_person_graduierungen();

-- Rechte: Nacherfassung durch Admins, Konfliktliste für den Landesverband
insert into rechte_operationen (recht, operation) values ('graduierung', 'ANLEGEN') on conflict do nothing;
insert into rollen_berechtigungen (rolle_id, recht, operation)
select r.id, 'graduierung', o.operation
  from rollen r join (values ('admin', 'ANLEGEN'), ('lv_admin', 'ANLEGEN'), ('djb_admin', 'ANLEGEN'), ('lv_admin', 'LESEN'), ('djb_admin', 'LESEN'), ('landesvertreter', 'LESEN'), ('landesvertreter', 'ANLEGEN')) as o (rolle, operation)
    on o.rolle = r.schluessel and r.verein_id is null
on conflict do nothing;

-- 9. Kyu für Personen ohne Grad (E76): ohne Prüfung und ohne Forderung, wiederholbar ohne Doppeleinträge
create function neunter_kyu_nachtragen() returns integer language plpgsql as $$
declare n integer;
begin
  with neu as (
    insert into graduierungen (verein_id, mitglied_id, person_id, art, stufe, datum, quelle, automatisch)
    select m.verein_id, m.id, p.id, 'kyu', 9, coalesce(m.eintritt, p.erstellt_am::date), 'automatisch', true
      from personen p join mitglieder m on m.person_id = p.id and m.verein_id = p.heimatverein_id
     where p.zusammengefuehrt_in is null and p.geloescht_am is null and m.geloescht_am is null and m.anonymisiert_am is null
       and not exists (select 1 from graduierungen g where g.person_id = p.id and g.geloescht_am is null and g.zurueckgenommen_am is null)
    on conflict do nothing
    returning id, datum)
  insert into graduierung_quellen (graduierung_id, quelle, datum) select id, 'automatisch', datum from neu on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;
select neunter_kyu_nachtragen();
