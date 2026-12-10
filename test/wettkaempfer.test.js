// Hajime-Pro: aktive Mitglieder mit Judopass, Wettkampflizenz und höchstem Grad für die Turniermeldung (GET /v2/vereine/:id/wettkaempfer)
import { afterEach, beforeEach, expect, it } from 'vitest';
import { verbandsbaum, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let jc; let lena; let lenaM; let tim;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
const art = async (s) => (await q('select id from lizenzarten where schluessel = $1', [s]))[0].id;
const ruf = (token, v = jc) => t.api('GET', `/v2/vereine/${v}/wettkaempfer`, undefined, token);

beforeEach(async () => {
  t = await neueApp();
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  [{ id: lenaM, person_id: lena }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  [{ person_id: tim }] = await q(`select person_id from mitglieder where vorname = 'Tim'`);
  await q(`update anwendungen set scopes = (select array_agg(distinct s) from unnest(scopes || '{graduierungen:lesen,lizenzen:lesen,lizenzen:judopass,mitglieder:person}'::text[]) s) where schluessel = $1`, [CLIENT]);
  await q(`insert into lizenzen (lizenzart_id, person_id, nummer, gueltig_bis) values ($1,$2,'JP-7','2027-12-31')`, [await art('judopass'), lena]);
  await q(`insert into lizenzen (lizenzart_id, person_id, gueltig_bis) values ($1,$2,'2027-03-31')`, [await art('wettkampflizenz'), lena]);
  await q(`insert into lizenzen (lizenzart_id, person_id, nummer) select id, $1, 'T-1' from lizenzarten where schluessel = 'trainer_a'`, [lena]);
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, quelle) values ($1,$2,'kyu',7,'2024-01-01','import'), ($1,$2,'kyu',6,'2025-01-01','import')`, [jc, lenaM]);
});
afterEach(() => t.schliessen());

it('liefert je aktivem Mitglied Pass, Wettkampflizenzen und höchsten Grad in einer Antwort', async () => {
  const r = await ruf(await tok('trainer1'));
  expect(r.status).toBe(200);
  const l = r.body.wettkaempfer.find((w) => w.person_id === lena);
  expect(l).toMatchObject({ vorname: 'Lena', nachname: 'Schmidt', geburtsdatum: '2014-05-02',
    judopass: { nummer: 'JP-7', gueltig_bis: '2027-12-31' }, graduierung: { art: 'kyu', stufe: 6 } });
  expect(l.lizenzen.map((x) => x.schluessel)).toEqual(['wettkampflizenz']); // Trainerlizenz gehört nicht dazu
  expect(l.lizenzen[0]).toMatchObject({ gueltig_bis: '2027-03-31', aussetzungen: [] });
  const ti = r.body.wettkaempfer.find((w) => w.person_id === tim);
  expect(ti).toMatchObject({ judopass: null, lizenzen: [], graduierung: null });
  expect(l).not.toHaveProperty('email');
});

it('widerrufene Lizenzen fehlen, ausgetretene Mitglieder ebenso', async () => {
  await q(`update lizenzen set widerrufen_am = now() where person_id = $1 and nummer = 'JP-7'`, [lena]);
  await q(`update mitglieder set status = 'ausgetreten' where person_id = $1`, [tim]);
  const r = await ruf(await tok('admin1'));
  expect(r.body.wettkaempfer.find((w) => w.person_id === lena).judopass).toBeNull();
  expect(r.body.wettkaempfer.some((w) => w.person_id === tim)).toBe(false);
});

it('ohne Graduierungs-Scope kein Grad; Mitglieder und fremde Vereine bekommen 404', async () => {
  await q(`update anwendungen set client_scopes = array_remove(client_scopes, 'graduierungen:lesen'), scopes = array_remove(scopes, 'graduierungen:lesen') where schluessel = $1`, [CLIENT]);
  const r = await ruf(await tok('trainer1'));
  expect(r.body.wettkaempfer[0]).not.toHaveProperty('graduierung');
  expect((await ruf(await tok('schueler1'))).status).toBe(404);
  const baum = await verbandsbaum(t.pool);
  const b = await neuerVerein(t.pool, baum.kreis);
  expect((await ruf(await tok('admin1'), b)).status).toBe(404);
});

it('Migration: Hajime-Pro darf Grade lesen und bekommt die Startrechte', async () => {
  const [a] = await q(`select scopes, lizenz_arten from anwendungen where schluessel = 'hajime-pro'`);
  expect(a.scopes).toContain('graduierungen:lesen');
  expect(a.lizenz_arten).toEqual(expect.arrayContaining(['judopass', 'wettkampflizenz', 'wettkampflizenz_einzel', 'wettkampflizenz_mannschaft']));
});
