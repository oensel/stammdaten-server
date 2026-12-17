const VERBAND = 'id, name, kurzname, typ, uebergeordnet_id, aenderungs_nr';
const VEREIN = `id, name, kurzname, vereinsnummer, ort, verband_id, aufgeloest_am, aenderungs_nr`;
const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

export const alleVerbaende = async (db) => (await db.query(`select ${VERBAND} from verbaende where geloescht_am is null order by lower(name)`)).rows;
export const alleVereine = async (db) => (await db.query(
  `select ${VEREIN} from vereine where geloescht_am is null and registrierung_status = 'freigegeben' order by lower(name)`)).rows;

// no key update: verträgt sich mit den Fremdschlüsselprüfungen der verband_pfade-Trigger (sonst Deadlock)
export const verbandSperren = (db, id) => eine(db, `select ${VERBAND} from verbaende where id = $1 and geloescht_am is null for no key update`, [id]);
export const vereinSperren = (db, id) => eine(db, `select ${VEREIN} from vereine where id = $1 and geloescht_am is null for no key update`, [id]);

export const verbandAnlegen = (db, v) => eine(db,
  `insert into verbaende (name, kurzname, typ, uebergeordnet_id, geaendert_von) values ($1,$2,$3,$4,$5) returning ${VERBAND}`,
  [v.name, v.kurzname, v.typ, v.uebergeordnet_id, v.geaendert_von]);
export const verbandAendern = (db, v) => eine(db,
  `update verbaende set name = $2, kurzname = $3, uebergeordnet_id = $4, geaendert_von = $5 where id = $1 returning ${VERBAND}`,
  [v.id, v.name, v.kurzname, v.uebergeordnet_id, v.geaendert_von]);

export const vereinAnlegen = (db, v) => eine(db,
  `insert into vereine (name, kurzname, vereinsnummer, ort, verband_id, geaendert_von) values ($1,$2,$3,$4,$5,$6) returning ${VEREIN}`,
  [v.name, v.kurzname, v.vereinsnummer, v.ort, v.verband_id, v.geaendert_von]);
export const vereinAusDokume = (db, v) => eine(db,
  `insert into vereine (name, vereinsnummer, ist_mandant, dokume_profil, verband_id) values ($1,$2,true,$3,$4) returning ${VEREIN}`, [v.name, v.vereinsnummer, v.dokume_profil, v.verband_id]);
/** Verband nach Typ und Name/Kürzel (für die Sammel-Ebenen der DokuMe-Registrierung) */
export const verbandFinden = async (db, { typ, name = null, kurzname = null, uebergeordnet_id = null }) => (await db.query(
  `select id from verbaende where geloescht_am is null and typ = $1 and ($2::text is null or lower(name) = lower($2)) and ($3::text is null or upper(kurzname) = upper($3))
     and ($4::uuid is null or uebergeordnet_id = $4) order by erstellt_am limit 1`, [typ, name, kurzname, uebergeordnet_id])).rows[0]?.id ?? null;
export const vereinZuDokume = (db, profil) => eine(db, `select ${VEREIN} from vereine where dokume_profil = $1 and aufgeloest_am is null`, [profil]);
export const dokumeVerein = (db, id) => eine(db, 'select id, name, dokume_profil from vereine where id = $1', [id]);
export const dokumeProfilBelegt = (db, { profil, id }) => eine(db, 'select id from vereine where dokume_profil = $1 and id <> $2', [profil, id]);
export const dokumeImportStand = async (db, id) => (await db.query('select dokume_import_am from vereine where id = $1', [id])).rows[0]?.dokume_import_am ?? null;
export const dokumeImportMerken = (db, id, jetzt) => db.query('update vereine set dokume_import_am = $2 where id = $1', [id, jetzt]);
export const dokumeProfilSetzen = (db, { id, profil }) => db.query('update vereine set dokume_profil = $2 where id = $1 and dokume_profil is null', [id, profil]);
export const vereinAendern = (db, v) => eine(db,
  `update vereine set name = $2, kurzname = $3, vereinsnummer = $4, ort = $5, verband_id = $6, aufgeloest_am = $7, geaendert_von = $8
    where id = $1 returning ${VEREIN}`,
  [v.id, v.name, v.kurzname, v.vereinsnummer, v.ort, v.verband_id, v.aufgeloest_am, v.geaendert_von]);

export const landesverbandVon = (db, id) => eine(db,
  `select v.id, v.name from verband_pfade p join verbaende v on v.id = p.vorfahr_id where p.nachfahr_id = $1 and v.typ = 'landesverband'`, [id]);

export const pfadVorhanden = async (db, vorfahrId, nachfahrId) =>
  !!(await eine(db, 'select 1 from verband_pfade where vorfahr_id = $1 and nachfahr_id = $2', [vorfahrId, nachfahrId]));

export const verbandLesen = (db, id) => eine(db, `select ${VERBAND} from verbaende where id = $1 and geloescht_am is null`, [id]);

/** Wirksame Fristen eines Verbands oder Vereins: unterste Ebene im Pfad gewinnt, sonst der DJB-Standard. `art` null = alle. */
export const fristenAufloesen = async (db, { art, verbandId }) => (await db.query(
  `select distinct on (f.art) f.art, f.wert, f.einheit, f.verband_id as quelle_verband_id
     from fristen f left join verband_pfade p on p.vorfahr_id = f.verband_id and p.nachfahr_id = $2
    where ($1::text is null or f.art = $1) and (f.verband_id is null or p.nachfahr_id is not null)
    order by f.art, p.tiefe asc nulls last`, [art, verbandId])).rows;

/** Sperrt den Standard der Fristart: Änderungen einer Art laufen nacheinander (auch das erste Überschreiben). */
export const fristArtSperren = (db, art) => eine(db, 'select einheit from fristen where art = $1 and verband_id is null for update', [art]);
export const fristLesen = (db, art, verbandId) => eine(db, 'select wert, einheit from fristen where art = $1 and verband_id is not distinct from $2', [art, verbandId]);
export const fristSetzen = (db, { art, verbandId, wert, einheit }) => eine(db,
  `insert into fristen (art, verband_id, wert, einheit) values ($1,$2,$3,$4)
   on conflict on constraint fristen_art_verband_uq do update set wert = excluded.wert returning id, wert, einheit`, [art, verbandId, wert, einheit]);

export const vereinLesen = (db, id) => eine(db, `select ${VEREIN} from vereine where id = $1 and geloescht_am is null`, [id]);
export const vereineImBereich = async (db, { alle, vereine, verbaende }) => (await db.query(
  `select ${VEREIN} from vereine
    where geloescht_am is null and ($1 or id = any($2::uuid[])
       or exists (select 1 from verband_pfade p where p.nachfahr_id = vereine.id and p.vorfahr_id = any($3::uuid[])))
    order by lower(name), id`, [alle, vereine, verbaende])).rows;
/** Land des Vereins (Vereinswechsel geht nur an Vereine in Deutschland). */
export const vereinLand = (db, id) => eine(db, 'select land from vereine where id = $1 and geloescht_am is null', [id]);
export const aufgeloesteVereineImTeilbaum = async (db, verbandId) => (await db.query(
  `select id, name, aufgeloest_am from vereine where geloescht_am is null and aufgeloest_am is not null and exists (select 1 from verband_pfade p where p.nachfahr_id = vereine.id and p.vorfahr_id = $1)`, [verbandId])).rows;
export const vereineOhneKreis = async (db) => (await db.query('select id from vereine where verband_id is null and geloescht_am is null and aufgeloest_am is null order by id')).rows.map((r) => r.id);
export const vereineImTeilbaum = async (db, verbandId) => (await db.query(
  `select id from vereine where geloescht_am is null and exists (select 1 from verband_pfade p where p.nachfahr_id = vereine.id and p.vorfahr_id = $1)`, [verbandId])).rows.map((r) => r.id);

// ---- Super-Admin-Konsole ----
const PFAD = `(select string_agg(x.name, ' › ' order by p.tiefe desc) from verband_pfade p join verbaende x on x.id = p.vorfahr_id where p.nachfahr_id = %T.id)`;
const suchmuster = (suche) => (suche ? `%${suche.replace(/[%_\\]/g, '\\$&')}%` : null);
export const adminVereine = async (db, { suche, ids, limit, offset }) => {
  const wo = `v.geloescht_am is null and ($1::text is null or v.name ilike $1 or v.vereinsnummer ilike $1 or v.ort ilike $1) and ($2::uuid[] is null or v.id = any($2))`;
  const p = [suchmuster(suche), ids];
  const gesamt = (await db.query(`select count(*)::int as n from vereine v where ${wo}`, p)).rows[0].n;
  const eintraege = (await db.query(
    `select v.id, v.name, v.kurzname, v.vereinsnummer, v.ort, v.verband_id, v.aufgeloest_am, v.registrierung_status, v.aenderungs_nr, ${PFAD.replace('%T', 'v')} as verband_pfad
       from vereine v where ${wo} order by lower(v.name), v.id limit $3 offset $4`, [...p, limit, offset])).rows;
  return { eintraege, gesamt };
};
export const adminVerbaende = async (db, { suche, ids, limit, offset }) => {
  const wo = `v.geloescht_am is null and ($1::text is null or v.name ilike $1 or v.kurzname ilike $1) and ($2::uuid[] is null or v.id = any($2))`;
  const p = [suchmuster(suche), ids];
  const gesamt = (await db.query(`select count(*)::int as n from verbaende v where ${wo}`, p)).rows[0].n;
  const eintraege = (await db.query(
    `select v.id, v.name, v.kurzname, v.typ, v.uebergeordnet_id, v.aenderungs_nr, ${PFAD.replace('%T', 'v')} as verband_pfad
       from verbaende v where ${wo} order by lower(v.name), v.id limit $3 offset $4`, [...p, limit, offset])).rows;
  return { eintraege, gesamt };
};
export const vereineZaehlen = async (db) => (await db.query('select count(*)::int as n from vereine where geloescht_am is null and aufgeloest_am is null')).rows[0].n;
export const wurzelVerband = (db) => eine(db, 'select id, name from verbaende where uebergeordnet_id is null and geloescht_am is null order by erstellt_am, id limit 1');
