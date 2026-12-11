// Story 8.4 (FR-79): DJB-Import ordnet nach DJB-ID zu; Treffer nur nach Name und Geburtsdatum landen auf der Konfliktliste
import { afterAll, beforeAll, expect, it } from 'vitest';
import { neueApp } from './helper.js';

let t; let admin; let jc;
const KOPF = 'ID;Nachname;Vorname;Geburtsdatum';
beforeAll(async () => {
  t = await neueApp();
  admin = (await t.login('admin1')).body.access_token;
  jc = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
});
afterAll(() => t.schliessen());

const post = (query, zeilen) => t.app.inject({ method: 'POST', url: `/mitglieder/import${query}`, payload: [KOPF, ...zeilen].join('\r\n'), headers: { authorization: `Bearer ${admin}`, 'content-type': 'text/csv' } })
  .then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));
const anzahl = async () => (await t.pool.query('select count(*)::int n from mitglieder where verein_id = $1', [jc])).rows[0].n;

it('ein Treffer nur nach Name und Geburtsdatum wird nicht zugeordnet, sondern gemeldet und gespeichert; der Trockenlauf schreibt nichts', async () => {
  const [{ id: vorhanden }] = (await t.pool.query(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, geburtsdatum) values ($1, 900, 'Nora', 'Neumann', '2010-02-03') returning id`, [jc])).rows;
  const vorher = await anzahl();
  const trocken = await post('?pruefen=true', ['7001;Neumann;Nora;2010-02-03', '7002;Frisch;Frieda;2011-01-01']);
  expect(trocken.status).toBe(200);
  expect(trocken.body.konflikte).toEqual([{ zeile: 2, djb_id: '7001', mitglied_id: vorhanden }]);
  expect(trocken.body.mitglieder.neu).toBe(1);
  expect(await anzahl()).toBe(vorher);
  expect((await t.pool.query('select count(*)::int n from import_konflikte')).rows[0].n).toBe(0);
  const echt = await post('', ['7001;Neumann;Nora;2010-02-03', '7002;Frisch;Frieda;2011-01-01']);
  expect(echt.body.konflikte).toHaveLength(1);
  expect(await anzahl()).toBe(vorher + 1); // nur Frieda ist neu
  const k = (await t.pool.query('select quelle, quelle_referenz, status, kandidat_mitglied_id from import_konflikte')).rows;
  expect(k).toEqual([{ quelle: 'djb-import', quelle_referenz: '7001', status: 'offen', kandidat_mitglied_id: vorhanden }]);
});

it('ein Treffer über die DJB-ID wird zugeordnet und aktualisiert, ohne Konflikt', async () => {
  const r = await post('', ['7002;Frisch;Friederike;2011-01-01']);
  expect(r.body.mitglieder).toMatchObject({ neu: 0, aktualisiert: 1 });
  expect(r.body.konflikte).toEqual([]);
  expect((await t.pool.query(`select vorname from mitglieder where djb_id = '7002'`)).rows).toEqual([{ vorname: 'Friederike' }]);
});
