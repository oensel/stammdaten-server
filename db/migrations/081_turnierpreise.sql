-- Turniere & Events: Kosten je Turnier statt Monatspreis (Preisliste hajime-pro.de/preise, Stufen Randori, Dojo, Shiai, Arena).
-- Ein Preis gilt ab dem Monatsersten gueltig_ab bis zum nächsten Eintrag derselben Stufe; gepflegt in der Stammdaten-Konsole.
create table turnierpreise (
  id                   uuid primary key default gen_random_uuid(),
  stufe                text not null check (stufe in ('randori', 'dojo', 'shiai', 'arena')),
  gueltig_ab           date not null check (extract(day from gueltig_ab) = 1),
  grund_cent           integer not null default 0 check (grund_cent >= 0),            -- Grundpauschale je Turnier
  je_teilnehmer_cent   integer not null default 0 check (je_teilnehmer_cent >= 0),    -- Preis je Teilnehmer
  max_teilnehmer       integer check (max_teilnehmer > 0),                             -- null = unbegrenzt
  deckel_turnier_cent  integer check (deckel_turnier_cent >= 0),                       -- Preisdeckel je Turnier, null = keiner
  rabatt_ab_turnier    integer check (rabatt_ab_turnier >= 1),                         -- Rabatt ab dem n-ten kostenpflichtigen Turnier im Kalenderjahr
  rabatt_prozent       integer not null default 0 check (rabatt_prozent between 0 and 100),
  deckel_jahr_cent     integer check (deckel_jahr_cent >= 0),                          -- Jahresdeckel des Vereins, null = keiner
  festgelegt_von       uuid,
  festgelegt_am        timestamptz not null default now(),
  unique (stufe, gueltig_ab)
);

insert into turnierpreise (stufe, gueltig_ab, grund_cent, je_teilnehmer_cent, max_teilnehmer, deckel_turnier_cent, rabatt_ab_turnier, rabatt_prozent, deckel_jahr_cent) values
  ('randori', date '2026-01-01',    0,  0,   50, null, null,  0, null),
  ('dojo',    date '2026-01-01',    0, 30, null,  3900,    3, 50, 15000),
  ('shiai',   date '2026-01-01', 1000, 50, null,  8900,    3, 50, 25000),
  ('arena',   date '2026-01-01', 2500, 60, null, 11900,    3, 50, 40000)
on conflict do nothing;

-- Abgerechnete Turniere: je Anwendung und Turnier genau einmal (die App meldet am Turniertag; Wiederholung liefert denselben Eintrag).
-- roh_cent: Betrag vor Rabatt und Jahresdeckel (> 0 zählt als kostenpflichtiges Turnier für den Rabatt).
create table turnier_abrechnungen (
  id            uuid primary key default gen_random_uuid(),
  anwendung     text not null references anwendungen(schluessel),
  turnier_ref   text not null check (length(turnier_ref) between 1 and 100),
  bezeichnung   text,
  verein_id     uuid not null references vereine(id),
  turniertag    date not null,
  stufe         text not null,
  teilnehmer    integer not null check (teilnehmer >= 0),
  roh_cent      integer not null check (roh_cent >= 0),
  betrag_cent   integer not null check (betrag_cent >= 0),
  forderung_id  uuid references forderungen(id),
  erstellt_am   timestamptz not null default now(),
  unique (anwendung, turnier_ref)
);
create index turnier_abrechnungen_verein_jahr_idx on turnier_abrechnungen (verein_id, turniertag);

-- Forderung des Dachverbands an den ausrichtenden Verein (Betrag legt die Abrechnung fest)
insert into gebuehrenarten (schluessel, name, ziel_art, setzende_ebene, entscheidungsebene, standard_zahler, standard_empfaenger)
values ('turniernutzung', 'Turniere & Events je Turnier', null, 1, 1, 'verein', 'djb')
on conflict (schluessel) do nothing;

-- Hajime Pro meldet Turniere per Client-Credentials (in scopes nur wegen check client_scopes <@ scopes)
update anwendungen set scopes = array_append(scopes, 'turniere:abrechnen') where schluessel = 'hajime-pro' and not ('turniere:abrechnen' = any(scopes));
update anwendungen set client_scopes = array_append(client_scopes, 'turniere:abrechnen') where schluessel = 'hajime-pro' and not ('turniere:abrechnen' = any(client_scopes));
