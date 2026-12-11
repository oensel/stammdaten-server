// Story 8.6 (SYS-PERF-001, NFR-20): Lasttest-Werkzeug im kleinen Maßstab; der volle Lauf (150.000 Personen, 2.700 Vereine) ist scripts/lasttest/ausfuehren.mjs
import { afterAll, beforeAll, expect, it } from 'vitest';
import { auswerten, bericht, erzeugeDaten, messeAbgleich } from '../scripts/lasttest/lib.js';
import { neueApp } from './helper.js';

let t; let token;
beforeAll(async () => {
  t = await neueApp();
  const { vereinIds } = await erzeugeDaten(t.pool, { personen: 3000, vereine: 60, kreise: 6 });
  await t.pool.query(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  const sa = (await t.login('eltern1')).body.access_token;
  const scopes = ['mitglieder:lesen', 'mitglieder:person', 'graduierungen:lesen'];
  const geheim = (await t.api('POST', '/v2/anwendungen', { schluessel: 'last', name: 'Last', scopes, client_scopes: scopes, port: 9300 }, sa)).body.client_geheimnis;
  await t.pool.query(`insert into anwendung_vereine (anwendung_id, verein_id) select (select id from anwendungen where schluessel = 'last'), unnest($1::uuid[])`, [vereinIds]);
  token = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: 'last', client_secret: geheim })).body.access_token;
}, 120_000);
afterAll(() => t.schliessen());

it('die Auswertung berechnet Perzentile und der Bericht benennt Überschreitungen', () => {
  const m = auswerten('x', [10, 20, 30, 40, 5000]);
  expect(m).toMatchObject({ anzahl: 5, p50_ms: 30, p95_ms: 5000, max_ms: 5000 });
  expect(bericht([m], { personen: 1, vereine: 1, schwelleMs: 2000 })).toContain('Maßnahme nötig');
  expect(bericht([{ ...m, p95_ms: 100 }], { personen: 1, vereine: 1, schwelleMs: 2000 })).toContain('| ok |');
});

it('die synthetischen Daten haben das Mengengerüst; Seiten mit 500 Einträgen bleiben unter der Schwelle', async () => {
  expect((await t.pool.query(`select count(*)::int n from vereine where name like 'Lasttest-Verein %'`)).rows[0].n).toBe(60);
  expect((await t.pool.query(`select count(*)::int n from mitglieder where vorname like 'Vorname%'`)).rows[0].n).toBe(3000);
  expect((await t.pool.query(`select count(*)::int n from graduierungen g join mitglieder m on m.id = g.mitglied_id where m.vorname like 'Vorname%'`)).rows[0].n).toBe(3000); // 9. Kyu für alle
  const abruf = (seit, limit) => t.api('GET', `/v2/abgleich?hoechstens=${limit}${seit ? `&seit=${seit}` : ''}`, null, token).then((r) => r.body);
  const m = await messeAbgleich(abruf, { seiten: 30 });
  expect(m.anzahl).toBeGreaterThanOrEqual(1); // eine Massentransaktion wird nie geteilt, die Seite kann größer als 500 sein
  expect(m.p95_ms).toBeLessThan(2000);
});
