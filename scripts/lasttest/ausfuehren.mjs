// Story 8.6: Lasttest gegen eine WEGWERF-Datenbank (nie die Dev- oder Produktivdatenbank). Aufruf:
//   LASTTEST_DATABASE_URL=postgres://… node scripts/lasttest/ausfuehren.mjs [personen=150000] [vereine=2700] [bericht=abzug/lasttest-bericht.md]
// Die Datenbank muss migriert und leer sein (npm run db:migrieren). Der Bericht ist die Evidenz für SYS-PERF-001.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { appBauen } from '../../src/app.js';
import { konfigurationLaden } from '../../src/config.js';
import { poolErzeugen } from '../../src/db.js';
import { bericht, erzeugeDaten, messeAbgleich, messeSuche } from './lib.js';

const url = process.env.LASTTEST_DATABASE_URL;
if (!url) { console.error('LASTTEST_DATABASE_URL (Wegwerf-Datenbank) fehlt.'); process.exit(1); }
if (url === konfigurationLaden().databaseUrl) { console.error('Nie gegen die konfigurierte Datenbank testen.'); process.exit(1); }
const [personen = 150_000, vereine = 2_700, ziel = 'abzug/lasttest-bericht.md'] = process.argv.slice(2).map((x, i) => (i < 2 ? Number(x) : x));
const SCHWELLE_MS = 2000;

const pool = poolErzeugen(url);
const app = await appBauen({ pool, zweiFaktorPflicht: false });
try {
  const { lv, vereinIds } = await erzeugeDaten(pool, { personen, vereine });
  const scopes = ['mitglieder:lesen', 'mitglieder:person', 'graduierungen:lesen'];
  await pool.query(`insert into anwendungen (schluessel, name, client_geheimnis_hash, scopes, client_scopes, port) values ('lasttest', 'Lasttest', null, $1, $1, 65000)`, [scopes]);
  await pool.query(`insert into anwendung_vereine (anwendung_id, verein_id) select (select id from anwendungen where schluessel = 'lasttest'), unnest($1::uuid[])`, [vereinIds]);
  const { jwtSignieren } = await import('../../src/jwt.js');
  const jetzt = Math.floor(Date.now() / 1000);
  const token = jwtSignieren({ iss: app.cfg.issuer, sub: 'app:lasttest', aud: 'lasttest', iat: jetzt, exp: jetzt + 3600, jti: 'lasttest', client: true, scope: scopes.join(' ') }, app.keys);
  const abruf = (seit, limit) => app.inject({ method: 'GET', url: `/v2/abgleich?limit=${limit}${seit ? `&seit=${seit}` : ''}`, headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
  const messungen = [await messeAbgleich(abruf, { seiten: 40 })];
  void lv; void messeSuche;
  const text = bericht(messungen, { personen, vereine, schwelleMs: SCHWELLE_MS });
  await mkdir(path.dirname(ziel), { recursive: true });
  await writeFile(ziel, text);
  console.log(text);
  process.exitCode = messungen.every((m) => m.p95_ms < SCHWELLE_MS) ? 0 : 2;
} finally { await app.close(); }
