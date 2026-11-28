const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

const GRAD = `g.id, g.person_id, g.verein_id, g.mitglied_id, g.art, g.stufe, g.datum::text as datum, g.urkunden_nr, g.pruefer, g.ort, g.quelle, g.automatisch, g.pruefung_id,
  g.zurueckgenommen_am, g.zurueckgenommen_grund, g.change_seq,
  coalesce((select jsonb_agg(q.quelle order by q.erfasst_am) from graduierung_quellen q where q.graduierung_id = g.id), '[]'::jsonb) as quellen`;
const AKTIV = 'g.geloescht_am is null and g.zurueckgenommen_am is null';

export const gradLesen = (db, id) => eine(db, `select ${GRAD} from graduierungen g where g.id = $1`, [id]);
export const gradMitSchluessel = (db, { personId, art, stufe }) => eine(db, `select ${GRAD} from graduierungen g where g.person_id = $1 and g.art = $2 and g.stufe = $3 and ${AKTIV} for update of g`, [personId, art, stufe]);
export const gradeVon = async (db, personId) => (await db.query(`select ${GRAD} from graduierungen g where g.person_id = $1 and ${AKTIV} order by g.art desc, g.stufe`, [personId])).rows;
export const naechsteUrkunde = async (db, art) => (await eine(db, `select nextval($1::regclass) as n`, [art === 'kyu' ? 'urkunde_kyu_seq' : 'urkunde_dan_seq'])).n;
export const gradAnlegen = (db, g) => eine(db,
  `insert into graduierungen (verein_id, mitglied_id, person_id, art, stufe, datum, urkunden_nr, pruefer, ort, quelle, automatisch, pruefung_id, geaendert_von)
   values ($1,$2,$13,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12) returning id`,
  [g.vereinId, g.mitgliedId, g.art, g.stufe, g.datum, g.urkundenNr, g.pruefer, g.ort, g.quelle, g.automatisch, g.pruefungId, g.von, g.personId]);
export const quelleErgaenzen = (db, { id, quelle, datum }) => db.query('insert into graduierung_quellen (graduierung_id, quelle, datum) values ($1,$2,$3::date) on conflict do nothing', [id, quelle, datum]);
export const konfliktAnlegen = (db, k) => eine(db,
  `insert into graduierung_konflikte (graduierung_id, person_id, verein_id, art, stufe, quelle, datum_neu, erfasst_am) values ($1,$2,$3,$4,$5,$6,$7::date,$8) returning id`,
  [k.graduierungId, k.personId, k.vereinId, k.art, k.stufe, k.quelle, k.datumNeu, k.jetzt]);

// ---- Konfliktliste des Landesverbands ----
const KONFLIKT = 'k.id, k.graduierung_id, k.person_id, k.verein_id, k.art, k.stufe, k.quelle, k.datum_neu::text as datum_neu, k.erfasst_am, k.status';
export const konflikteImGebiet = async (db, { verbandId, status }) => (await db.query(
  `select ${KONFLIKT}, g.datum::text as datum_bestehend, g.quelle as quelle_bestehend
     from graduierung_konflikte k join graduierungen g on g.id = k.graduierung_id
    where exists (select 1 from verband_pfade p where p.vorfahr_id = $1 and p.nachfahr_id = k.verein_id) and ($2::text is null or k.status = $2)
    order by k.erfasst_am, k.id`, [verbandId, status])).rows;
export const konfliktSperren = (db, id) => eine(db, `select ${KONFLIKT} from graduierung_konflikte k where k.id = $1 for update`, [id]);
export const konfliktEntscheiden = (db, { id, status, jetzt, von }) => db.query('update graduierung_konflikte set status = $2, entschieden_am = $3, entschieden_von = $4 where id = $1', [id, status, jetzt, von]);
export const datumSetzen = (db, { id, datum, von }) => db.query('update graduierungen set datum = $2::date, geaendert_von = $3 where id = $1', [id, datum, von]);
export const verbandImPfad = async (db, { verbandId, vereinId }) => !!(await eine(db, 'select 1 as x from verband_pfade where vorfahr_id = $1 and nachfahr_id = $2', [verbandId, vereinId]));

// ---- Zusammenführen ----
export const aktiveVon = async (db, personId) => (await db.query(`select ${GRAD} from graduierungen g where g.person_id = $1 and ${AKTIV} order by g.id for update of g`, [personId])).rows;
export const gradLoeschen = (db, { id, jetzt, von }) => db.query('update graduierungen set geloescht_am = $2, geaendert_von = $3 where id = $1', [id, jetzt, von]);
export const quellenUebernehmen = (db, { von, nach }) => db.query(
  'insert into graduierung_quellen (graduierung_id, quelle, datum, erfasst_am) select $2, quelle, datum, erfasst_am from graduierung_quellen where graduierung_id = $1 on conflict do nothing', [von, nach]);
export const gradUmhaengen = (db, { id, nach, von }) => db.query('update graduierungen set person_id = $2, geaendert_von = $3 where id = $1', [id, nach, von]);
