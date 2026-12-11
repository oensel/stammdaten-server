// Story 8.6 (SYS-PERF-001, NFR-20): voller Lasttest im Mengengerüst des Landesverbands. Läuft nur mit LASTTEST_VOLL=1 (dauert mehrere Minuten):
//   LASTTEST_VOLL=1 npx vitest run test/lasttest-voll.test.js
import { writeFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { bericht, erzeugeDaten, messeAbgleich, messeSuche } from '../scripts/lasttest/lib.js';
import { gibRolle, verbandsToken } from './fabrik.js';
import { neueApp } from './helper.js';

const PERSONEN = Number(process.env.LASTTEST_PERSONEN ?? 150_000);
const VEREINE = Number(process.env.LASTTEST_VEREINE ?? 2_700);
const SCHWELLE_MS = 2000;
const aktiv = process.env.LASTTEST_VOLL === '1';
let t; let token; let lvToken; let lv;
beforeAll(async () => {
  if (!aktiv) return;
  t = await neueApp();
  const d = await erzeugeDaten(t.pool, { personen: PERSONEN, vereine: VEREINE });
  lv = d.lv;
  await t.pool.query(`update anwendungen set scopes = scopes || '{mitglieder:verwaltung,mitglieder:lesen}' where schluessel = 'kyu-manager-pro'`);
  await t.pool.query(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  const sa = (await t.login('eltern1')).body.access_token;
  const scopes = ['mitglieder:lesen', 'mitglieder:person', 'graduierungen:lesen'];
  const geheim = (await t.api('POST', '/v2/anwendungen', { schluessel: 'last', name: 'Last', scopes, client_scopes: scopes, port: 9300 }, sa)).body.client_geheimnis;
  await t.pool.query(`insert into anwendung_vereine (anwendung_id, verein_id) select (select id from anwendungen where schluessel = 'last'), unnest($1::uuid[])`, [d.vereinIds]);
  token = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: 'last', client_secret: geheim })).body.access_token;
  await gibRolle(t.pool, 'trainer1', 'landesvertreter', lv);
  lvToken = await verbandsToken(t, 'trainer1', lv);
}, 3_600_000);
afterAll(async () => { if (t) await t.schliessen(); });

it.skipIf(!aktiv)('p95 der Listen mit 500 Einträgen je Seite bleibt unter der Schwelle; der Bericht liegt als Evidenz vor', async () => {
  const abgleich = (seit, limit) => t.api('GET', `/v2/abgleich?hoechstens=${limit}${seit ? `&seit=${seit}` : ''}`, null, token).then((r) => r.body);
  const suche = (name) => t.api('GET', `/v2/personen/suche?nachname=${name}`, null, lvToken);
  const messungen = [await messeAbgleich(abgleich, { seiten: 60 }), await messeSuche(suche, { wiederholungen: 100 })];
  const text = bericht(messungen, { personen: PERSONEN, vereine: VEREINE, schwelleMs: SCHWELLE_MS });
  await writeFile('docs/lasttest-bericht.md', `${text}\nErzeugt: ${new Date().toISOString()} (eingebettetes PostgreSQL, ein Rechner)\n`);
  console.log(text);
  for (const m of messungen) expect(m.p95_ms, m.name).toBeLessThan(SCHWELLE_MS);
}, 3_600_000);
