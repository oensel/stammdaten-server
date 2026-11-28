// Story 4.3 (FR-28): Einzel- und Mannschaftsstartrechte je Saison
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let v2; let lv; let djb; let lena; let arten;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{lizenzen:lesen,lizenzen:schreiben}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  v2 = await neuerVerein(t.pool, baum.kreis);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  djb = await verbandsToken(t, 'admin1', baum.djb);
  lv = await verbandsToken(t, 'pruefer1', baum.lv);
  lena = (await q(`select id from personen where vorname = 'Lena'`))[0].id;
  arten = Object.fromEntries((await q('select id, schluessel from lizenzarten')).map((a) => [a.schluessel, a.id]));
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const startrecht = (token, art, extra = {}) => api('POST', `/v2/personen/${lena}/lizenzen`, { lizenzart_id: arten[art], fuer_verein_id: jc, saison: '2026/27', ...extra }, token);

it('nur der DJB stellt Startrechte aus, je Person, Verein und Saison; auditiert', async () => {
  expect((await startrecht(lv, 'wettkampflizenz_einzel')).body.code).toBe('aussteller_unzulaessig');
  const r = await startrecht(djb, 'wettkampflizenz_einzel');
  expect(r).toMatchObject({ status: 201, body: { fuer_verein_id: jc, saison: '2026/27', wirksam: true } });
  expect((await startrecht(djb, 'wettkampflizenz_einzel', { fuer_verein_id: v2 })).body.code).toBe('startrecht_vorhanden'); // höchstens eines je Person und Saison
  expect((await startrecht(djb, 'wettkampflizenz_einzel', { saison: '2027/28' })).status).toBe(201);
  expect((await startrecht(djb, 'wettkampflizenz_einzel', { saison: undefined })).body.code).toBe('saison_fehlt');
  expect(await q(`select objekt_id from audit_log where aktion = 'startrecht_geaendert'`)).toHaveLength(2);
});

it('das Mannschaftsstartrecht ändert den Verein als neue Zeile, die alte bleibt widerrufen als Historie', async () => {
  const m = await startrecht(djb, 'wettkampflizenz_mannschaft', { nummer: 'M-1' });
  expect(m.status).toBe(201);
  const r = await api('POST', `/v2/lizenzen/${m.body.id}/verein`, { verein_id: v2 }, djb);
  expect(r).toMatchObject({ status: 200, body: { fuer_verein_id: v2, saison: '2026/27', nummer: 'M-1', wirksam: true } });
  expect(r.body.id).not.toBe(m.body.id);
  const zeilen = await q(`select id, fuer_verein_id, widerrufen_am is not null as widerrufen, widerruf_grund from lizenzen where nummer = 'M-1' order by erstellt_am`);
  expect(zeilen).toEqual([
    { id: m.body.id, fuer_verein_id: jc, widerrufen: true, widerruf_grund: 'Verein geändert' },
    { id: r.body.id, fuer_verein_id: v2, widerrufen: false, widerruf_grund: null },
  ]);
  expect(await q(`select objekt_id from audit_log where aktion = 'startrecht_geaendert'`)).toHaveLength(2);
  expect((await api('POST', `/v2/lizenzen/${m.body.id}/verein`, { verein_id: jc }, djb)).body.code).toBe('status_unzulaessig');
  const einzel = await startrecht(djb, 'wettkampflizenz_einzel', { saison: '2028/29' });
  expect((await api('POST', `/v2/lizenzen/${einzel.body.id}/verein`, { verein_id: v2 }, djb)).body.code).toBe('nicht_aenderbar');
  expect((await api('POST', `/v2/lizenzen/${r.body.id}/verein`, { verein_id: jc }, lv)).status).toBe(404);
});

it('eine zeitliche Aussetzung darf sich nicht mit einer bestehenden überschneiden', async () => {
  const m = await startrecht(djb, 'wettkampflizenz_mannschaft');
  const url = `/v2/lizenzen/${m.body.id}/aussetzungen`;
  expect((await api('POST', url, { von: '2026-10-01', bis: '2026-10-31' }, djb)).status).toBe(201);
  expect((await api('POST', url, { von: '2026-10-31' }, djb)).body.code).toBe('aussetzung_ueberlappt');
  expect((await api('POST', url, { von: '2026-11-01' }, djb)).status).toBe(201);
  const e = await startrecht(djb, 'wettkampflizenz_einzel', { saison: '2030' });
  expect((await api('POST', `/v2/lizenzen/${e.body.id}/aussetzungen`, { von: '2026-10-01' }, djb)).body.code).toBe('nicht_aussetzbar');
});
