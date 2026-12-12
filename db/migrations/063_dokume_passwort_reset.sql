-- Passwort vergessen über DokuMe (zweiter Weg neben dem Mail-Link): Das neue Passwort liegt gehasht als Antrag bereit und wird erst
-- nach einer Wartezeit aktiv (cfg.dokumeResetStunden); bis dahin gilt das alte, und der Besitzer kann per Mail-Link abbrechen.
create table dokume_passwort_antraege (
  id             uuid primary key default gen_random_uuid(),
  benutzer_id    uuid not null references benutzer(id) on delete cascade,
  passwort_hash  text not null,
  status         text not null default 'offen' check (status in ('offen', 'aktiviert', 'abgebrochen', 'verworfen')),
  beantragt_am   timestamptz not null,
  wirksam_ab     timestamptz not null,
  erledigt_am    timestamptz
);
-- höchstens ein offener Antrag je Konto (ein neuer ersetzt ihn)
create unique index dokume_passwort_antraege_offen_uq on dokume_passwort_antraege (benutzer_id) where status = 'offen';
create index dokume_passwort_antraege_faellig_idx on dokume_passwort_antraege (wirksam_ab) where status = 'offen';
create index dokume_passwort_antraege_benutzer_idx on dokume_passwort_antraege (benutzer_id, beantragt_am);

alter table einmal_tokens drop constraint einmal_tokens_zweck_check;
alter table einmal_tokens add constraint einmal_tokens_zweck_check
  check (zweck in ('email_bestaetigung', 'passwort_reset', 'einladung', 'dokume_reset_abbrechen', 'lernzugang'));

-- Jede andere Passwortänderung (Mail-Reset, Passwortwechsel, Startpasswort durch den Verein) verwirft einen offenen Antrag.
-- Die Aktivierung setzt den Antrag vor dem Passwort auf 'aktiviert' und ist davon nicht betroffen.
create function dokume_reset_verwerfen() returns trigger language plpgsql as $$
begin
  update dokume_passwort_antraege set status = 'verworfen', erledigt_am = now() where benutzer_id = new.id and status = 'offen';
  return new;
end $$;
create trigger benutzer_dokume_reset_verwerfen after update of passwort_hash on benutzer
  for each row when (old.passwort_hash is distinct from new.passwort_hash) execute function dokume_reset_verwerfen();
