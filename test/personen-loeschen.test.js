// Story 3.12 (FR-12, FR-78): leere Personen löschen, Personen mit Daten nur zusammenführen
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let v2; let lv; let leer; let leerM;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{mitglieder:verwaltung,mitglieder:schreiben}' where schluessel = $1`, [CLIENT]);
  v2 = await neuerVerein(t.pool, baum.kreis);
  await gibRolle(t.pool, 'trainer1', 'landesvertreter', baum.lv);
  lv = await verbandsToken(t, 'trainer1', baum.lv);
  [{ id: leerM, person_id: leer }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Max', 'Versehen') returning id, person_id`, [v2]);
});
afterEach(() => t.schliessen());

const loesche = async (p = leer, token = lv, grund = 'Versehentlich angelegt') => {
  const r = await t.app.inject({ method: 'POST', url: `/v2/personen/${p}/loeschen`, payload: { grund }, headers: { authorization: `Bearer ${token}` } });
  return { status: r.statusCode, body: r.json() };
};

it('löscht eine leere Person per Soft Delete, auditiert mit Grund und blendet sie aus', async () => {
  const r = await loesche();
  expect(r).toMatchObject({ status: 200, body: { id: leer, geloescht: true } });
  expect((await q('select geloescht_am from personen where id = $1', [leer]))[0].geloescht_am).not.toBeNull();
  expect((await q('select geloescht_am from mitglieder where id = $1', [leerM]))[0].geloescht_am).not.toBeNull();
  const a = await q(`select objekt_id, grund from audit_log where aktion = 'geloescht' and objekt_art = 'person'`);
  expect(a).toEqual([{ objekt_id: leer, grund: 'Versehentlich angelegt' }]);
  const g = await t.app.inject({ method: 'GET', url: `/v2/personen/${leer}`, headers: { authorization: `Bearer ${lv}` } });
  expect(g.statusCode).toBe(404);
  expect((await loesche()).status).toBe(404); // nicht noch einmal
});

it('der automatische 9. Kyu zählt nicht als Daten, jede weitere Graduierung schon', async () => {
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe) values ($1,$2,'kyu',9)`, [v2, leerM]);
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe) values ($1,$2,'kyu',8)`, [v2, leerM]);
  const r = await loesche();
  expect(r).toMatchObject({ status: 409, body: { code: 'person_hat_daten', gruende: ['graduierung'] } });
  await q(`delete from graduierungen where stufe = 8 and mitglied_id = $1`, [leerM]);
  expect((await loesche()).status).toBe(200);
});

it('Lizenz, Dokument und Mitgliedschaftshistorie verlangen das Zusammenführen', async () => {
  await q(`insert into lizenzen (verein_id, mitglied_id, art, nummer) values ($1,$2,'judopass','J-9')`, [v2, leerM]);
  await q(`insert into dokumente (person_id, verein_id, art, dateiname, mime_typ, groesse, inhalt) values ($1,$2,'scan','s.pdf','application/pdf',1,decode('00','hex'))`, [leer, v2]);
  await q(`update mitglieder set status = 'ausgetreten', austritt = '2024-01-01' where id = $1`, [leerM]);
  const r = await loesche();
  expect(r.status).toBe(409);
  expect(r.body.gruende.sort()).toEqual(['dokument', 'lizenz', 'mitgliedschaftshistorie']);
  expect((await q('select geloescht_am from personen where id = $1', [leer]))[0].geloescht_am).toBeNull();
});

it('nur der Landesverband des Heimatvereins darf löschen; sonst 404', async () => {
  const token = (await t.login('pruefer1')).body.access_token;
  expect((await loesche(leer, token)).status).toBe(404);
  expect((await q('select geloescht_am from personen where id = $1', [leer]))[0].geloescht_am).toBeNull();
});

it('gelöschte Person taucht in der Suche nicht mehr auf und ist nicht zusammenführbar', async () => {
  await loesche();
  const s = await t.app.inject({ method: 'GET', url: '/v2/personen/suche?nachname=Versehen', headers: { authorization: `Bearer ${lv}` } });
  expect(s.statusCode).toBe(200);
  expect(s.json().personen ?? s.json()).toEqual([]);
  const z = await t.app.inject({ method: 'POST', url: '/v2/personen/zusammenfuehrung/vorschau', payload: { person_ids: [leer, leer] }, headers: { authorization: `Bearer ${lv}` } });
  expect([400, 404]).toContain(z.statusCode);
});
