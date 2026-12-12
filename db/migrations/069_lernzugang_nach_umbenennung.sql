-- Lernzugang (063_kyu_abgleich_email, 064_lernzugang) kam aus einem eigenen Zweig dazu, der in Produktion schon lief.
-- Auf Datenbanken, die 068 vorher hatten, liefen 063/064 erst danach: Zwecke und Prüfregel hier auf den Stand nach 068 bringen.
alter table einmal_tokens drop constraint einmal_tokens_zweck_check;
update einmal_tokens set zweck = 'passwort_zuruecksetzen' where zweck = 'passwort_reset';
update einmal_tokens set zweck = 'dokume_zuruecksetzen_abbrechen' where zweck = 'dokume_reset_abbrechen';
alter table einmal_tokens add constraint einmal_tokens_zweck_check
  check (zweck in ('email_bestaetigung', 'passwort_zuruecksetzen', 'einladung', 'dokume_zuruecksetzen_abbrechen', 'lernzugang'));
