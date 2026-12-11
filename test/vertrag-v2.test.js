// Story 7.4 (SYS-CON-001): /v2/abgleich und die Prüfungs-API halten den Vertrag aus judo-common ein.
// Die Schemas stehen in judo-common/stammdaten/contract; test/vertrag/v2 ist die mitgelieferte Kopie (identisch, sobald judo-common daneben liegt).
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Ajv from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { neueApp } from './helper.js';

const KOPIE = path.resolve(import.meta.dirname, 'vertrag', 'v2');
const ORIGINAL = path.resolve(import.meta.dirname, '..', '..', 'judo-common', 'stammdaten', 'contract');
const lade = async (n) => JSON.parse(await readFile(path.join(KOPIE, n), 'utf8'));

let t; let schemas; let validiere;
beforeAll(async () => {
  schemas = { abgleich: await lade('abgleich-v2.schema.json'), pruefung: await lade('pruefung.schema.json') };
  const ajv = addFormats(new Ajv({ strict: false, allErrors: true }));
  validiere = { abgleich: ajv.compile(schemas.abgleich), pruefung: ajv.compile(schemas.pruefung) };
  t = await neueApp();
});
afterAll(() => t.schliessen());

it('die Vertragsdateien stimmen mit judo-common überein, VERSION ist gesetzt', async () => {
  const version = (await readFile(path.join(KOPIE, 'VERSION'), 'utf8')).trim();
  expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  if (!existsSync(ORIGINAL)) return; // in der CI ohne judo-common reicht die Kopie
  for (const n of ['VERSION', 'abgleich-v2.schema.json', 'pruefung.schema.json']) {
    expect((await readFile(path.join(ORIGINAL, n), 'utf8')).replace(/\r\n/g, '\n')).toBe((await readFile(path.join(KOPIE, n), 'utf8')).replace(/\r\n/g, '\n'));
  }
});

it('/v2/abgleich entspricht dem Schema', async () => {
  await verbandsbaum(t.pool);
  await t.pool.query(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  const sa = (await t.login('eltern1')).body.access_token;
  const jc = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
  const scopes = ['mitglieder:lesen', 'mitglieder:person', 'gruppen:lesen', 'graduierungen:lesen', 'lizenzen:lesen'];
  const geheim = (await t.api('POST', '/v2/anwendungen', { schluessel: 'vertrag-app', name: 'Vertrag', scopes, client_scopes: scopes, port: 9200 }, sa)).body.client_geheimnis;
  await t.api('PUT', `/v2/anwendungen/vertrag-app/vereine/${jc}`, null, sa);
  const token = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: 'vertrag-app', client_secret: geheim })).body.access_token;
  const r = await t.api('GET', '/v2/abgleich?hoechstens=1000', null, token);
  expect(r.status).toBe(200);
  expect(validiere.abgleich(r.body), JSON.stringify(validiere.abgleich.errors)).toBe(true);
  expect(r.body.personen.length).toBeGreaterThan(0);
});

it('die Prüfungs-API entspricht dem Schema', async () => {
  const baum = await verbandsbaum(t.pool);
  const jc = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
  await t.pool.query('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await t.pool.query(`update anwendungen set scopes = scopes || '{graduierungen:lesen,graduierungen:schreiben}' where schluessel = 'kyu-manager-pro'`);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  const djb = await verbandsToken(t, 'admin1', baum.djb);
  await t.api('POST', '/v2/pruefungsordnungen', { name: 'O', art: 'kyu', gueltig_ab: '2025-01-01', grade: [{ ziel_stufe: 8, module: [{ schluessel: 'G', name: 'G' }] }] }, djb);
  const trainer = (await t.login('trainer1', { verein_id: jc })).body.access_token;
  const p = await t.api('POST', '/v2/pruefungen', { art: 'kyu', verein_id: jc, datum: '2026-06-01', ort: 'Dojo' }, trainer);
  expect(p.status).toBe(201);
  const gelesen = await t.api('GET', `/v2/pruefungen/${p.body.id}`, null, trainer);
  expect(validiere.pruefung(gelesen.body), JSON.stringify(validiere.pruefung.errors)).toBe(true);
});
