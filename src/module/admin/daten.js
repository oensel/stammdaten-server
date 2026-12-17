// Systemstatus der Super-Admin-Konsole: Lebenszeichen der Hintergrunddienste und Kennzahlen der Datenbank.
const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

export const lebenszeichenSetzen = (db, { dienst, jetzt, details }) => db.query(
  `insert into dienst_lebenszeichen (dienst, zuletzt, details) values ($1, $2, $3)
   on conflict (dienst) do update set zuletzt = excluded.zuletzt, details = excluded.details`, [dienst, jetzt, details]);
export const lebenszeichenLesen = async (db, jetzt) => (await db.query('select dienst, zuletzt, details, extract(epoch from ($1::timestamptz - zuletzt))::int as alter_s from dienst_lebenszeichen order by dienst', [jetzt])).rows;
export const datenbankKennzahlen = (db) => eine(db, `select current_setting('server_version') as version, pg_database_size(current_database())::bigint as groesse_bytes,
  (select count(*)::int from pg_stat_activity where datname = current_database()) as verbindungen,
  (select max(name) from schema_migrationen where name ~ '^[0-9]') as migration`);
