-- Anwendung für alle Konten nutzbar (ohne Freigabe je Verein in anwendung_vereine): Wer registriert ist, darf die Anwendung nutzen;
-- die Kosten akzeptiert die Anwendung selbst bei der ersten Anmeldung und rechnet automatisch ab. Heute nur Hajime-Pro (Turnier-Manager).
-- Wirkt auf das Token (Claim vereine[].apps und aud); der Abgleich per Client-Credentials liest weiter nur anwendung_vereine.
alter table anwendungen add column fuer_alle boolean not null default false;
update anwendungen set fuer_alle = true where schluessel = 'hajime-pro';
