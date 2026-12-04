-- DokuMe-Vereinsnummer (profil, z. B. 55758) des Vereins. Führend hier, die Apps (Kyu-Manager, Hajime Pro …) lesen sie über
-- GET /v2/dokume/verein. Gesetzt beim ersten DokuMe-Import (Browser-Erweiterung bzw. Tor), danach fest; ändern nur der Admin.
alter table vereine add column dokume_profil integer;
create unique index vereine_dokume_profil_eindeutig on vereine (dokume_profil) where dokume_profil is not null;
