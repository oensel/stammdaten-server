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
  leistungsdatum::text as leistungsdatum, betrag_cent, modul, ziel_stufe, gutschrift_fuer_id, status, storniert_am, aenderungs_nr`;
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
  `insert into konten (person_id, verein_id, verband_id, kontoinhaber, iban_verschluesselt, iban_hash, iban_maske, bic) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
  [k.personId, k.vereinId, k.verbandId, k.kontoinhaber, k.ibanEnc, k.ibanHash, k.maske, k.bic]);
export const kontoLesen = (db, id) => eine(db, `select ${KONTO} from konten k where k.id = $1 and k.geloescht_am is null`, [id]);
export const kontoSperren = (db, id) => eine(db, `select ${KONTO} from konten k where k.id = $1 and k.geloescht_am is null for update`, [id]);
export const kontoIban = (db, id) => eine(db, 'select iban_verschluesselt, kontoinhaber, bic from konten where id = $1', [id]);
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

// ---- Abrechnung und Rechnungslauf (Epic 10) ----
export const positionenFuerAbrechnung = async (db, { vor }) => (await db.query(
  `select id, zahler_verein_id, empfaenger_verband_id, betrag_cent, art, leistungsdatum::text as leistungsdatum, referenz from forderungen
    where zahler_verein_id is not null and empfaenger_verband_id is not null and status = 'offen' and abrechnung_id is null and rechnungslauf_id is null
      and leistungsdatum < $1::date and betrag_cent is not null order by zahler_verein_id, empfaenger_verband_id, leistungsdatum, id`, [vor])).rows;
export const abrechnungLesen = (db, { vereinId, verbandId, monat }) => eine(db, 'select id, betrag_cent, status from abrechnungen where verein_id = $1 and verband_id = $2 and monat = $3::date', [vereinId, verbandId, monat]);
export const vortragVon = async (db, { vereinId, verbandId, monat }) => (await eine(db,
  `select coalesce((select betrag_cent from abrechnungen where verein_id = $1 and verband_id = $2 and monat = ($3::date - interval '1 month')::date and betrag_cent < 0 and status <> 'storniert'), 0) as v`, [vereinId, verbandId, monat])).v;
export const abrechnungAnlegen = (db, a) => eine(db,
  `insert into abrechnungen (verein_id, verband_id, monat, betrag_cent, vortrag_cent, zahlungsweise, faellig_am, beleg_csv, sepa_datei, aufbewahren_bis) values ($1,$2,$3::date,$4,$5,$6,$7::date,$8,$9,$10::date) returning id`,
  [a.vereinId, a.verbandId, a.monat, a.betragCent, a.vortragCent, a.zahlungsweise, a.faelligAm, a.belegCsv, a.sepaDatei, a.aufbewahrenBis]);
export const positionenZuordnen = (db, { ids, abrechnungId, zahlungsweise }) => db.query(
  `update forderungen set abrechnung_id = $2, status = 'abgerechnet', zahlungsweise = $3 where id = any($1::uuid[])`, [ids, abrechnungId, zahlungsweise]);
export const abrechnungSperren = (db, id) => eine(db, 'select id, verein_id, verband_id, monat::text as monat, betrag_cent, vortrag_cent, zahlungsweise, status, faellig_am::text as faellig_am from abrechnungen where id = $1 for update', [id]);
export const abrechnungStatus = (db, { id, status, faelligAm, zahlungsweise }) => db.query(
  'update abrechnungen set status = $2, faellig_am = coalesce($3::date, faellig_am), zahlungsweise = coalesce($4, zahlungsweise) where id = $1', [id, status, faelligAm ?? null, zahlungsweise ?? null]);
export const abrechnungPositionenFrei = (db, id) => db.query(`update forderungen set abrechnung_id = null, status = 'offen', zahlungsweise = null where abrechnung_id = $1`, [id]);
export const abrechnungenLesen = async (db, { verbandId, status }) => (await db.query(
  `select id, verein_id, verband_id, monat::text as monat, betrag_cent, vortrag_cent, zahlungsweise, status, faellig_am::text as faellig_am, beleg_csv from abrechnungen where verband_id = $1 and ($2::text is null or status = $2) order by monat, verein_id`, [verbandId, status])).rows;
export const abrechnungBeleg = (db, id) => eine(db, 'select beleg_csv, sepa_datei, verband_id from abrechnungen where id = $1', [id]);
export const positionenDerAbrechnung = async (db, id) => (await db.query('select id, art, leistungsdatum::text as leistungsdatum, betrag_cent, referenz from forderungen where abrechnung_id = $1 order by leistungsdatum, id', [id])).rows;
export const vereinKonto = (db, { vereinId }) => eine(db, 'select id, iban_verschluesselt, kontoinhaber from konten where verein_id = $1 and geloescht_am is null order by erstellt_am limit 1', [vereinId]);
export const verbandKonto = (db, verbandId) => eine(db, 'select k.id, k.iban_verschluesselt, k.kontoinhaber, g.glaeubiger_id from glaeubiger g join konten k on k.id = g.konto_id where g.verband_id = $1', [verbandId]);
export const mandatMitKonto = (db, id) => eine(db, 'select m.id, m.referenz, m.erteilt_am::date::text as unterschrieben, k.iban_verschluesselt, k.kontoinhaber from mandate m join konten k on k.id = m.konto_id where m.id = $1', [id]);
export const zahlungsweiseSystem = (db, z) => db.query(
  `insert into verein_zahlungsweise (verein_id, verband_id, art, mandat_id, gueltig_ab, geaendert_von, grund) values ($1,$2,'ueberweisung',null,$3::date,null,'Rücklastschrift')
   on conflict (verein_id, verband_id, gueltig_ab) do update set art = 'ueberweisung', mandat_id = null, geaendert_von = null, grund = 'Rücklastschrift'`, [z.vereinId, z.verbandId, z.gueltigAb]);

// Rechnungslauf
export const laufSperre = async (db, verbandId) => (await eine(db, `select pg_try_advisory_xact_lock(hashtextextended('rechnungslauf:' || $1::text, 0)) as ok`, [verbandId])).ok;
export const personenforderungenOffen = async (db, verbandId) => (await db.query(
  `select id, zahler_person_id, zahlungspflichtiger_person_id, betrag_cent, art, referenz, leistungsdatum::text as leistungsdatum from forderungen
    where empfaenger_verband_id = $1 and zahler_person_id is not null and status = 'offen' and rechnungslauf_id is null and abrechnung_id is null and betrag_cent > 0 order by leistungsdatum, id`, [verbandId])).rows;
export const laufAnlegen = (db, { verbandId, von, einzugAm }) => eine(db, 'insert into rechnungslaeufe (verband_id, gestartet_von, einzug_am) values ($1,$2,$3::date) returning id', [verbandId, von, einzugAm]);
export const laufDateien = (db, { id, dateien, fehlerliste }) => db.query('update rechnungslaeufe set dateien = $2::jsonb, fehlerliste = $3::jsonb where id = $1', [id, JSON.stringify(dateien), JSON.stringify(fehlerliste)]);
export const laufSperren = (db, id) => eine(db, 'select id, verband_id, status, einzug_am::text as einzug_am, dateien, fehlerliste from rechnungslaeufe where id = $1 for update', [id]);
export const laufLesen = (db, id) => eine(db, 'select id, verband_id, status, einzug_am::text as einzug_am, dateien, fehlerliste, erstellt_am, eingereicht_am from rechnungslaeufe where id = $1', [id]);
export const laufStatus = (db, { id, status, jetzt }) => db.query('update rechnungslaeufe set status = $2, eingereicht_am = case when $2 = \'eingereicht\' then $3::timestamptz else eingereicht_am end where id = $1', [id, status, jetzt]);
export const forderungenInLauf = (db, { ids, laufId, zahlungsweise, mandatId, faelligAm }) => db.query(
  `update forderungen set rechnungslauf_id = $2, status = 'abgerechnet', zahlungsweise = $3, mandat_id = $4, faellig_am = $5::date where id = any($1::uuid[])`, [ids, laufId, zahlungsweise, mandatId, faelligAm]);
export const laufForderungen = async (db, laufId) => (await db.query('select id, zahler_person_id, betrag_cent, referenz, zahlungsweise, mandat_id from forderungen where rechnungslauf_id = $1 order by id', [laufId])).rows;
export const laufFreigeben = (db, laufId) => db.query(`update forderungen set rechnungslauf_id = null, status = 'offen', zahlungsweise = null, mandat_id = null, faellig_am = null where rechnungslauf_id = $1`, [laufId]);
export const forderungAufUeberweisung = (db, id) => db.query(`update forderungen set zahlungsweise = 'ueberweisung', mandat_id = null where id = $1`, [id]);
export const forderungRuecklastschrift = (db, id) => eine(db,
  `update forderungen set status = 'offen', rechnungslauf_id = null, zahlungsweise = 'ueberweisung', mandat_id = null, faellig_am = null where id = $1 and rechnungslauf_id is not null and status in ('abgerechnet', 'eingezogen', 'bezahlt') returning id`, [id]);
export const forderungMitLauf = (db, id) => eine(db, 'select f.id, f.empfaenger_verband_id, f.rechnungslauf_id, l.status as lauf_status from forderungen f left join rechnungslaeufe l on l.id = f.rechnungslauf_id where f.id = $1 for update of f', [id]);
export const mandatGueltig = async (db, id) => !!(await eine(db, `select 1 as x from mandate where id = $1 and status = 'aktiv'`, [id]));

// Mahnung (eine Zahlungserinnerung, keine weitere Stufe)
export const zuMahnen = async (db, { vor }) => (await db.query(
  `select id, zahler_person_id, betrag_cent, empfaenger_verband_id, referenz, coalesce(faellig_am, leistungsdatum)::text as faellig from forderungen
    where status in ('offen', 'abgerechnet') and mahnstufe = 0 and zahler_person_id is not null and betrag_cent > 0 and coalesce(faellig_am, leistungsdatum) <= $1::date order by id`, [vor])).rows;
export const gemahnt = (db, { id, tag }) => db.query('update forderungen set mahnstufe = 1, gemahnt_am = $2::date where id = $1 and mahnstufe = 0', [id, tag]);
export const gemahnteForderungen = async (db, verbandId) => (await db.query(
  `select id, referenz, zahler_person_id, betrag_cent, mahnstufe, gemahnt_am::text as gemahnt_am, leistungsdatum::text as leistungsdatum from forderungen where empfaenger_verband_id = $1 and mahnstufe > 0 and status in ('offen', 'abgerechnet') order by gemahnt_am, id`, [verbandId])).rows;

// Mandate: Verfall und Aufbewahrung
export const mandateZumVerfall = async (db) => (await db.query(
  `select m.id, m.vorwarnung_am, coalesce(m.zuletzt_genutzt_am, m.erteilt_am) as seit, k.person_id from mandate m join konten k on k.id = m.konto_id where m.status = 'aktiv'`)).rows;
export const mandatVorwarnung = (db, { id, jetzt }) => db.query('update mandate set vorwarnung_am = $2 where id = $1', [id, jetzt]);
export const mandateAbgelaufen = async (db, tag) => (await db.query(
  `select m.id from mandate m where m.status in ('widerrufen', 'verfallen') and m.aufbewahren_bis < $1::date and not exists (select 1 from forderungen f where f.mandat_id = m.id) and not exists (select 1 from verein_zahlungsweise z where z.mandat_id = m.id)`, [tag])).rows;
export const mandatLoeschen = (db, id) => db.query('delete from mandate where id = $1', [id]);
export const personBenutzer = async (db, personId) => (await eine(db, 'select person_benutzer($1) as b', [personId])).b;

// FinTS-Umsätze
export const umsatzAnlegen = (db, u) => eine(db,
  `insert into bank_umsaetze (verband_id, bank_referenz, betrag_cent, buchungsdatum, verwendungszweck, status, forderung_id) values ($1,$2,$3,$4::date,$5,$6,$7) on conflict (verband_id, bank_referenz) do nothing returning id`,
  [u.verbandId, u.bankReferenz, u.betragCent, u.datum, u.zweck, u.status, u.forderungId]);
export const forderungZuReferenz = (db, referenz) => eine(db, 'select id, status, empfaenger_verband_id from forderungen where referenz = $1 for update', [referenz]);
export const forderungBezahlt = (db, id) => db.query(`update forderungen set status = 'bezahlt' where id = $1 and status in ('offen', 'abgerechnet', 'eingezogen')`, [id]);
export const forderungZurueckgebucht = (db, id) => db.query(`update forderungen set status = 'zurueckgebucht' where id = $1`, [id]);
export const klaerliste = async (db, verbandId) => (await db.query(`select id, bank_referenz, betrag_cent, buchungsdatum::text as buchungsdatum, verwendungszweck from bank_umsaetze where verband_id = $1 and status = 'klaerung' order by buchungsdatum, id`, [verbandId])).rows;

// ---- Finanz-Migration (Story 10.8) ----
export const dachverband = async (db) => (await eine(db, `select vorfahr_id as id from verband_pfade group by vorfahr_id order by count(*) desc, vorfahr_id limit 1`))?.id ?? null;
export const regelFallsNeu = async (db, r) => (await db.query(
  `insert into gebuehrenregeln (art, setzer_verband_id, ebene, preis_cent, modul, ziel_stufe, zahler, empfaenger, gueltig_ab)
   select $1, $2, 1, $3, $4, $5, coalesce($6, a.standard_zahler), coalesce($7, a.standard_empfaenger), $8::date from gebuehrenarten a where a.schluessel = $1
   on conflict (coalesce(setzer_verband_id, setzer_verein_id), art, coalesce(modul, ''), coalesce(ziel_stufe, 0), gueltig_ab) do nothing`,
  [r.art, r.verbandId, r.preisCent, r.modul, r.zielStufe, r.zahler, r.empfaenger, r.gueltigAb])).rowCount === 1;
export const kontoZuHash = (db, { personId, vereinId, ibanHash }) => eine(db, 'select id from konten where geloescht_am is null and iban_hash = $3 and coalesce(person_id, verein_id) = coalesce($1::uuid, $2::uuid)', [personId, vereinId, ibanHash]);
export const mandatMigrieren = async (db, m) => (await db.query(
  `insert into mandate (konto_id, glaeubiger_verband_id, glaeubiger_verein_id, referenz, art, status, quelle, erteilt_am)
   values ($1,$2,$3,$4,$5,'aktiv','migration',$6) on conflict (referenz) do nothing`, [m.kontoId, m.verbandId, m.vereinId, m.referenz, m.art, m.erteiltAm])).rowCount === 1;
export const mandatNachReferenz = (db, referenz) => eine(db, 'select id from mandate where referenz = $1', [referenz]);
export const zahlungsweiseErste = async (db, z) => (await db.query(
  `insert into verein_zahlungsweise (verein_id, verband_id, art, mandat_id, gueltig_ab, geaendert_von, grund) values ($1,$2,$3,$4,$5::date,null,'Migration') on conflict (verein_id, verband_id, gueltig_ab) do nothing`,
  [z.vereinId, z.verbandId, z.art, z.mandatId, z.gueltigAb])).rowCount === 1;

// ---- Eltern zahlen für ihr Kind (Story 10.2) ----
export const zahlungspflichtigeSetzen = async (db, { zahlerPersonId, zahlungspflichtigerId }) => (await db.query(
  `update forderungen set zahlungspflichtiger_person_id = $2 where zahler_person_id = $1 and status in ('offen', 'zurueckgestellt') and rechnungslauf_id is null and abrechnung_id is null`, [zahlerPersonId, zahlungspflichtigerId])).rowCount;
export const benutzerHatZugriff = async (db, { benutzerId, personId }) => (await eine(db, 'select benutzer_hat_zugriff($1, $2) as z', [benutzerId, personId])).z;
export const elternForderungen = async (db) => (await db.query(
  `select id, zahler_person_id, zahlungspflichtiger_person_id, rechnungslauf_id from forderungen where zahlungspflichtiger_person_id is not null and status in ('offen', 'abgerechnet', 'zurueckgestellt') order by id`)).rows;
export const elternZahlungEnde = (db, id) => db.query(
  `update forderungen set zahlungspflichtiger_person_id = null, zahlungsweise = case when rechnungslauf_id is null then 'ueberweisung' else zahlungsweise end, mandat_id = case when rechnungslauf_id is null then null else mandat_id end where id = $1`, [id]);

export const anzahlZuBezug = async (db, { bezugArt, bezugId, art }) => (await eine(db, 'select count(*)::int as n from forderungen where bezug_art = $1 and bezug_id = $2 and art = $3', [bezugArt, bezugId, art])).n;
export const forderungenAktivZuBezug = async (db, { bezugArt, bezugId }) => (await db.query(
  `select ${FORDERUNG} from forderungen where bezug_art = $1 and bezug_id = $2 and gutschrift_fuer_id is null and status <> 'storniert' order by erstellt_am, id`, [bezugArt, bezugId])).rows;

// ---- Super-Admin-Konsole ----
export const offeneForderungenSumme = async (db) => (await eine(db, `select count(*)::int as anzahl, coalesce(sum(betrag_cent), 0)::int as summe_cent from forderungen where status in ('offen', 'abgerechnet')`));

// ---- Preise der Plattformnutzung je Anwendung (Super-Admin-Konsole) ----
const PREIS = 'id, anwendung, preis_cent, gueltig_ab::text as gueltig_ab, festgelegt_am';
export const anwendungspreiseLesen = async (db) => (await db.query(`select ${PREIS} from anwendungspreise order by anwendung, gueltig_ab desc`)).rows;
export const anwendungspreiseZum = async (db, datum) => (await db.query(
  'select distinct on (anwendung) anwendung, preis_cent from anwendungspreise where gueltig_ab <= $1 order by anwendung, gueltig_ab desc', [datum])).rows;
export const anwendungspreisSetzen = (db, p) => eine(db,
  `insert into anwendungspreise (anwendung, preis_cent, gueltig_ab, festgelegt_von, festgelegt_am) values ($1, $2, $3, $4, $5)
   on conflict (anwendung, gueltig_ab) do update set preis_cent = excluded.preis_cent, festgelegt_von = excluded.festgelegt_von, festgelegt_am = excluded.festgelegt_am
   returning ${PREIS}`, [p.anwendung, p.preis_cent, p.gueltig_ab, p.von, p.jetzt]);
export const anwendungspreisLesen = (db, id) => eine(db, `select ${PREIS} from anwendungspreise where id = $1`, [id]);
export const anwendungspreisLoeschen = (db, id) => eine(db, `delete from anwendungspreise where id = $1 returning ${PREIS}`, [id]);

// ---- Turniere & Events: Preise je Stufe (Super-Admin-Konsole) und abgerechnete Turniere ----
const TURNIERPREIS = `id, stufe, gueltig_ab::text as gueltig_ab, grund_cent, je_teilnehmer_cent, max_teilnehmer, deckel_turnier_cent, rabatt_ab_turnier,
  rabatt_prozent, deckel_jahr_cent, festgelegt_am`;
const TP_FELDER = ['grund_cent', 'je_teilnehmer_cent', 'max_teilnehmer', 'deckel_turnier_cent', 'rabatt_ab_turnier', 'rabatt_prozent', 'deckel_jahr_cent'];
export const turnierpreiseLesen = async (db) => (await db.query(
  `select ${TURNIERPREIS} from turnierpreise order by array_position(array['randori','dojo','shiai','arena'], stufe), gueltig_ab desc`)).rows;
export const turnierpreisZum = (db, { stufe, datum }) => eine(db,
  `select ${TURNIERPREIS} from turnierpreise where stufe = $1 and gueltig_ab <= $2 order by gueltig_ab desc limit 1`, [stufe, datum]);
export const turnierpreisSetzen = (db, p) => eine(db,
  `insert into turnierpreise (stufe, gueltig_ab, ${TP_FELDER.join(', ')}, festgelegt_von, festgelegt_am) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
   on conflict (stufe, gueltig_ab) do update set ${TP_FELDER.map((f) => `${f} = excluded.${f}`).join(', ')}, festgelegt_von = excluded.festgelegt_von, festgelegt_am = excluded.festgelegt_am
   returning ${TURNIERPREIS}`, [p.stufe, p.gueltig_ab, ...TP_FELDER.map((f) => p[f] ?? null), p.von, p.jetzt]);
export const turnierpreisLoeschen = (db, id) => eine(db, `delete from turnierpreise where id = $1 returning ${TURNIERPREIS}`, [id]);

const TURNIER_ABR = 'id, anwendung, turnier_ref, bezeichnung, verein_id, turniertag::text as turniertag, stufe, teilnehmer, roh_cent, betrag_cent, forderung_id';
export const turnierAbrechnungLesen = (db, { anwendung, turnierRef }) => eine(db,
  `select ${TURNIER_ABR} from turnier_abrechnungen where anwendung = $1 and turnier_ref = $2`, [anwendung, turnierRef]);
/** Sperrt die Abrechnungen des Vereins (Advisory-Lock je Verein): Rabatt und Jahresdeckel zählen sonst doppelt. */
export const turnierAbrechnungenSperren = (db, vereinId) => db.query(`select pg_advisory_xact_lock(hashtext('turnier_abrechnung:' || $1))`, [vereinId]);
/** Bisher im Kalenderjahr: Zahl der kostenpflichtigen Turniere (roh_cent > 0) und Summe der Beträge. */
export const turnierJahresstand = (db, { vereinId, jahr }) => eine(db,
  `select count(*) filter (where roh_cent > 0)::int as kostenpflichtig, coalesce(sum(betrag_cent), 0)::int as summe_cent
     from turnier_abrechnungen where verein_id = $1 and turniertag >= make_date($2, 1, 1) and turniertag < make_date($2 + 1, 1, 1)`, [vereinId, jahr]);
export const turnierAbrechnungAnlegen = (db, a) => eine(db,
  `insert into turnier_abrechnungen (anwendung, turnier_ref, bezeichnung, verein_id, turniertag, stufe, teilnehmer, roh_cent, betrag_cent, forderung_id)
   values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning ${TURNIER_ABR}`,
  [a.anwendung, a.turnierRef, a.bezeichnung, a.vereinId, a.turniertag, a.stufe, a.teilnehmer, a.rohCent, a.betragCent, a.forderungId]);
