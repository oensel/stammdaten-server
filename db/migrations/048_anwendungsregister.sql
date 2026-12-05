-- Story 7.1 (FR-67): Anwendungsregister mit Port und Freigabe je Verein
alter table anwendungen add column port integer check (port between 1 and 65535);
update anwendungen set port = substring(url from 'localhost:(\d+)')::int where url ~ 'localhost:\d+' and port is null;
create unique index anwendungen_port_uq on anwendungen (port) where port is not null;
alter table anwendungen add column geaendert_am timestamptz not null default now();
