const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

const ART = `a.id, a.schluessel, a.name, a.geltung, a.ausstellende_ebenen, a.standard_laufzeit_monate, a.gradart, a.einmal_je_person, a.aussetzbar, a.im_abgleich,
  a.braucht_verein, a.hat_aztec_code, a.verband_id, a.change_seq,
  coalesce((select jsonb_agg(jsonb_build_object('recht', b.recht || ':' || b.operation, 'datenfilter_id', b.datenfilter_id) order by b.recht, b.operation)
              from lizenzart_berechtigungen b where b.lizenzart_id = a.id), '[]'::jsonb) as berechtigungen`;
export const artenLesen = async (db) => (await db.query(`select ${ART} from lizenzarten a where a.geloescht_am is null order by a.name, a.id`)).rows;
export const artLesen = (db, id) => eine(db, `select ${ART} from lizenzarten a where a.id = $1 and a.geloescht_am is null`, [id]);
export const artSperren = async (db, id) => {
  if (!(await eine(db, 'select id from lizenzarten where id = $1 and geloescht_am is null for update', [id]))) return undefined;
  return artLesen(db, id);
};
export const artLesenNachSchluessel = (db, schluessel) => eine(db, `select ${ART} from lizenzarten a where a.schluessel = $1 and a.geloescht_am is null`, [schluessel]);

export const artAnlegen = (db, a) => eine(db,
  `insert into lizenzarten (schluessel, name, geltung, ausstellende_ebenen, standard_laufzeit_monate, gradart, einmal_je_person, aussetzbar, im_abgleich, braucht_verein, hat_aztec_code, verband_id, geaendert_von)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
  [a.schluessel, a.name, a.geltung, a.ausstellende_ebenen, a.standard_laufzeit_monate, a.gradart, a.einmal_je_person, a.aussetzbar, a.im_abgleich, a.braucht_verein, a.hat_aztec_code, a.verband_id, a.von]);
export const artAendern = (db, a) => db.query(
  `update lizenzarten set name = $2, geltung = $3, ausstellende_ebenen = $4, standard_laufzeit_monate = $5, gradart = $6, einmal_je_person = $7, aussetzbar = $8,
          im_abgleich = $9, braucht_verein = $10, hat_aztec_code = $11, geaendert_von = $12 where id = $1`,
  [a.id, a.name, a.geltung, a.ausstellende_ebenen, a.standard_laufzeit_monate, a.gradart, a.einmal_je_person, a.aussetzbar, a.im_abgleich, a.braucht_verein, a.hat_aztec_code, a.von]);
export const artLoeschen = (db, { id, jetzt, von }) => db.query('update lizenzarten set geloescht_am = $2, geaendert_von = $3 where id = $1', [id, jetzt, von]);
export const berechtigungenSetzen = async (db, { id, berechtigungen }) => {
  await db.query('delete from lizenzart_berechtigungen where lizenzart_id = $1', [id]);
  for (const b of berechtigungen) {
    const [recht, operation] = b.recht.split(':');
    await db.query('insert into lizenzart_berechtigungen (lizenzart_id, recht, operation, datenfilter_id) values ($1,$2,$3,$4)', [id, recht, operation, b.datenfilter_id ?? null]);
  }
};
export const lizenzenZuArt = async (db, id) => (await eine(db, 'select count(*)::int n from lizenzen where lizenzart_id = $1', [id])).n;

/** Gültige Lizenzen der Person, deren Art Berechtigungen gewährt: eine Zeile je Lizenz und Berechtigung. */
export const rechteDerPerson = async (db, { personId, tag }) => (await db.query(
  `select l.id as lizenz_id, a.schluessel, a.geltung, l.gilt_in_verband_id, b.recht, b.operation, b.datenfilter_id
     from lizenzen l join lizenzarten a on a.id = l.lizenzart_id join lizenzart_berechtigungen b on b.lizenzart_id = a.id
    where l.person_id = $1 and l.geloescht_am is null and l.widerrufen_am is null and a.geloescht_am is null
      and (l.gueltig_von is null or l.gueltig_von <= $2::date) and (l.gueltig_bis is null or l.gueltig_bis >= $2::date)
    order by l.id, b.recht, b.operation`, [personId, tag])).rows;

/** Der Dachverband: Vorfahr mit dem größten Pfadbestand (verband_pfade darf jedes Modul lesen). */
export const dachverbandId = async (db) => (await eine(db, 'select vorfahr_id from verband_pfade group by vorfahr_id order by count(*) desc, vorfahr_id limit 1'))?.vorfahr_id ?? null;
