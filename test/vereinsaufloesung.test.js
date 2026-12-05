// Story 3.13 (FR-3): Personen eines aufgelösten Vereins an einen anderen Verein übertragen
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let alt; let neu; let lv; let p1; let m1; let p2;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{mitglieder:verwaltung,mitglieder:schreiben}' where schluessel = $1`, [CLIENT]);
  alt = await neuerVerein(t.pool, baum.kreis);
  neu = await neuerVerein(t.pool, baum.kreis);
  await gibRolle(t.pool, 'trainer1', 'landesvertreter', baum.lv);
  lv = await verbandsToken(t, 'trainer1', baum.lv);
  [{ id: m1, person_id: p1 }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Anna', 'Alt') returning id, person_id`, [alt]);
  [{ person_id: p2 }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 2, 'Bernd', 'Alt') returning id, person_id`, [alt]);
  await q(`insert into lizenzen (verein_id, mitglied_id, art, nummer) values ($1,$2,'judopass','J-1')`, [alt, m1]);
});
afterEach(() => t.schliessen());

const ruf = async (method, url, payload, token = lv) => {
  const r = await t.app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  return { status: r.statusCode, body: r.json() };
};
const uebertrage = (extra = {}, token) => ruf('POST', `/v2/vereine/${alt}/aufloesung/uebertragung`, { nach_verein_id: neu, person_ids: [p1, p2], grund: 'Verein aufgelöst', ...extra }, token);
const aufloesen = () => q('update vereine set aufgeloest_am = $2 where id = $1', [alt, '2026-11-01']);

it('überträgt die Pässe: neuer Heimatverein, alte Mitgliedschaft endet als Historie, je Person auditiert', async () => {
  await aufloesen();
  const r = await uebertrage();
  expect(r.status).toBe(200);
  expect(r.body.heimatverein_id).toBe(neu);
  expect(r.body.personen).toHaveLength(2);
  expect((await q('select heimatverein_id from personen where id = $1', [p1]))[0].heimatverein_id).toBe(neu);
  const ms = await q('select verein_id, status, geloescht_am from mitglieder where person_id = $1 order by verein_id', [p1]);
  expect(ms).toHaveLength(2);
  expect(ms.find((m) => m.verein_id === alt)).toMatchObject({ status: 'ausgetreten', geloescht_am: null });
  expect(ms.find((m) => m.verein_id === neu)).toMatchObject({ status: 'aktiv' });
  expect((await q('select count(*)::int n from lizenzen where mitglied_id = $1 and geloescht_am is null', [m1]))[0].n).toBe(1);
  const a = await q(`select objekt_id, grund from audit_log where aktion = 'lv_direktaenderung' order by objekt_id`);
  expect(a.map((x) => x.objekt_id).sort()).toEqual([p1, p2].sort());
  expect(a[0].grund).toBe('Verein aufgelöst');
});

it('Liste der Pässe aufgelöster Vereine zeigt die betroffenen Personen, bis sie übertragen sind', async () => {
  const leer = await ruf('GET', '/v2/personen/paesse-aufgeloester-vereine');
  expect(leer.body.personen).toEqual([]);
  await aufloesen();
  const r = await ruf('GET', '/v2/personen/paesse-aufgeloester-vereine');
  expect(r.status).toBe(200);
  expect(r.body.personen.map((p) => p.id).sort()).toEqual([p1, p2].sort());
  expect(r.body.personen[0]).toMatchObject({ verein: expect.any(String), heimatverein_id: alt });
  await uebertrage({ person_ids: [p1] });
  expect((await ruf('GET', '/v2/personen/paesse-aufgeloester-vereine')).body.personen.map((p) => p.id)).toEqual([p2]);
});

it('weist ab: Verein nicht aufgelöst, Person nicht im Verein, aufgelöster Zielverein, fremde Rechte', async () => {
  expect((await uebertrage()).body.code).toBe('verein_nicht_aufgeloest');
  await aufloesen();
  const fremd = (await q(`select person_id from mitglieder where vorname = 'Lena'`))[0].person_id;
  const r = await uebertrage({ person_ids: [p1, fremd] });
  expect(r).toMatchObject({ status: 422, body: { code: 'person_nicht_im_verein' } });
  expect((await q('select heimatverein_id from personen where id = $1', [p1]))[0].heimatverein_id).toBe(alt); // alles oder nichts
  await q('update vereine set aufgeloest_am = $2 where id = $1', [neu, '2026-11-02']);
  expect((await uebertrage()).body.code).toBe('verein_aufgeloest');
  const pruefer = (await t.login('pruefer1')).body.access_token;
  expect((await uebertrage({}, pruefer)).status).toBe(404);
});
