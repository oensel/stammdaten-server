// Stories 7.2 und 7.3 (FR-68, AD-7, AD-8): /v2/abgleich für Personen, Mitgliedschaften, Gruppen, Graduierungen und Lizenzen
import { afterEach, beforeEach, expect, it } from 'vitest';
import { verbandsbaum } from './fabrik.js';
import { neueApp } from './helper.js';

let t; let jc; let lena; let lenaM; let token; let secret; let sa;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  t = await neueApp();
  await verbandsbaum(t.pool);
  await q(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  sa = (await t.login('eltern1')).body.access_token;
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  [{ id: lenaM, person_id: lena }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  const scopes = ['mitglieder:lesen', 'mitglieder:person', 'gruppen:lesen', 'graduierungen:lesen', 'lizenzen:lesen'];
  const r = await t.api('POST', '/v2/anwendungen', { schluessel: 'abgl-app', name: 'App', scopes, client_scopes: scopes, port: 9100 }, sa);
  secret = r.body.client_geheimnis;
  await t.api('PUT', `/v2/anwendungen/abgl-app/vereine/${jc}`, null, sa);
  token = await tokenFuer();
});
afterEach(() => t.schliessen());

const tokenFuer = async (id = 'abgl-app', geheim = secret) => (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: id, client_secret: geheim })).body.access_token;
const abgleich = (seit, extra = '') => t.api('GET', `/v2/abgleich?${seit ? `seit=${seit}&` : ''}hoechstens=1000${extra}`, null, token);

it('7.2: Erstabruf liefert Personen, Mitgliedschaften und Gruppen des freigegebenen Vereins; der nächste Abruf nur Änderungen', async () => {
  const r = await abgleich();
  expect(r.status).toBe(200);
  expect(r.body.personen.map((p) => p.id)).toContain(lena);
  expect(r.body.personen.find((p) => p.id === lena)).toMatchObject({ vorname: 'Lena', zusammengefuehrt_in: null });
  expect(r.body.mitgliedschaften.map((m) => m.id)).toContain(lenaM);
  expect(r.body.mitgliedschaften.find((m) => m.id === lenaM)).toHaveProperty('djb_id');
  expect(JSON.stringify(r.body)).not.toContain('email');
  const leer = await abgleich(r.body.stand);
  expect(leer.body.personen).toEqual([]);
  expect(leer.body.mitgliedschaften).toEqual([]);
  await q(`update personen set vorname = 'Lenchen' where id = $1`, [lena]);
  const diff = await abgleich(leer.body.stand);
  expect(diff.body.personen.map((p) => p.vorname)).toEqual(['Lenchen']);
});

it('7.2: eine parallel offene Schreibtransaktion geht nicht verloren (SYS-INT-005)', async () => {
  const start = await abgleich();
  const c = await t.pool.connect();
  try {
    await c.query('begin');
    await c.query(`update personen set nachname = 'Offen' where id = $1`, [lena]);
    const waehrend = await abgleich(start.body.stand);
    expect(waehrend.body.personen).toEqual([]); // die offene Transaktion ist nicht sichtbar
    await c.query('commit');
  } finally {
    c.release();
  }
  const danach = await abgleich(start.body.stand);
  expect(danach.body.personen.map((p) => p.nachname)).toEqual(['Offen']);
});

it('7.2: zusammengeführte Personen erscheinen als Verweis auf die führende Person', async () => {
  const v2 = (await q(`insert into vereine (name, ist_mandant, verband_id) select 'Zweiter', true, verband_id from vereine where id = $1 returning id`, [jc]))[0].id;
  await t.api('PUT', `/v2/anwendungen/abgl-app/vereine/${v2}`, null, sa);
  const [{ person_id: dub }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Lena', 'Dublette') returning person_id`, [v2]);
  const start = await abgleich();
  const c = await t.pool.connect();
  try {
    await c.query('begin');
    await c.query('update mitglieder set person_id = $2 where person_id = $1', [dub, lena]);
    await c.query('update personen set heimatverein_id = null, zusammengefuehrt_in = $2, zusammengefuehrt_am = now() where id = $1', [dub, lena]);
    await c.query('commit');
  } finally { c.release(); }
  const r = await abgleich(start.body.stand);
  expect(r.body.personen.find((p) => p.id === dub)).toMatchObject({ zusammengefuehrt_in: lena });
});

it('7.2: ungültiger Stand und geänderte Obergrenze verlangen den Neustart', async () => {
  const start = await abgleich();
  expect((await abgleich('kaputt')).body.code).toBe('abgleich_neu_starten');
  await t.api('PATCH', '/v2/anwendungen/abgl-app', { client_scopes: ['mitglieder:lesen'] }, sa);
  token = await tokenFuer();
  expect((await abgleich(start.body.stand)).body.code).toBe('abgleich_neu_starten');
  expect((await t.api('GET', '/v2/abgleich', null, sa)).status).toBe(403); // Benutzer-Tokens sind nicht zugelassen
});

it('7.2: Vereine ohne Freigabe fehlen, der Entzug wirkt sofort; Benutzer ohne Token erhalten 401', async () => {
  expect((await abgleich()).body.personen.length).toBeGreaterThan(0);
  await t.api('DELETE', `/v2/anwendungen/abgl-app/vereine/${jc}`, null, sa);
  const r = await abgleich();
  expect(r.body.personen).toEqual([]);
  expect((await t.api('GET', '/v2/abgleich')).status).toBe(401);
});

it('7.3: Graduierungen und Lizenzen im selben Snapshot; Schnittmenge der Scopes; Führungszeugnis nie', async () => {
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, quelle) values ($1,$2,'kyu',6,'2025-01-01','import')`, [jc, lenaM]);
  await q(`insert into lizenzen (verein_id, mitglied_id, art, nummer) values ($1,$2,'judopass','J-1')`, [jc, lenaM]);
  const fzArt = (await q(`select id from lizenzarten where schluessel = 'fuehrungszeugnis'`))[0].id;
  await q(`insert into lizenzen (lizenzart_id, person_id, eingesehen_von_verein_id, ausgestellt_am, gueltig_bis, einschlaegig_verurteilt) values ($1,$2,$3,'2026-01-01','2030-01-01',false)`, [fzArt, lena, jc]);
  await q(`insert into lizenzen (lizenzart_id, person_id, nummer) select id, $1, 'T-1' from lizenzarten where schluessel = 'trainer_a'`, [lena]); // hängt nur an der Person
  const r = await abgleich();
  expect(r.body.graduierungen.map((g) => `${g.art}${g.stufe}`)).toContain('kyu6');
  const arten = r.body.lizenzen.map((l) => l.art);
  expect(arten).toEqual(expect.arrayContaining(['judopass', 'trainer_a']));
  expect(arten).not.toContain('fuehrungszeugnis');
  expect(r.body.lizenzen.find((l) => l.art === 'judopass')).toMatchObject({ person_id: lena, nummer: 'J-1' });
  // eingeschränkt auf Lizenzarten und Scopes
  await t.api('PATCH', '/v2/anwendungen/abgl-app', { lizenz_arten: ['judopass'], client_scopes: ['mitglieder:lesen', 'lizenzen:lesen'] }, sa);
  token = await tokenFuer();
  const e = await abgleich();
  expect(e.body.lizenzen.map((l) => l.art)).toEqual(['judopass']);
  expect(e.body.graduierungen).toEqual([]);
  expect(e.body.gruppen).toEqual([]);
  expect(e.body.personen.find((p) => p.id === lena)).not.toHaveProperty('geburtsdatum');
});

it('Lernzugang: mit Scope mitglieder:email liefert der Abgleich die E-Mail je Mitgliedschaft, ausgetretene ohne Adresse', async () => {
  await q(`update mitglieder set email = 'lena@example.org' where id = $1`, [lenaM]);
  await q(`update anwendungen set scopes = array_append(scopes, 'mitglieder:email'), client_scopes = array_append(client_scopes, 'mitglieder:email') where schluessel = 'abgl-app'`);
  token = await tokenFuer();
  const r = await abgleich();
  expect(r.body.mitgliedschaften.find((m) => m.id === lenaM).email).toBe('lena@example.org');
  await q(`update mitglieder set status = 'ausgetreten' where id = $1`, [lenaM]);
  const aus = await abgleich(r.body.stand);
  expect(aus.body.mitgliedschaften.find((m) => m.id === lenaM).email).toBeNull();
});
