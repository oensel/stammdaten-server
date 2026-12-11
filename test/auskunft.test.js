// Story 3.14 (NFR-7): DSGVO-Auskunft
import { afterEach, beforeEach, expect, it } from 'vitest';
import { verbandsbaum } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let lena; let lenaM; let jc; let id;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n) => (await t.login(n)).body.access_token;
beforeEach(async () => {
  t = await neueApp();
  const baum = await verbandsbaum(t.pool);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await q(`update anwendungen set scopes = scopes || '{mitglieder:schreiben,mitglieder:kontakt}' where schluessel = $1 and not scopes @> '{mitglieder:schreiben,mitglieder:kontakt}'`, [CLIENT]);
  [{ id: lenaM, person_id: lena }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  id = Object.fromEntries((await q('select benutzername, id from benutzer')).map((b) => [b.benutzername, b.id]));
  if (!(await q('select 1 from personen_zugriffe where person_id = $1 and benutzer_id = $2 and widerrufen_am is null', [lena, id.eltern1])).length) {
    expect((await t.api('POST', `/v2/personen/${lena}/zugriffe`, { benutzer_id: id.eltern1, art: 'erziehungsberechtigt', umfang: 'aendern' }, await tok('admin1'))).status).toBe(201);
  }
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum) values ($1,$2,'kyu',6,'2024-05-01')`, [jc, lenaM]);
  await q(`insert into lizenzen (verein_id, mitglied_id, art, nummer) values ($1,$2,'judopass','J-77')`, [jc, lenaM]);
});
afterEach(() => t.schliessen());

it('die Person erhält ihre Daten aus allen Modulen, maschinenlesbar', async () => {
  const r = await t.api('GET', '/v2/ich/auskunft', null, await tok('schueler1'));
  expect(r.status).toBe(200);
  const a = r.body.personen.find((p) => p.person.id === lena);
  expect(a).toBeTruthy();
  expect(a.person).toMatchObject({ vorname: 'Lena', heimatverein_id: jc, hat_konto: true });
  expect(a.mitgliedschaften[0]).toMatchObject({ verein_id: jc, status: 'aktiv', gruppen: expect.any(Array) });
  expect(a.graduierungen).toMatchObject([{ art: 'kyu', stufe: 6 }]);
  expect(a.lizenzen).toMatchObject([{ art: 'judopass', nummer: 'J-77' }]);
  for (const k of ['dokumente', 'zugriffe', 'mitgliedschaftsantraege', 'vereinswechsel', 'erziehungsberechtigte']) expect(Array.isArray(a[k])).toBe(true);
  expect(a.zugriffe.some((z) => z.benutzer_id === id.eltern1)).toBe(true);
  expect(JSON.stringify(a)).not.toContain('passwort');
});

it('Beendetes und Gelöschtes steht ebenfalls in der Auskunft', async () => {
  await q(`update graduierungen set geloescht_am = now() where mitglied_id = $1`, [lenaM]);
  const a = (await t.api('GET', `/v2/personen/${lena}/auskunft`, null, await tok('schueler1'))).body.personen[0];
  expect(a.graduierungen[0].geloescht_am).not.toBeNull();
});

it('Eltern mit Zugriff erhalten die Auskunft ihres Kindes', async () => {
  const r = await t.api('GET', `/v2/personen/${lena}/auskunft`, null, await tok('eltern1'));
  expect(r.status).toBe(200);
  expect(r.body.personen).toHaveLength(1);
  expect(r.body.personen[0].person.id).toBe(lena);
});

it('ohne Bezug zur Person: 404, auch für Trainer und Administratoren des Vereins', async () => {
  for (const wer of ['trainer1', 'admin1', 'pruefer1']) expect((await t.api('GET', `/v2/personen/${lena}/auskunft`, null, await tok(wer))).status).toBe(404);
  const eigen = await t.api('GET', '/v2/ich/auskunft', null, await tok('trainer1'));
  expect(eigen.body.personen.find((p) => p.person.id === lena)).toBeUndefined();
});
