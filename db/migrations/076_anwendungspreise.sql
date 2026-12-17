-- Super-Admin-Konsole: Bepreisung der Plattformnutzung je Anwendung. Ein Preis gilt ab dem Monatsersten gueltig_ab bis zum nächsten Eintrag derselben Anwendung.
create table anwendungspreise (
  id              uuid primary key default gen_random_uuid(),
  anwendung       text not null references anwendungen(schluessel),
  preis_cent      integer not null check (preis_cent >= 0),
  gueltig_ab      date not null check (extract(day from gueltig_ab) = 1),
  festgelegt_von  uuid,
  festgelegt_am   timestamptz not null default now(),
  unique (anwendung, gueltig_ab)
);

-- Bisheriges Preismodell (5,00 € je Anwendung und Monat) als Startwert, Dan-Manager vorerst ohne Preis
insert into anwendungspreise (anwendung, preis_cent, gueltig_ab)
select schluessel, 500, date '2026-01-01' from anwendungen where schluessel in ('dojo-master-pro', 'hajime-pro', 'kyu-manager-pro')
on conflict do nothing;
