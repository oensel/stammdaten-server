// Story 7.1 (FR-67): Anwendungsregister und Freigabe je Verein
import { afterEach, beforeEach, expect, it } from 'vitest';
import { neueApp } from './helper.js';

let t; let sa; let jc;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  t = await neueApp();
  await q(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  sa = (await t.login('eltern1')).body.access_token;
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
});
afterEach(() => t.schliessen());

const api = (method, url, body, token = sa) => t.api(method, url, body, token);
const NEU = { schluessel: 'test-app', name: 'Test-App', scopes: ['mitglieder:lesen', 'graduierungen:lesen'], client_scopes: ['mitglieder:lesen'], lizenz_arten: ['judopass'], redirect_uris: ['http://localhost:9000/cb'], port: 9000 };

it('7.1: der Super-Admin registriert eine Anwendung; das Secret wird nur einmal genannt; ein vergebener Port wird abgewiesen', async () => {
  const r = await api('POST', '/v2/anwendungen', NEU);
  expect(r).toMatchObject({ status: 201, body: { schluessel: 'test-app', port: 9000, scopes: ['mitglieder:lesen', 'graduierungen:lesen'], client_scopes: ['mitglieder:lesen'], aktiv: true } });
  expect(r.body.client_geheimnis).toHaveLength(43);
  const gespeichert = (await q(`select client_geheimnis_hash from anwendungen where schluessel = 'test-app'`))[0].client_geheimnis_hash;
  expect(gespeichert).not.toContain(r.body.client_geheimnis);
  const liste = await api('GET', '/v2/anwendungen');
  expect(JSON.stringify(liste.body)).not.toContain('client_geheimnis');
  expect((await api('POST', '/v2/anwendungen', { ...NEU, schluessel: 'andere' })).body.code).toBe('port_vergeben');
  expect((await api('POST', '/v2/anwendungen', { ...NEU, port: 9001 })).body.code).toBe('schluessel_vorhanden');
  expect((await api('POST', '/v2/anwendungen', { ...NEU, schluessel: 'x2', port: 9002, client_scopes: ['vereine:lesen'] })).body.code).toBe('client_scopes_ungueltig');
  const p = await api('PATCH', '/v2/anwendungen/test-app', { port: 9005, aktiv: false });
  expect(p).toMatchObject({ status: 200, body: { port: 9005, aktiv: false } });
  const audit = await q(`select aktion, alt is not null as hat_alt from protokoll where objekt_art = 'anwendung' order by id`);
  expect(audit).toEqual([{ aktion: 'recht_vergeben', hat_alt: false }, { aktion: 'recht_vergeben', hat_alt: true }]);
});

it('7.1: nur der Super-Admin pflegt das Register', async () => {
  const trainer = (await t.login('trainer1')).body.access_token;
  expect((await api('GET', '/v2/anwendungen', null, trainer)).status).toBe(404);
  expect((await api('POST', '/v2/anwendungen', NEU, trainer)).status).toBe(404);
  expect((await api('PUT', `/v2/anwendungen/kyu-manager-pro/vereine/${jc}`, null, trainer)).status).toBe(404);
});

it('7.1: Freigabe und Entzug je Verein wirken sofort auf den Abgleich und sind auditiert', async () => {
  await api('POST', '/v2/anwendungen', { ...NEU, port: 9000 });
  const secret = (await q(`select client_geheimnis_hash is not null as x from anwendungen where schluessel = 'test-app'`))[0].x;
  expect(secret).toBe(true);
  expect((await api('PUT', `/v2/anwendungen/test-app/vereine/${jc}`)).body).toEqual({ anwendung: 'test-app', verein_id: jc, freigegeben: true });
  expect(await q(`select count(*)::int n from anwendung_vereine av join anwendungen a on a.id = av.anwendung_id where a.schluessel = 'test-app'`)).toEqual([{ n: 1 }]);
  await api('PUT', `/v2/anwendungen/test-app/vereine/${jc}`); // zweites Freigeben ändert nichts
  expect((await api('DELETE', `/v2/anwendungen/test-app/vereine/${jc}`)).body.freigegeben).toBe(false);
  expect(await q(`select count(*)::int n from anwendung_vereine av join anwendungen a on a.id = av.anwendung_id where a.schluessel = 'test-app'`)).toEqual([{ n: 0 }]);
  const a = await q(`select aktion from protokoll where objekt_art = 'anwendung_freigabe' order by id`);
  expect(a).toEqual([{ aktion: 'recht_vergeben' }, { aktion: 'recht_entzogen' }]);
  expect((await api('PUT', '/v2/anwendungen/test-app/vereine/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  expect((await api('PUT', `/v2/anwendungen/gibt-es-nicht/vereine/${jc}`)).status).toBe(404);
});

it('fuer_alle: Hajime-Pro steht nur im eigenen Token in jedem Verein der Person; Tokens anderer Apps bleiben unverändert', async () => {
  await q(`delete from anwendung_vereine av using anwendungen a where a.id = av.anwendung_id and a.schluessel = 'hajime-pro'`);
  expect((await q(`select schluessel from anwendungen where fuer_alle`)).map((x) => x.schluessel)).toEqual(['hajime-pro']);
  const hajime = (await t.pruefe((await t.login('trainer1', { client_id: 'hajime-pro' })).body.access_token, 'hajime-pro')).payload;
  const vereine = Object.values(hajime.vereine);
  expect(vereine.length).toBeGreaterThan(0);
  for (const v of vereine) expect(Object.keys(v.apps)).toContain('hajime-pro');
  expect([hajime.aud].flat()).toContain('hajime-pro');
  // Kyu: weder in aud noch in apps – das Token bleibt vertragsgleich
  const kyu = (await t.pruefe((await t.login('trainer1')).body.access_token)).payload;
  expect([kyu.aud].flat()).not.toContain('hajime-pro');
  for (const v of Object.values(kyu.vereine)) expect(Object.keys(v.apps)).not.toContain('hajime-pro');
});

it('Migration 079: Dan-Manager-Pro ist nicht mehr registriert', async () => {
  expect(await q(`select schluessel from anwendungen where schluessel = 'dan-manager-pro'`)).toEqual([]);
});

it('GET /v2/anwendungen/umschalter ist öffentlich und liefert schluessel, name, url, symbol', async () => {
  const r = await t.api('GET', '/v2/anwendungen/umschalter');
  expect(r.status).toBe(200);
  expect(r.body.length).toBeGreaterThan(0);
  for (const a of r.body) expect(Object.keys(a).sort()).toEqual(['name', 'schluessel', 'symbol', 'url']);
});
