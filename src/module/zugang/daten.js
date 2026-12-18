const SPALTEN = 'bv.id, bv.benutzer_id, bv.verein_id, bv.rolle, bv.status, bv.aenderungs_nr';
const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

export const freigegebeneVereine = async (db, benutzerId) => (await db.query(
  `select verein_id from benutzer_vereine where benutzer_id = $1 and status = 'freigegeben' and geloescht_am is null order by 1`, [benutzerId])).rows.map((r) => r.verein_id);

/** Neue Anfrage; eine abgelehnte oder entfernte Zugehörigkeit lebt als reine Mitglied-Anfrage wieder auf. Sonst undefined. */
export const anfragen = (db, { benutzerId, vereinId }) => eine(db,
  `insert into benutzer_vereine as bv (benutzer_id, verein_id, status, angefragt_ueber, geaendert_von)
   values ($1, $2, 'angefragt', 'selbstregistrierung', $1)
   on conflict (benutzer_id, verein_id) do update
     set status = 'angefragt', rolle = 'mitglied', mitglied_id = null, angefragt_ueber = 'selbstregistrierung',
         entschieden_von = null, entschieden_am = null, geloescht_am = null, geaendert_von = excluded.geaendert_von
     where bv.status = 'abgelehnt' or (bv.geloescht_am is not null and bv.status <> 'gesperrt')
   returning ${SPALTEN}`, [benutzerId, vereinId]);

export const liste = async (db, { vereinId, status }) => (await db.query(
  `select ${SPALTEN}, b.benutzername, b.vorname, b.nachname
     from benutzer_vereine bv join benutzer b on b.id = bv.benutzer_id and b.geloescht_am is null
    where bv.verein_id = $1 and bv.geloescht_am is null and ($2::text is null or bv.status = $2)
    order by lower(b.nachname), lower(b.vorname), bv.id`, [vereinId, status])).rows;

export const sperren = (db, { id, vereinId }) => eine(db,
  `select ${SPALTEN}, b.ist_super_admin from benutzer_vereine bv join benutzer b on b.id = bv.benutzer_id and b.geloescht_am is null
    where bv.id = $1 and bv.verein_id = $2 and bv.geloescht_am is null for update of bv`, [id, vereinId]);

/** Beim Entzug fällt die Rolle auf Mitglied zurück, damit eine spätere Freigabe keine alten Rechte belebt. */
export const entscheiden = (db, { id, status, rolle, von, jetzt }) => eine(db,
  `update benutzer_vereine bv set status = $2, rolle = $3, entschieden_von = $4, entschieden_am = $5, geaendert_von = $4
    where id = $1 returning ${SPALTEN}`, [id, status, rolle, von, jetzt]);

export const qrAnlegen = (db, c) => eine(db,
  `insert into vereins_qr_codes (verein_id, token_hash, erstellt_von, erstellt_am, laeuft_ab_am) values ($1,$2,$3,$4,$5)
   returning id, erstellt_am, laeuft_ab_am`, [c.vereinId, c.hash, c.von, c.jetzt, c.ablauf]);
export const qrListe = async (db, vereinId) => (await db.query(
  'select id, erstellt_am, laeuft_ab_am, widerrufen_am from vereins_qr_codes where verein_id = $1 order by erstellt_am desc', [vereinId])).rows;
export const qrWiderrufen = async (db, { id, vereinId, jetzt }) => eine(db,
  `update vereins_qr_codes set widerrufen_am = coalesce(widerrufen_am, $3) where id = $1 and verein_id = $2
   returning id, erstellt_am, laeuft_ab_am, widerrufen_am`, [id, vereinId, jetzt]);
/** Gültiger Code; die Zeilensperre hält einen gleichzeitigen Widerruf bis zum Ende der Transaktion auf. */
export const qrGueltig = (db, { hash, jetzt }) => eine(db,
  'select verein_id from vereins_qr_codes where token_hash = $1 and widerrufen_am is null and laeuft_ab_am > $2 for update', [hash, jetzt]);

/** Sperrt je Verein bis zum Ende der Transaktion, damit parallele Anfragen das Limit nicht gemeinsam überschreiten. */
export async function offeneAnfragen(db, vereinId) {
  await db.query('select pg_advisory_xact_lock(hashtextextended($1::text, 0))', [vereinId]);
  return (await eine(db, `select count(*)::int n from benutzer_vereine where verein_id = $1 and status = 'angefragt' and geloescht_am is null`, [vereinId])).n;
}
export const vereinsAdmins = async (db, vereinId) => (await db.query(
  `select benutzer_id from benutzer_vereine where verein_id = $1 and rolle = 'admin' and status = 'freigegeben' and geloescht_am is null`, [vereinId])).rows;
export const benutzerName = (db, id) => eine(db, 'select benutzername, vorname, nachname from benutzer where id = $1', [id]);
export const benutzerAnlegen = (db, b) => eine(db,
  'insert into benutzer (benutzername, vorname, nachname, passwort_hash) values ($1,$2,$3,$4) returning id', [b.benutzername, b.vorname, b.nachname, b.hash]);

export const einladungenVerbrauchen = (db, { benutzerId, vereinId, jetzt }) => db.query(
  `update einmal_tokens set benutzt_am = $3 where benutzer_id = $1 and verein_id = $2 and zweck = 'einladung' and benutzt_am is null`, [benutzerId, vereinId, jetzt]);

/** Beendet die Bezüge eines Benutzers auf Mitglieder eines Vereins: eigenes Mitglied und Kinder. */
export async function mitgliedsbezuegeBeenden(db, { benutzerId, vereinId, jetzt }) {
  await db.query('update benutzer_vereine set mitglied_id = null where benutzer_id = $1 and verein_id = $2 and mitglied_id is not null', [benutzerId, vereinId]);
  await db.query('update erziehungsberechtigte set geloescht_am = $3 where benutzer_id = $1 and verein_id = $2 and geloescht_am is null', [benutzerId, vereinId, jetzt]);
}

/** Konto zur Anmeldung mit Passwort (Benutzername oder E-Mail), mit Sperrzustand. */
export const kontoFuerAnmeldung = (db, { kennung, jetzt }) => eine(db,
  `select id, passwort_hash, ist_super_admin, coalesce(gesperrt_bis > $2, false) as gesperrt from benutzer
    where (lower(benutzername) = lower($1) or lower(email) = lower($1)) and aktiv and geloescht_am is null
    order by (lower(benutzername) = lower($1)) desc limit 1`, [kennung, jetzt]);
export const fehlversuch = (db, { id, max, sperreBis }) => db.query(
  `update benutzer set gesperrt_bis = case when fehlversuche + 1 >= $2 then $3::timestamptz else gesperrt_bis end,
          fehlversuche = case when fehlversuche + 1 >= $2 then 0 else fehlversuche + 1 end where id = $1`, [id, max, sperreBis]);
export const fehlversucheZuruecksetzen = (db, id) => db.query('update benutzer set fehlversuche = 0 where id = $1', [id]);

/** Nur nach bestandenem zweiten Faktor: auch die eigene Buchung kann gesperrt haben. */
export const sperreAufheben = (db, id) => db.query('update benutzer set fehlversuche = 0, gesperrt_bis = null where id = $1', [id]);

// ---- Zweiter Faktor (Story 2.9) ----
export const mfaBenutzer = (db, { id, jetzt }) => eine(db,
  `select id, benutzername, passwort_hash, ist_super_admin, totp_aktiv_am, totp_geheimnis_verschluesselt is not null as gestartet, gesperrt_bis > $2 as gesperrt
     from benutzer where id = $1 and aktiv and geloescht_am is null`, [id, jetzt]);

export const totpGeheimnisLesen = async (db, id) => (await eine(db, 'select totp_geheimnis_verschluesselt as wert from benutzer where id = $1', [id]))?.wert ?? null;

export const totpGeheimnisSetzen = (db, { id, wert }) => db.query(
  'update benutzer set totp_geheimnis_verschluesselt = $2, totp_letzter_schritt = null where id = $1 and totp_aktiv_am is null', [id, wert]);

/** Ein UPDATE: bei parallelen Anfragen gewinnt genau eine; ein schon benutzter Schritt zählt nicht. */
export const totpSchrittVerbrauchen = async (db, { id, schritt }) => (await db.query(
  'update benutzer set totp_letzter_schritt = $2 where id = $1 and (totp_letzter_schritt is null or totp_letzter_schritt < $2)', [id, schritt])).rowCount === 1;

/** Nur die erste Bestätigung gewinnt, und nur für das Geheimnis, gegen das der Code geprüft wurde. */
export const totpAktivieren = async (db, { id, schritt, wert, jetzt }) => (await db.query(
  `update benutzer set totp_aktiv_am = $3, totp_letzter_schritt = $2
    where id = $1 and totp_aktiv_am is null and totp_geheimnis_verschluesselt = $4`, [id, schritt, jetzt, wert])).rowCount === 1;

export const ersatzCodesErsetzen = async (db, { id, hashes }) => {
  await db.query('delete from totp_ersatz_codes where benutzer_id = $1', [id]);
  for (const h of hashes) await db.query('insert into totp_ersatz_codes (benutzer_id, code_hash) values ($1, $2)', [id, h]);
};

export const ersatzCodeVerbrauchen = async (db, { id, hash, jetzt }) => (await db.query(
  'update totp_ersatz_codes set benutzt_am = $3 where benutzer_id = $1 and code_hash = $2 and benutzt_am is null', [id, hash, jetzt])).rowCount === 1;

// ---- Konto für eine Person (Story 3.5) ----
export const kontoAnlegen = (db, b) => eine(db,
  'insert into benutzer (benutzername, vorname, nachname, passwort_hash, muss_passwort_aendern, geaendert_von) values ($1,$2,$3,$4,true,$5) returning id',
  [b.benutzername, b.vorname, b.nachname, b.hash, b.von]);
export const zugehoerigkeitAnlegen = (db, z) => eine(db,
  `insert into benutzer_vereine (benutzer_id, verein_id, rolle, mitglied_id, status, angefragt_ueber, entschieden_von, entschieden_am, geaendert_von)
   values ($1,$2,'mitglied',$3,'freigegeben','verwaltung',$4,$5,$4) returning id`, [z.benutzerId, z.vereinId, z.mitgliedId, z.von, z.jetzt]);
export const kontoZuDokume = (db, dokumeId) => eine(db, 'select id, benutzername from benutzer where dokume_benutzer_id = $1 and geloescht_am is null', [dokumeId]);
export const kontoAusDokume = (db, b) => eine(db,
  'insert into benutzer (benutzername, email, vorname, nachname, passwort_hash, dokume_benutzer_id, heimatverein_id) values ($1,$2,$3,$4,$5,$6,$7) returning id',
  [b.benutzername, b.benutzername.includes('@') ? b.benutzername : null, b.vorname, b.nachname, b.hash, b.dokumeId, b.vereinId]);
export const zugehoerigkeitAusDokume = (db, z) => eine(db,
  `insert into benutzer_vereine (benutzer_id, verein_id, rolle, status, angefragt_ueber, entschieden_am) values ($1,$2,$3,'freigegeben','dokume',$4) returning id`,
  [z.benutzerId, z.vereinId, z.rolle, z.jetzt]);
export const fremdVergabe = (db, id) => eine(db,
  'select fremd_vergeben_durch, sichere_email as eigene from benutzer where id = $1 and fremd_vergeben_am is not null', [id]);
export const sichereAdressen = async (db, ids) => (await db.query(
  `select email from benutzer where id = any($1::uuid[]) and aktiv and geloescht_am is null and fremd_vergeben_am is null
      and email is not null and email_bestaetigt_am is not null order by id`, [ids])).rows.map((r) => r.email);
export const kontoSperren = (db, id) => db.query('select 1 from benutzer where id = $1 for update', [id]);
export const bestaetigungenSeit = async (db, { id, seit }) => (await eine(db,
  'select count(*)::int n from konto_bestaetigungen where benutzer_id = $1 and erstellt_am > $2', [id, seit])).n;
export const bestaetigungAnlegen = (db, { id, hash, jetzt, ablauf, personId, personSeit, adresse, ueberEltern }) => db.query(
  `insert into konto_bestaetigungen (benutzer_id, fremd_vergeben_am, token_hash, erstellt_am, laeuft_ab_am, person_id, person_seit, adresse, ueber_eltern)
   select id, fremd_vergeben_am, $2, $3, $4, $5, $6, $7, $8 from benutzer where id = $1 and (fremd_vergeben_am is not null or $5::uuid is not null)`,
  [id, hash, jetzt, ablauf, personId, personSeit, adresse, ueberEltern]);
export const bestaetigungVerbrauchen = (db, { hash, jetzt }) => eine(db,
  'update konto_bestaetigungen set benutzt_am = $2 where token_hash = $1 and benutzt_am is null and laeuft_ab_am > $2 returning id, benutzer_id, person_id, person_seit, fremd_vergeben_am', [hash, jetzt]);
/** Die Person gehört zu genau der Verknüpfung, für die der Link entstand (Funktion: personen gehört dem Modul personen). */
export const personEinloesen = async (db, { personId, seit }) => (await eine(db, 'select person_bestaetigung_einloesen($1, $2) as ok', [personId, seit])).ok;
export const bestaetigungKonto = (db, { hash, jetzt }) => eine(db,
  `select b.benutzername from konto_bestaetigungen k join benutzer b on b.id = k.benutzer_id
    where k.token_hash = $1 and k.benutzt_am is null and k.laeuft_ab_am > $2 and b.aktiv and b.geloescht_am is null`, [hash, jetzt]);
/**
 * Nur für die Fremdvergabe, für die der Link entstand (ohne Fremdvergabe: Konto noch unverändert). Passwort und PIN des Vergebenden
 * gelten nicht weiter; Adresse ist die, an die der Link ging (sonst keine).
 */
export const fremdVergabeAufheben = async (db, { id, passwort, jetzt }) => (await db.query(
  `update benutzer b set fremd_vergeben_am = null, fremd_vergeben_von = null, fremd_vergeben_durch = '{}', sichere_email = null,
          passwort_hash = $2, muss_passwort_aendern = false, passwort_geaendert_am = $3, pin_hash = null, pin_fehlversuche = 0,
          email = s.mail, email_bestaetigt_am = case when s.mail is not null then $3::timestamptz end, passwort_von_eltern = s.ueber_eltern
     from (select k.benutzer_id, k.fremd_vergeben_am, k.ueber_eltern, case when not exists (select 1 from benutzer x where lower(x.email) = lower(k.adresse) and x.id <> k.benutzer_id) then k.adresse end as mail
             from konto_bestaetigungen k where k.id = $1) s
    where b.id = s.benutzer_id and b.fremd_vergeben_am is not distinct from s.fremd_vergeben_am`, [id, passwort, jetzt])).rowCount === 1;
/** Bestätigten Eltern das Konto und hat die Person das Passwort seither nicht selbst geändert, kennen es die Eltern womöglich. */
export const passwortVonElternGesetzt = async (db, id) => !!(await eine(db,
  'select 1 from benutzer where id = $1 and passwort_von_eltern', [id]));
export const adresslinksVerbrauchen = (db, { benutzerId, jetzt }) => db.query(
  `update einmal_tokens set benutzt_am = $2 where benutzer_id = $1 and zweck in ('passwort_zuruecksetzen', 'email_bestaetigung') and benutzt_am is null`, [benutzerId, jetzt]);

// ---- Anwendungsregister (Story 7.1) ----
const ANWENDUNG = 'schluessel, name, scopes, client_scopes, lizenz_arten, redirect_uris, port, url, aktiv, fuer_alle';
export const anwendungenLesen = async (db) => (await db.query(`select ${ANWENDUNG} from anwendungen order by schluessel`)).rows;
export const anwendungLesen = (db, schluessel) => eine(db, `select id, ${ANWENDUNG} from anwendungen where schluessel = $1`, [schluessel]);
export const anwendungSperren = (db, schluessel) => eine(db, `select id, ${ANWENDUNG} from anwendungen where schluessel = $1 for update`, [schluessel]);
export const anwendungAnlegen = (db, a) => eine(db,
  `insert into anwendungen (schluessel, name, client_geheimnis_hash, scopes, client_scopes, lizenz_arten, redirect_uris, port, url) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
  [a.schluessel, a.name, a.geheimnisHash, a.scopes, a.clientScopes, a.lizenzArten, a.redirectUris, a.port, a.url]);
export const anwendungAendern = (db, a) => db.query(
  `update anwendungen set name = $2, scopes = $3, client_scopes = $4, lizenz_arten = $5, redirect_uris = $6, port = $7, url = $8, aktiv = $9, geaendert_am = $10 where schluessel = $1`,
  [a.schluessel, a.name, a.scopes, a.clientScopes, a.lizenzArten, a.redirectUris, a.port, a.url, a.aktiv, a.jetzt]);
export const freigabeSetzen = async (db, { anwendungId, vereinId }) => (await db.query('insert into anwendung_vereine (anwendung_id, verein_id) values ($1,$2) on conflict do nothing', [anwendungId, vereinId])).rowCount === 1;
export const freigabeEntfernen = async (db, { anwendungId, vereinId }) => (await db.query('delete from anwendung_vereine where anwendung_id = $1 and verein_id = $2', [anwendungId, vereinId])).rowCount === 1;

// ---- Passwort vergessen über DokuMe (Migration 063) ----
export const kontoFuerDokumeZuruecksetzen = (db, dokumeId) => eine(db,
  `select id, benutzername, email from benutzer where dokume_benutzer_id = $1 and aktiv and geloescht_am is null and anonymisiert_am is null for update`, [dokumeId]);
export const dokumeAntraegeSeit = async (db, { id, seit }) => (await eine(db,
  'select count(*)::int n from dokume_passwort_antraege where benutzer_id = $1 and beantragt_am > $2', [id, seit])).n;
/** Offenen Antrag ersetzen: alter Antrag und seine Abbruch-Links werden verworfen. */
export async function dokumeAntragAnlegen(db, { id, hash, jetzt, wirksamAb }) {
  await db.query(`update dokume_passwort_antraege set status = 'verworfen', erledigt_am = $2 where benutzer_id = $1 and status = 'offen'`, [id, jetzt]);
  await db.query(`update einmal_tokens set benutzt_am = $2 where benutzer_id = $1 and zweck = 'dokume_zuruecksetzen_abbrechen' and benutzt_am is null`, [id, jetzt]);
  return eine(db, 'insert into dokume_passwort_antraege (benutzer_id, passwort_hash, beantragt_am, wirksam_ab) values ($1,$2,$3,$4) returning id, wirksam_ab', [id, hash, jetzt, wirksamAb]);
}
export const dokumeAntragAbbrechen = async (db, { id, jetzt }) => (await db.query(
  `update dokume_passwort_antraege set status = 'abgebrochen', erledigt_am = $2 where benutzer_id = $1 and status = 'offen'`, [id, jetzt])).rowCount;
/** Fällige Anträge sperren und als aktiviert markieren (vor dem Passwort, sonst verwirft sie der Trigger). Nur für die Kennung, wenn angegeben. */
export const dokumeFaelligeAktivieren = async (db, { jetzt, kennung = null }) => (await db.query(
  `update dokume_passwort_antraege a set status = 'aktiviert', erledigt_am = $1
     from benutzer b
    where a.benutzer_id = b.id and a.status = 'offen' and a.wirksam_ab <= $1
      and ($2::text is null or lower(b.benutzername) = lower($2) or lower(b.email) = lower($2))
      and b.aktiv and b.geloescht_am is null
   returning a.benutzer_id, a.passwort_hash`, [jetzt, kennung])).rows;
export const passwortAusDokumeSetzen = (db, { id, hash, jetzt }) => db.query(
  `update benutzer set passwort_hash = $2, muss_passwort_aendern = false, pin_fehlversuche = 0, pin_hash = null, passwort_von_eltern = false,
          fehlversuche = case when ist_super_admin then fehlversuche else 0 end, gesperrt_bis = case when ist_super_admin then gesperrt_bis end,
          passwort_geaendert_am = $3, geaendert_am = $3 where id = $1`, [id, hash, jetzt]);
export const abbruchLinkAnlegen = (db, { id, hash, bis }) => db.query(
  `insert into einmal_tokens (benutzer_id, zweck, token_hash, laeuft_ab_am) values ($1, 'dokume_zuruecksetzen_abbrechen', $2, $3)`, [id, hash, bis]);
/** Abbruch-Link einlösen (atomar, einmal) → benutzer_id oder undefined */
export const abbruchLinkVerbrauchen = async (db, { hash, jetzt }) => (await eine(db,
  `update einmal_tokens set benutzt_am = $2 where token_hash = $1 and zweck = 'dokume_zuruecksetzen_abbrechen' and benutzt_am is null and laeuft_ab_am > $2
   returning benutzer_id`, [hash, jetzt]))?.benutzer_id;
export const dokumeAntragVerwerfen = (db, { antrag, jetzt }) => db.query(
  `update dokume_passwort_antraege set status = 'verworfen', erledigt_am = $2 where id = $1 and status = 'offen'`, [antrag, jetzt]);

/** App-Umschalter: aktive Apps mit Startadresse. */
export const umschalterLesen = async (db) => (await db.query(
  'select schluessel, name, url, symbol from anwendungen where aktiv and url is not null order by name')).rows;

/* ---- Zentrale Anmeldung (docs/zentrale-anmeldung.md) ---- */
export const anwendungFuerAnmeldung = (db, schluessel) => eine(db,
  'select id, schluessel, name, url, symbol, redirect_uris, lizenz_arten, client_geheimnis_hash from anwendungen where schluessel = $1 and aktiv', [schluessel]);
export const codeAnlegen = (db, c) => db.query(
  `insert into anmelde_codes (code_hash, benutzer_id, familie_id, anwendung_id, redirect_uri, code_challenge, laeuft_ab_am, erstellt_am) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [c.codeHash, c.benutzerId, c.familieId, c.anwendungId, c.redirectUri, c.codeChallenge, c.laeuftAbAm, c.jetzt]);
export const codesAufraeumen = (db, jetzt) => db.query('delete from anmelde_codes where laeuft_ab_am < $1', [jetzt]);
/** Code genau einmal einlösen: das UPDATE markiert ihn; ein zweiter Versuch findet nichts mehr. */
export const codeEinloesen = (db, { codeHash, jetzt }) => eine(db,
  `update anmelde_codes set eingeloest_am = $2 where code_hash = $1 and eingeloest_am is null and laeuft_ab_am >= $2
   returning benutzer_id, familie_id, anwendung_id, redirect_uri, code_challenge`, [codeHash, jetzt]);
export const prueferPinLesen = (db, id) => eine(db,
  'select passwort_hash, pruefer_pin_hash, pruefer_pin_geaendert_am from benutzer where id = $1 and aktiv and geloescht_am is null', [id]);
export const prueferPinSetzen = (db, { id, hash, jetzt }) => db.query(
  'update benutzer set pruefer_pin_hash = $2, pruefer_pin_geaendert_am = $3 where id = $1', [id, hash, jetzt]);

/* ---------- Lernzugang (lernzugang.js): nur eigene Tabellen; Mitglieder, Personen, Geräte und Sitzungen reicht die Pipeline herein ---------- */
export const kontoZurAdresse = (db, mail) => eine(db,
  'select id, passwort_hash, email_bestaetigt_am from benutzer where lower(email) = $1 and aktiv and geloescht_am is null', [mail]);
export const lernzugangKontoAnlegen = (db, { benutzername, mail }) => eine(db, 'insert into benutzer (benutzername, email) values ($1,$2) returning id', [benutzername, mail]);
export const aktivesKonto = (db, id) => eine(db, 'select id, passwort_hash from benutzer where id = $1 and aktiv and geloescht_am is null', [id]);
export const lernzugangTokenAnlegen = (db, { benutzerId, vereinId, hash, ablauf, nutzlast }) => db.query(
  `insert into einmal_tokens (benutzer_id, zweck, verein_id, rolle, token_hash, laeuft_ab_am, nutzlast) values ($1,'lernzugang',$2,'mitglied',$3,$4,$5)`,
  [benutzerId, vereinId, hash, ablauf, JSON.stringify(nutzlast)]);
export const lernzugangTokenLesen = (db, { hash, jetzt }) => eine(db,
  `select id, benutzer_id, verein_id, nutzlast from einmal_tokens where token_hash = $1 and zweck = 'lernzugang' and laeuft_ab_am > $2`, [hash, jetzt]);
/** Erstes Einlösen atomar markieren: true nur beim ersten Mal (der Link bleibt danach gültig, verknüpft aber nichts mehr). */
export const lernzugangTokenVerbrauchen = async (db, { id, jetzt }) => (await db.query(
  'update einmal_tokens set benutzt_am = $2 where id = $1 and benutzt_am is null returning id', [id, jetzt])).rowCount === 1;
/** Neue Einladung: bisherige Lernzugangs-Links dieses Kontos im Verein verfallen (Widerruf durch den Trainer). */
/** Konten mit gültigem Lernzugang im Verein (Link noch nicht widerrufen oder abgelaufen). */
export const lernzugaengeZaehlen = async (db, { vereinId, jetzt }) => (await db.query(
  `select count(distinct benutzer_id)::int as n from einmal_tokens where verein_id = $1 and zweck = 'lernzugang' and laeuft_ab_am > $2`, [vereinId, jetzt])).rows[0].n;
export const lernzugangTokensWiderrufen = (db, { benutzerId, vereinId, jetzt }) => db.query(
  `update einmal_tokens set laeuft_ab_am = $3 where benutzer_id = $1 and verein_id = $2 and zweck = 'lernzugang' and laeuft_ab_am > $3`, [benutzerId, vereinId, jetzt]);
export const zugehoerigkeitSperren = (db, { benutzerId, vereinId }) => eine(db,
  'select status, geloescht_am from benutzer_vereine where benutzer_id = $1 and verein_id = $2 for update', [benutzerId, vereinId]);
export const zugehoerigkeitFreigeben = (db, { benutzerId, vereinId, jetzt }) => db.query(
  `insert into benutzer_vereine (benutzer_id, verein_id, rolle, status, angefragt_ueber, entschieden_am)
   values ($1,$2,'mitglied','freigegeben','einladung',$3) on conflict (benutzer_id, verein_id) do update set geloescht_am = null`, [benutzerId, vereinId, jetzt]);
/** Eigenes Mitglied nur, wenn frei (sonst bleibt es beim bisherigen Konto); true = verknüpft. */
export async function mitgliedVerknuepfen(db, { benutzerId, vereinId, mitgliedId }) {
  await db.query('savepoint selbst');
  try {
    const ok = (await db.query('update benutzer_vereine set mitglied_id = $3 where benutzer_id = $1 and verein_id = $2 and mitglied_id is null', [benutzerId, vereinId, mitgliedId])).rowCount === 1;
    await db.query('release savepoint selbst');
    return ok;
  } catch (e) {
    await db.query('rollback to savepoint selbst');
    if (e.code !== '23505') throw e;
    return false;
  }
}
export const kindVerknuepfen = (db, { benutzerId, vereinId, mitgliedId, jetzt }) => db.query(
  `insert into erziehungsberechtigte (benutzer_id, verein_id, mitglied_id) values ($1,$2,$3)
   on conflict (benutzer_id, mitglied_id) do update set geloescht_am = null, geaendert_am = $4`, [benutzerId, vereinId, mitgliedId, jetzt]);
export const emailBestaetigen = (db, { id, jetzt }) => db.query(
  'update benutzer set email_bestaetigt_am = coalesce(email_bestaetigt_am, $2), geaendert_am = $2 where id = $1', [id, jetzt]);

// ---- Super-Admin-Konsole: Benutzer, Super-Admins, Anwendungen je Verein ----
const ADMIN_BENUTZER = `b.id, b.erstellt_am, b.benutzername, b.vorname, b.nachname, b.email, b.aktiv, b.ist_super_admin, b.totp_aktiv_am is not null as zwei_faktor, b.letzte_anmeldung_am`;
export const adminBenutzer = async (db, { suche, ids, limit, offset }) => {
  const wo = `b.geloescht_am is null and b.anonymisiert_am is null and ($1::text is null or b.benutzername ilike $1 or b.email ilike $1 or b.vorname ilike $1 or b.nachname ilike $1 or (b.vorname || ' ' || b.nachname) ilike $1)
    and ($2::uuid[] is null or b.id = any($2))`;
  const p = [suche ? `%${suche.replace(/[%_\\]/g, '\\$&')}%` : null, ids];
  const gesamt = (await db.query(`select count(*)::int as n from benutzer b where ${wo}`, p)).rows[0].n;
  const eintraege = (await db.query(`select ${ADMIN_BENUTZER} from benutzer b where ${wo} order by lower(b.nachname), lower(b.vorname), lower(b.benutzername), b.id limit $3 offset $4`, [...p, limit, offset])).rows;
  return { eintraege, gesamt };
};
export const adminZugehoerigkeiten = async (db, benutzerIds) => (await db.query(
  `select benutzer_id, verein_id, rolle, status from benutzer_vereine where benutzer_id = any($1::uuid[]) and geloescht_am is null and status = 'freigegeben' order by verein_id`, [benutzerIds])).rows;
export const adminsJeVerein = async (db, vereinIds) => (await db.query(
  `select bv.verein_id, b.id as benutzer_id, b.vorname, b.nachname, b.benutzername from benutzer_vereine bv join benutzer b on b.id = bv.benutzer_id and b.geloescht_am is null
    where bv.verein_id = any($1::uuid[]) and bv.rolle = 'admin' and bv.status = 'freigegeben' and bv.geloescht_am is null order by lower(b.nachname), lower(b.vorname)`, [vereinIds])).rows;
export const benutzerZaehlen = async (db) => (await db.query('select count(*)::int as n from benutzer where geloescht_am is null and anonymisiert_am is null and aktiv')).rows[0].n;
export const offeneEinladungen = async (db, jetzt) => (await db.query(
  `select count(*)::int as n from einmal_tokens where zweck = 'einladung' and benutzt_am is null and laeuft_ab_am > $1`, [jetzt])).rows[0].n;
export const anwendungenJeVerein = async (db, vereinIds) => (await db.query(
  `select av.verein_id, a.schluessel from anwendung_vereine av join anwendungen a on a.id = av.anwendung_id and a.aktiv
    where ($1::uuid[] is null or av.verein_id = any($1)) order by a.schluessel`, [vereinIds])).rows;
export const benutzerNamen = async (db, ids) => (await db.query(
  'select id, benutzername, vorname, nachname from benutzer where id = any($1::uuid[])', [ids])).rows;

export const superAdmins = async (db) => (await db.query(
  `select ${ADMIN_BENUTZER} from benutzer b where b.ist_super_admin and b.geloescht_am is null order by lower(b.benutzername)`)).rows;
/** Sperrt alle Super-Admin-Zeilen: gleichzeitige Ernennungen und Entzüge laufen nacheinander (der letzte bleibt immer). */
export const superAdminsSperren = async (db) => (await db.query(
  `select id, aktiv from benutzer where ist_super_admin and geloescht_am is null order by id for update`)).rows;
export const benutzerFuerAdmin = (db, id) => eine(db,
  `select ${ADMIN_BENUTZER}, b.geloescht_am from benutzer b where b.id = $1 and b.geloescht_am is null for update of b`, [id]);
export const superAdminSetzen = (db, { id, wert, von }) => db.query('update benutzer set ist_super_admin = $2, geaendert_von = $3 where id = $1', [id, wert, von]);

// ---- Portal (hajime-pro.de): eigene Vereine und gebuchte Module ----
export const eigeneVereine = async (db, benutzerId) => (await db.query(
  `select verein_id, rolle from benutzer_vereine where benutzer_id = $1 and status = 'freigegeben' and geloescht_am is null`, [benutzerId])).rows;
