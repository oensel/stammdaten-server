const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

// ---- Schlüssel ----
export const schluesselAktiv = (db) => eine(db, `select kid, oeffentlich, privat_verschluesselt, symmetrisch_verschluesselt from judopass_schluessel where status = 'aktiv'`);
export const schluesselAlle = async (db) => (await db.query('select kid, oeffentlich, symmetrisch_verschluesselt, status, erstellt_am from judopass_schluessel order by erstellt_am, kid')).rows;
export const schluesselAnlegen = (db, s) => db.query('insert into judopass_schluessel (kid, oeffentlich, privat_verschluesselt, symmetrisch_verschluesselt) values ($1,$2,$3,$4)', [s.kid, s.oeffentlich, s.privatEnc, s.symEnc]);
export const schluesselRotieren = (db) => db.query(`update judopass_schluessel set status = 'rotiert' where status = 'aktiv'`);
export const schluesselAnzahl = async (db) => (await eine(db, 'select count(*)::int n from judopass_schluessel')).n;

// ---- Anträge ----
const ANTRAG = 'a.id, a.person_id, a.verein_id, a.art, a.status, a.daten, a.stand, a.jahr, a.grund, a.gestellt_von, a.entschieden_am, a.erstellt_am, a.aenderungs_nr';
export const antragAnlegen = (db, a) => eine(db,
  'insert into judopass_antraege (person_id, verein_id, art, daten, stand, jahr, gestellt_von) values ($1,$2,$3,$4,$5,$6,$7) returning id', [a.personId, a.vereinId, a.art, JSON.stringify(a.daten), a.stand, a.jahr, a.von]);
export const antragLesen = (db, id) => eine(db, `select ${ANTRAG} from judopass_antraege a where a.id = $1`, [id]);
export const antragSperren = (db, id) => eine(db, `select ${ANTRAG} from judopass_antraege a where a.id = $1 for update`, [id]);
export const antragEntscheiden = (db, { id, status, grund, von, jetzt }) => db.query('update judopass_antraege set status = $2, grund = $3, entschieden_von = $4, entschieden_am = $5 where id = $1', [id, status, grund, von, jetzt]);
export const antraegeDesVereins = async (db, { vereinId, status }) => (await db.query(`select ${ANTRAG} from judopass_antraege a where a.verein_id = $1 and ($2::text is null or a.status = $2) order by a.erstellt_am, a.id`, [vereinId, status])).rows;
/** Eingangsbox: Anträge der Vereine unter dem Landesverband; folgt damit jedem Verbandswechsel eines Vereins. */
export const antraegeImGebiet = async (db, { verbandId, status }) => (await db.query(
  `select ${ANTRAG} from judopass_antraege a where exists (select 1 from verband_pfade p where p.vorfahr_id = $1 and p.nachfahr_id = a.verein_id) and ($2::text is null or a.status = $2) order by a.erstellt_am, a.id`, [verbandId, status])).rows;
export const verbandImPfad = async (db, { verbandId, vereinId }) => !!(await eine(db, 'select 1 as x from verband_pfade where vorfahr_id = $1 and nachfahr_id = $2', [verbandId, vereinId]));
export const antraegeUmziehen = async (db, { personId, nachVerein }) => (await db.query(`update judopass_antraege set verein_id = $2 where person_id = $1 and status = 'offen'`, [personId, nachVerein])).rowCount;
export const antraegeUmhaengen = (db, { von, nach }) => db.query('update judopass_antraege set person_id = $2 where person_id = $1', [von, nach]);

// ---- Personendaten (nur über Funktionen des Moduls personen) ----
export const passdaten = async (db, personId) => (await eine(db, 'select person_passdaten($1) as d', [personId])).d;
export const passdatenSetzen = (db, { personId, daten, von }) => db.query('select person_passdaten_setzen($1, $2::jsonb, $3)', [personId, JSON.stringify(daten), von]);
export const heimatverein = async (db, personId) => (await eine(db, 'select person_heimatverein($1) as v', [personId])).v;
export const personenImVerein = async (db, { personIds, vereinId }) => (await db.query('select personen_im_verein($1::uuid[], $2) as p', [personIds, vereinId])).rows.map((r) => r.p);

// ---- Codes und Sperrliste ----
export const codeAnlegen = (db, c) => eine(db, 'insert into judopass_codes (lizenz_id, kid, code) values ($1,$2,$3) returning id', [c.lizenzId, c.kid, c.code]);
export const codeAktuell = (db, lizenzId) => eine(db, `select id, kid, code, erzeugt_am from judopass_codes where lizenz_id = $1 and status = 'aktuell'`, [lizenzId]);
export const codeBeenden = (db, { lizenzId, status, jetzt }) => db.query(`update judopass_codes set status = $2, ungueltig_seit = $3 where lizenz_id = $1 and status = 'aktuell'`, [lizenzId, status, jetzt]);
export const codesWiderrufen = (db, { lizenzId, jetzt }) => db.query(`update judopass_codes set status = 'widerrufen', ungueltig_seit = $2 where lizenz_id = $1 and status in ('aktuell', 'ausgesetzt')`, [lizenzId, jetzt]);
export const sperrliste = async (db) => (await db.query(`select id, lizenz_id, kid, status as grund, ungueltig_seit as seit, md5(code) as pruefsumme from judopass_codes where status <> 'aktuell' order by ungueltig_seit, id`)).rows;
export const codeHistorie = async (db, lizenzId) => (await db.query('select id, kid, status, erzeugt_am, ungueltig_seit from judopass_codes where lizenz_id = $1 order by erzeugt_am, id', [lizenzId])).rows;

// ---- Jahressichtmarken ----
export const sichtmarkeBuchen = (db, { lizenzId, jahr, vorher }) => eine(db,
  `insert into judopass_sichtmarken (lizenz_id, jahr, gueltig_bis_vorher) values ($1,$2,$3::date) on conflict (lizenz_id, jahr) do nothing returning id`, [lizenzId, jahr, vorher]);
export const sichtmarkeLesen = (db, { lizenzId, jahr }) => eine(db, 'select id, lizenz_id, jahr, status, gueltig_bis_vorher::text as gueltig_bis_vorher from judopass_sichtmarken where lizenz_id = $1 and jahr = $2 for update', [lizenzId, jahr]);
export const sichtmarkenVon = async (db, lizenzId) => (await db.query('select id, jahr, status from judopass_sichtmarken where lizenz_id = $1 order by jahr', [lizenzId])).rows;
export const sichtmarkeStornieren = (db, id) => db.query(`update judopass_sichtmarken set status = 'storniert' where id = $1`, [id]);
export const sichtmarkenUmhaengen = (db, { von, nach }) => db.query('update judopass_sichtmarken set lizenz_id = $2 where lizenz_id = $1 and jahr not in (select jahr from judopass_sichtmarken where lizenz_id = $2)', [von, nach]);

export const sicherungspunkt = (db) => db.query('savepoint antrag');
export const zurueckZumSicherungspunkt = (db) => db.query('rollback to savepoint antrag');
