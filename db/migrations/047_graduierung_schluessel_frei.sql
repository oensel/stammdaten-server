-- Story 6.9: Eine zurückgenommene Graduierung gibt ihren Identitätsschlüssel frei, auch gegenüber dem alten Schlüssel je Mitgliedschaft.
alter table graduierungen drop constraint graduierungen_mitglied_id_art_stufe_key;
create unique index graduierungen_mitglied_schluessel_uq on graduierungen (mitglied_id, art, stufe) where geloescht_am is null and zurueckgenommen_am is null;
