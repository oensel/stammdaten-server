export const epoche = async (db) => (await db.query('select epoche from abgleich_epoche')).rows[0].epoche;
export const obergrenze = async (db) => (await db.query('select pg_snapshot_xmin(pg_current_snapshot())::text::bigint::text as bis')).rows[0].bis;
