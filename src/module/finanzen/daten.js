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
