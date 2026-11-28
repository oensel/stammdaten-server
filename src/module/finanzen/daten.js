const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

// ---- Gebührenarten ----
const ART = 'schluessel, name, ziel_art, setzende_ebene, entscheidungsebene, standard_zahler, standard_empfaenger';
export const artenLesen = async (db) => (await db.query(`select ${ART} from gebuehrenarten order by schluessel`)).rows;
export const artLesen = (db, schluessel) => eine(db, `select ${ART} from gebuehrenarten where schluessel = $1`, [schluessel]);
export const artSperren = (db, schluessel) => eine(db, `select ${ART} from gebuehrenarten where schluessel = $1 for update`, [schluessel]);
export const artAendern = (db, a) => db.query(
  `update gebuehrenarten set setzende_ebene = $2, entscheidungsebene = $3, standard_zahler = $4, standard_empfaenger = $5, geaendert_am = $7, geaendert_von = $6 where schluessel = $1`,
  [a.schluessel, a.setzende_ebene, a.entscheidungsebene, a.standard_zahler, a.standard_empfaenger, a.von, a.jetzt]);

// ---- Regeln ----
const REGEL = 'r.id, r.art, r.setzer_verband_id, r.setzer_verein_id, r.ebene, r.preis_cent, r.modul, r.ziel_stufe, r.zahler, r.empfaenger, r.gueltig_ab::text as gueltig_ab';
export const regelAnlegen = (db, r) => eine(db,
  `insert into gebuehrenregeln (art, setzer_verband_id, setzer_verein_id, ebene, preis_cent, modul, ziel_stufe, zahler, empfaenger, gueltig_ab, festgelegt_von)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11) returning id`,
  [r.art, r.verbandId, r.vereinId, r.ebene, r.preisCent, r.modul, r.zielStufe, r.zahler, r.empfaenger, r.gueltigAb, r.von]);
export const regelLesen = (db, id) => eine(db, `select ${REGEL} from gebuehrenregeln r where r.id = $1`, [id]);
/** Verbände über einem Verband oder Verein, nächster zuerst (tiefe 0 = der Verband selbst). */
export const vorfahren = async (db, id) => (await db.query('select vorfahr_id, tiefe from verband_pfade where nachfahr_id = $1 order by tiefe, vorfahr_id', [id])).rows;
/** Alle Regeln der Art, die im Pfad des Bezugs gesetzt wurden (Verein selbst eingeschlossen), mit Abstand (0 = Verein/Verband selbst). */
export const regelnImPfad = async (db, { art, bezugId }) => (await db.query(
  `select ${REGEL}, case when r.setzer_verein_id is not null then 0 else p.tiefe end as abstand
     from gebuehrenregeln r left join verband_pfade p on p.vorfahr_id = r.setzer_verband_id and p.nachfahr_id = $2
    where r.art = $1 and (r.setzer_verein_id = $2 or p.vorfahr_id is not null) order by abstand, r.gueltig_ab, r.id`, [art, bezugId])).rows;
export const ebeneVon = async (db, verbandId) => (await eine(db, `select count(*)::int n from verband_pfade where nachfahr_id = $1 and nachfahr_art = 'verband'`, [verbandId])).n;

// ---- Forderungen ----
const FORDERUNG = `id, art, bezug_art, bezug_id, person_id, zahler_verein_id, zahler_person_id, empfaenger_verein_id, empfaenger_verband_id, bezugsverein_id,
  leistungsdatum::text as leistungsdatum, betrag_cent, modul, ziel_stufe, gutschrift_fuer_id, status, storniert_am, change_seq`;
export const forderungLesen = (db, id) => eine(db, `select ${FORDERUNG} from forderungen where id = $1`, [id]);
export const forderungSperren = (db, id) => eine(db, `select ${FORDERUNG} from forderungen where id = $1 for update`, [id]);
export const forderungZuBezug = (db, { bezugArt, bezugId, art, modul }) => eine(db,
  `select ${FORDERUNG} from forderungen where bezug_art = $1 and bezug_id = $2 and art = $3 and coalesce(modul, '') = coalesce($4, '') and gutschrift_fuer_id is null and status <> 'storniert'`,
  [bezugArt, bezugId, art, modul]);
export const forderungAnlegen = (db, f) => eine(db,
  `insert into forderungen (art, bezug_art, bezug_id, person_id, zahler_verein_id, zahler_person_id, empfaenger_verein_id, empfaenger_verband_id, bezugsverein_id,
                            leistungsdatum, betrag_cent, modul, ziel_stufe, gutschrift_fuer_id, status)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11,$12,$13,$14,$15) returning id`,
  [f.art, f.bezugArt, f.bezugId, f.personId, f.zahlerVereinId, f.zahlerPersonId, f.empfaengerVereinId, f.empfaengerVerbandId, f.bezugsvereinId, f.leistungsdatum, f.betragCent, f.modul, f.zielStufe, f.gutschriftFuerId, f.status]);
export const statusSetzen = (db, { id, status, betragCent, jetzt }) => db.query(
  `update forderungen set status = $2, betrag_cent = coalesce($3, betrag_cent), storniert_am = case when $2 = 'storniert' then $4::timestamptz else storniert_am end where id = $1`, [id, status, betragCent ?? null, jetzt]);
export const verlaufAnlegen = (db, v) => db.query(
  'insert into forderung_verlauf (forderung_id, von_status, nach_status, grund, benutzer_id, zeitpunkt) values ($1,$2,$3,$4,$5,$6)', [v.id, v.von, v.nach, v.grund, v.benutzerId, v.jetzt]);
export const verlaufLesen = async (db, id) => (await db.query('select von_status, nach_status, grund, benutzer_id, zeitpunkt from forderung_verlauf where forderung_id = $1 order by id', [id])).rows;
export const forderungenDesVereins = async (db, { vereinId, status }) => (await db.query(
  `select ${FORDERUNG} from forderungen where empfaenger_verein_id = $1 and ($2::text is null or status = $2) order by erstellt_am, id`, [vereinId, status])).rows;
export const forderungenZuBezug = async (db, { bezugArt, bezugIds }) => (await db.query(
  `select id, status from forderungen where bezug_art = $1 and bezug_id = any($2::uuid[]) and gutschrift_fuer_id is null and status <> 'storniert' order by id for update`, [bezugArt, bezugIds])).rows;
export const zurueckgestellte = async (db) => (await db.query(`select ${FORDERUNG} from forderungen where status = 'zurueckgestellt' order by erstellt_am, id`)).rows;

// ---- Konten, Mandate, Zahlungsweise (Epic 10) ----
const KONTO = 'k.id, k.person_id, k.verein_id, k.verband_id, k.kontoinhaber, k.iban_maske, k.bic, k.erstellt_am';
export const kontoAnlegen = (db, k) => eine(db,
  `insert into konten (person_id, verein_id, verband_id, kontoinhaber, iban_enc, iban_hash, iban_maske, bic) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
  [k.personId, k.vereinId, k.verbandId, k.kontoinhaber, k.ibanEnc, k.ibanHash, k.maske, k.bic]);
export const kontoLesen = (db, id) => eine(db, `select ${KONTO} from konten k where k.id = $1 and k.geloescht_am is null`, [id]);
export const kontoSperren = (db, id) => eine(db, `select ${KONTO} from konten k where k.id = $1 and k.geloescht_am is null for update`, [id]);
export const kontoIban = (db, id) => eine(db, 'select iban_enc, kontoinhaber, bic from konten where id = $1', [id]);
export const kontenVon = async (db, { personId, vereinId, verbandId }) => (await db.query(
  `select ${KONTO} from konten k where k.geloescht_am is null and (($1::uuid is not null and k.person_id = $1) or ($2::uuid is not null and k.verein_id = $2) or ($3::uuid is not null and k.verband_id = $3)) order by k.erstellt_am, k.id`, [personId, vereinId, verbandId])).rows;
export const kontoLoeschen = (db, { id, jetzt }) => db.query('update konten set geloescht_am = $2 where id = $1', [id, jetzt]);
export const aktiveMandateZuKonto = async (db, kontoId) => (await eine(db, `select count(*)::int n from mandate where konto_id = $1 and status in ('aktiv', 'bankbestaetigung_ausstehend')`, [kontoId])).n;

const MANDAT = `m.id, m.konto_id, m.glaeubiger_verband_id, m.glaeubiger_verein_id, m.referenz, m.art, m.status, m.quelle, m.text_version, m.erteilt_von, m.erteilt_am, m.widerrufen_am, m.zuletzt_genutzt_am, k.person_id as konto_person_id, k.verein_id as konto_verein_id, k.verband_id as konto_verband_id, k.iban_maske, k.kontoinhaber`;
export const mandatAnlegen = (db, m) => eine(db,
  `insert into mandate (konto_id, glaeubiger_verband_id, glaeubiger_verein_id, referenz, art, status, quelle, text_version, text_volltext, haekchen, erteilt_von, erteilt_am)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning id`,
  [m.kontoId, m.verbandId, m.vereinId, m.referenz, m.art, m.status, m.quelle, m.textVersion, m.textVolltext, m.haekchen, m.von, m.jetzt]);
export const mandatLesen = (db, id) => eine(db, `select ${MANDAT} from mandate m join konten k on k.id = m.konto_id where m.id = $1`, [id]);
export const mandatSperren = (db, id) => eine(db, `select ${MANDAT} from mandate m join konten k on k.id = m.konto_id where m.id = $1 for update of m`, [id]);
export const mandateSichtbar = async (db, { personId, glaeubigerVerbandId, glaeubigerVereinId }) => (await db.query(
  `select ${MANDAT} from mandate m join konten k on k.id = m.konto_id
    where ($1::uuid is not null and k.person_id = $1) or ($2::uuid is not null and m.glaeubiger_verband_id = $2) or ($3::uuid is not null and m.glaeubiger_verein_id = $3) order by m.erteilt_am, m.id`,
  [personId, glaeubigerVerbandId, glaeubigerVereinId])).rows;
export const mandatWiderrufen = (db, { id, status, jetzt, bis }) => db.query('update mandate set status = $2, widerrufen_am = $3, aufbewahren_bis = $4::date where id = $1', [id, status, jetzt, bis]);
export const mandatBankbestaetigt = (db, id) => db.query(`update mandate set status = 'aktiv' where id = $1 and status = 'bankbestaetigung_ausstehend'`, [id]);
export const mandatGenutzt = (db, { id, jetzt }) => db.query('update mandate set zuletzt_genutzt_am = $2, vorwarnung_am = null where id = $1', [id, jetzt]);
export const forderungenAufUeberweisung = async (db, mandatId) => (await db.query(
  `update forderungen set zahlungsweise = 'ueberweisung', mandat_id = null where mandat_id = $1 and rechnungslauf_id is null and status in ('offen', 'zurueckgestellt')`, [mandatId])).rowCount;
export const glaeubigerLesen = (db, verbandId) => eine(db, 'select verband_id, glaeubiger_id, konto_id from glaeubiger where verband_id = $1', [verbandId]);
export const glaeubigerSetzen = (db, g) => db.query(
  'insert into glaeubiger (verband_id, glaeubiger_id, konto_id) values ($1,$2,$3) on conflict (verband_id) do update set glaeubiger_id = excluded.glaeubiger_id, konto_id = excluded.konto_id', [g.verbandId, g.glaeubigerId, g.kontoId]);
export const aktivesMandat = (db, { kontoId, verbandId, vereinId }) => eine(db,
  `select id, art, status from mandate where konto_id = $1 and status in ('aktiv', 'bankbestaetigung_ausstehend') and coalesce(glaeubiger_verband_id, glaeubiger_verein_id) = coalesce($2::uuid, $3::uuid)`, [kontoId, verbandId, vereinId]);
export const mandatDesPayers = (db, { personId, vereinId, verbandId }) => eine(db,
  `select m.id, m.art, m.status, m.referenz, k.id as konto_id from mandate m join konten k on k.id = m.konto_id
    where m.glaeubiger_verband_id = $3 and m.status = 'aktiv' and ((k.person_id = $1 and $1 is not null) or (k.verein_id = $2 and $2 is not null)) order by m.erteilt_am desc limit 1`, [personId, vereinId, verbandId]);

// Zahlungsweise des Vereins gegenüber seinem Landesverband
export const zahlungsweiseSetzen = (db, z) => db.query(
  `insert into verein_zahlungsweise (verein_id, verband_id, art, mandat_id, gueltig_ab, geaendert_von, grund) values ($1,$2,$3,$4,$5::date,$6,$7)
   on conflict (verein_id, verband_id, gueltig_ab) do update set art = excluded.art, mandat_id = excluded.mandat_id, geaendert_von = excluded.geaendert_von, grund = excluded.grund`,
  [z.vereinId, z.verbandId, z.art, z.mandatId, z.gueltigAb, z.von, z.grund]);
export const zahlungsweiseGueltig = (db, { vereinId, verbandId, monat }) => eine(db,
  `select art, mandat_id, gueltig_ab::text as gueltig_ab from verein_zahlungsweise where verein_id = $1 and verband_id = $2 and gueltig_ab <= $3::date order by gueltig_ab desc limit 1`, [vereinId, verbandId, monat]);
export const zahlungsweisenLesen = async (db, { vereinId, verbandId }) => (await db.query(
  `select art, mandat_id, gueltig_ab::text as gueltig_ab, geaendert_von, grund from verein_zahlungsweise where verein_id = $1 and verband_id = $2 order by gueltig_ab desc`, [vereinId, verbandId])).rows;
export const landesverbandVon = async (db, vereinId) => (await db.query('select vorfahr_id, tiefe from verband_pfade where nachfahr_id = $1 order by tiefe, vorfahr_id', [vereinId])).rows;
export const personBuergerlich = async (db, personId) => (await eine(db, 'select person_geburtsdatum($1)::text as g, person_email($1) as email, person_benutzer($1) as benutzer', [personId]));
