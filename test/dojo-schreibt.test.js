// Story 8.5 (FR-80): Dojo Master Pro legt Mitglieder im eigenen Verein an und ändert Eintritte; Personen außerhalb des Vereins sind nicht erreichbar
import { afterAll, beforeAll, expect, it } from 'vitest';
import { verbandsbaum, verein as neuerVerein } from './fabrik.js';
import { neueApp } from './helper.js';

let t; let jc; let fremd; let token; let trainer;
beforeAll(async () => {
  t = await neueApp();
  const baum = await verbandsbaum(t.pool);
  jc = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
  await t.pool.query('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  fremd = await neuerVerein(t.pool, baum.kreis);
  await t.pool.query(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, geburtsdatum) values ($1, 1, 'Fritz', 'Fremd', '2000-01-01')`, [fremd]);
  token = (await t.login('admin1', { client_id: 'dojo-master-pro' })).body.access_token;
  trainer = (await t.login('trainer1', { client_id: 'dojo-master-pro' })).body.access_token;
});
afterAll(() => t.schliessen());

const api = (method, url, body, tk = token) => t.api(method, url, body, tk);

it('Dojo Master Pro legt über den Benutzer-Token Personen im eigenen Verein an (FR-4: Mitgliedschaft, Nummer, 9. Kyu)', async () => {
  const r = await api('POST', `/v2/vereine/${jc}/mitglieder`, { person: { vorname: 'Dora', nachname: 'Dojo', geburtsdatum: '2013-05-06' }, eintritt: '2026-03-01' });
  expect(r).toMatchObject({ status: 201, body: { heimatverein_id: jc, mitgliedschaft: { eintritt: '2026-03-01' } } });
  const g = (await t.pool.query('select art, stufe from graduierungen where person_id = $1', [r.body.person_id])).rows;
  expect(g).toEqual([{ art: 'kyu', stufe: 9 }]);
});

it('nur mit den Rechten des Benutzers und nur im eigenen Verein', async () => {
  const person = { person: { vorname: 'X', nachname: 'Y', geburtsdatum: '2013-05-06' } };
  expect((await api('POST', `/v2/vereine/${fremd}/mitglieder`, person)).status).toBe(404);
  expect((await api('POST', `/v2/vereine/${jc}/mitglieder`, person, trainer)).status).toBe(404); // Trainer dürfen keine Mitglieder anlegen
  expect((await api('POST', `/v2/vereine/${jc}/mitglieder`, person, 'x')).status).toBe(401);
});

it('der Eintritt lässt sich im eigenen Verein ändern, in fremden nicht', async () => {
  const mia = (await t.pool.query(`select id from mitglieder where verein_id = $1 order by erstellt_am limit 1`, [jc])).rows[0].id;
  const patch = (id, tk = token) => t.app.inject({ method: 'PATCH', url: `/mitglieder/${id}`, payload: { eintritt: '2020-01-01' }, headers: { authorization: `Bearer ${tk}` } });
  expect((await patch(mia)).statusCode).toBe(200);
  expect((await t.pool.query('select eintritt::text from mitglieder where id = $1', [mia])).rows[0].eintritt).toBe('2020-01-01');
  const fremdM = (await t.pool.query('select id from mitglieder where verein_id = $1', [fremd])).rows[0].id;
  expect((await patch(fremdM)).statusCode).toBeGreaterThanOrEqual(403);
  expect((await t.pool.query('select eintritt::text from mitglieder where id = $1', [fremdM])).rows[0].eintritt).not.toBe('2020-01-01');
});

it('es gibt keinen Endpunkt, mit dem Dojo Master Pro nach Personen außerhalb des Vereins sucht', async () => {
  expect((await api('GET', '/v2/personen/suche?nachname=Fremd')).status).toBe(404); // nur der Landesverband im Verbandskontext
  expect((await api('GET', '/v2/personen/suche?judopass_id=J-1')).status).toBe(404);
  const liste = await t.app.inject({ method: 'GET', url: `/vereine/${jc}/mitglieder`, headers: { authorization: `Bearer ${token}` } });
  expect(JSON.stringify(liste.json())).not.toContain('Fremd');
});
