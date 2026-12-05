// Stories 6.3 und 6.4 (FR-35, FR-74): versionierte Prüfungsordnungen, Erstbefüllung aus Kyu-Manager Pro
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let djb; let lv;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{graduierungen:lesen,graduierungen:schreiben}' where schluessel = $1`, [CLIENT]);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  djb = await verbandsToken(t, 'admin1', baum.djb);
  lv = await verbandsToken(t, 'pruefer1', baum.lv);
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const PAKET = {
  schema_version: 1, version: 'djb-2025', gueltig_ab: '2025-01-01', herausgeber: 'DJB',
  graduierungen: [
    { id: 'kyu-8', rang: 1, programm: 'G', mindestalter: 0, module: [{ code: 'G', titel: 'Grundverständnis' }] },
    { id: 'kyu-5', rang: 4, programm: 'S', mindestalter: 8, module: [{ code: 'S', titel: 'Stand' }, { code: 'B', titel: 'Boden' }, { code: 'W', titel: 'Wissen' }] },
    { id: 'kyu-1', rang: 8, programm: 'S', mindestalter: 13, module: [{ code: 'S', titel: 'Stand' }, { code: 'B', titel: 'Boden' }] },
  ],
};
const GRAD = { ziel_stufe: 5, wartezeit_monate: 6, mindestalter_jahre: 8, lehrgaenge: [{ lehrgangstyp: 'erste-hilfe', hoechstens_monate_alt: 24 }], module: [{ schluessel: 'S', name: 'Stand' }, { schluessel: 'K', name: 'Kata', pflicht: false }] };

it('6.4: das Programmpaket wird übernommen, ein zweiter Lauf legt nichts doppelt an', async () => {
  const r = await api('POST', '/v2/pruefungsordnungen/paket', { paket: PAKET }, djb);
  expect(r.status).toBe(201);
  expect(r.body).toMatchObject({ art: 'kyu', quelle: 'kyu-manager-pro', paket_version: 'djb-2025', gueltig_ab: '2025-01-01', uebernommen: true });
  expect(r.body.module.map((m) => `${m.ziel_stufe}${m.schluessel}`).sort()).toEqual(['1B', '1S', '5B', '5S', '5W', '8G']);
  expect(r.body.voraussetzungen.map((v) => [v.ziel_stufe, v.mindestalter_jahre])).toEqual([[8, 0], [5, 8], [1, 13]].sort((a, b) => b[0] - a[0]));
  const nochmal = await api('POST', '/v2/pruefungsordnungen/paket', { paket: PAKET }, djb);
  expect(nochmal.body).toMatchObject({ id: r.body.id, uebernommen: false });
  expect(await q('select count(*)::int n from pruefungsordnungen')).toEqual([{ n: 1 }]);
  expect(await q('select count(*)::int n from module')).toEqual([{ n: 6 }]);
});

it('6.4: übernommene Voraussetzungen ändert nur die Quelle; andere Ebenen und ungültige Pakete werden abgewiesen', async () => {
  const o = (await api('POST', '/v2/pruefungsordnungen/paket', { paket: PAKET }, djb)).body;
  const p = await api('PATCH', `/v2/pruefungsordnungen/${o.id}/voraussetzungen/kyu/5`, { mindestalter_jahre: 7 }, djb);
  expect(p).toMatchObject({ status: 422, body: { code: 'quelle_kyu_manager' } });
  expect((await api('POST', '/v2/pruefungsordnungen/paket', { paket: PAKET }, lv)).status).toBe(404);
  expect((await api('POST', '/v2/pruefungsordnungen/paket', { paket: { version: 'x' } }, djb)).body.code).toBe('paket_ungueltig');
  expect((await api('POST', '/v2/pruefungsordnungen/paket', { paket: { ...PAKET, version: 'y', graduierungen: [{ id: 'dan-1', module: [] }] } }, djb)).body.code).toBe('paket_ungueltig');
  const alle = await api('GET', '/v2/pruefungsordnungen', null, await (async () => (await t.login('trainer1')).body.access_token)());
  expect(alle.body.pruefungsordnungen).toHaveLength(1); // lesbar für jeden Angemeldeten
});

it('6.3: Ordnung mit Graden, Modulen und Voraussetzungen; die neue schließt die alte ab und rechnet gleiche Module an', async () => {
  const alt = await api('POST', '/v2/pruefungsordnungen', { name: 'Kyu 2025', art: 'kyu', gueltig_ab: '2025-01-01', grade: [GRAD] }, djb);
  expect(alt).toMatchObject({ status: 201, body: { name: 'Kyu 2025', gueltig_bis: null } });
  expect(alt.body.voraussetzungen[0]).toMatchObject({ ziel_stufe: 5, wartezeit_monate: 6, mindestalter_jahre: 8, lehrgaenge: [{ lehrgangstyp: 'erste-hilfe', hoechstens_monate_alt: 24 }] });
  expect(alt.body.module.find((m) => m.schluessel === 'K').pflicht).toBe(false);
  const neu = await api('POST', '/v2/pruefungsordnungen', { name: 'Kyu 2027', art: 'kyu', gueltig_ab: '2027-01-01', grade: [{ ...GRAD, module: [{ schluessel: 'S', name: 'Stand neu' }, { schluessel: 'N', name: 'Neu' }] }] }, djb);
  expect(neu.status).toBe(201);
  expect((await q('select gueltig_bis::text from pruefungsordnungen where id = $1', [alt.body.id]))[0].gueltig_bis).toBe('2026-12-31');
  const anr = await q(`select a.schluessel from modul_anrechnungen r join module a on a.id = r.altes_modul_id where a.pruefungsordnung_id = $1`, [alt.body.id]);
  expect(anr).toEqual([{ schluessel: 'S' }]); // nur das gleiche Modul wird angerechnet
});

it('6.3: Gültigkeitszeiträume derselben Gradart überlappen nicht (Datenbank), die Dan-Ordnung ist unabhängig', async () => {
  await api('POST', '/v2/pruefungsordnungen', { name: 'Kyu 2025', art: 'kyu', gueltig_ab: '2025-01-01', grade: [GRAD] }, djb);
  const ueberlappt = await api('POST', '/v2/pruefungsordnungen', { name: 'Kyu alt', art: 'kyu', gueltig_ab: '2024-06-01', grade: [GRAD] }, djb);
  expect(ueberlappt).toMatchObject({ status: 409, body: { code: 'ordnung_ueberlappt' } });
  expect((await api('POST', '/v2/pruefungsordnungen', { name: 'Dan 2025', art: 'dan', gueltig_ab: '2025-01-01', grade: [{ ziel_stufe: 1, module: [{ schluessel: 'K', name: 'Kata' }] }] }, djb)).status).toBe(201);
  expect((await api('POST', '/v2/pruefungsordnungen', { name: 'X', art: 'kyu', gueltig_ab: '2030-01-01', grade: [{ ...GRAD, ziel_stufe: 10 }] }, djb)).body.code).toBe('grade_ungueltig');
  expect((await api('POST', '/v2/pruefungsordnungen', { name: 'X', art: 'dan', gueltig_ab: '2030-01-01', grade: [GRAD, GRAD] }, lv)).status).toBe(404);
});

it('6.3: Anrechnungen nur zwischen Ordnungen und für denselben Grad; ein altes Modul zählt für höchstens ein neues', async () => {
  const a = (await api('POST', '/v2/pruefungsordnungen', { name: 'A', art: 'kyu', gueltig_ab: '2025-01-01', grade: [GRAD, { ziel_stufe: 4, module: [{ schluessel: 'X', name: 'X' }] }] }, djb)).body;
  const b = (await api('POST', '/v2/pruefungsordnungen', { name: 'B', art: 'kyu', gueltig_ab: '2027-01-01', grade: [{ ...GRAD, module: [{ schluessel: 'S2', name: 'Stand 2' }, { schluessel: 'S3', name: 'Stand 3' }] }, { ziel_stufe: 4, module: [{ schluessel: 'Y', name: 'Y' }] }] }, djb)).body;
  const m = (o, s, st) => o.module.find((x) => x.schluessel === s && x.ziel_stufe === st).id;
  expect((await api('POST', '/v2/pruefungsordnungen/anrechnungen', { altes_modul_id: m(a, 'S', 5), neues_modul_id: m(b, 'S2', 5) }, djb)).status).toBe(201);
  expect((await api('POST', '/v2/pruefungsordnungen/anrechnungen', { altes_modul_id: m(a, 'X', 4), neues_modul_id: m(b, 'S3', 5) }, djb)).body.code).toBe('anrechnung_unzulaessig');
  expect((await api('POST', '/v2/pruefungsordnungen/anrechnungen', { altes_modul_id: m(a, 'S', 5), neues_modul_id: m(a, 'K', 5) }, djb)).body.code).toBe('anrechnung_unzulaessig');
  expect((await api('POST', '/v2/pruefungsordnungen/anrechnungen', { altes_modul_id: m(a, 'X', 4), neues_modul_id: m(b, 'Y', 4) }, lv)).status).toBe(404);
});
