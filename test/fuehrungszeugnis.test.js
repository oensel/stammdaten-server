// Story 4.4 (FR-29): Führungszeugnis-Einsicht ohne Dokument
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fuehreAus } from '../src/worker.js';
import { verbandsbaum, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let b; let lena; let uhr; let adminB;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
beforeEach(async () => {
  uhr = new Date('2026-06-01T10:00:00Z');
  t = await neueApp({ uhr: () => uhr });
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{mitglieder:efz,mitglieder:verwaltung}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  b = await neuerVerein(t.pool, baum.kreis);
  [{ person_id: lena }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  await q(`insert into mitglieder (person_id, verein_id, mitgliedsnr, vorname, nachname) values ($1, $2, 1, 'Lena', 'Schmidt')`, [lena, b]);
  // pruefer1 ist zusätzlich Admin des zweiten Vereins
  await q(`insert into benutzer_vereine (benutzer_id, verein_id, rolle, status) select id, $1, 'admin', 'freigegeben' from benutzer where benutzername = 'pruefer1'`, [b]);
  adminB = await tok('pruefer1', b);
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const erfasse = async (verein = jc, wer = 'admin1', extra = {}) => api('POST', `/v2/vereine/${verein}/fuehrungszeugnisse`, { person_id: lena, ausgestellt_am: '2026-05-01', einschlaegig_verurteilt: false, ...extra }, verein === jc ? await tok(wer) : adminB);

it('der Verein erfasst eine Einsicht als Lizenz, ohne Dokument, auditiert wird die Löschung, nicht der Inhalt', async () => {
  const r = await erfasse();
  expect(r).toMatchObject({ status: 201, body: { person_id: lena, verein_id: jc, ausgestellt_am: '2026-05-01', einschlaegig_verurteilt: false, gueltig_bis: '2031-06-01' } });
  const z = await q(`select a.schluessel, l.dokument_id, l.verein_id from lizenzen l join lizenzarten a on a.id = l.lizenzart_id where l.id = $1`, [r.body.id]);
  expect(z).toEqual([{ schluessel: 'fuehrungszeugnis', dokument_id: null, verein_id: null }]);
  const nochmal = await erfasse(jc, 'admin1', { einschlaegig_verurteilt: true });
  expect(nochmal.body.id).toBe(r.body.id); // je Verein eine Einsicht, die neue ersetzt die Angaben
  expect((await erfasse(jc, 'admin1', { ausgestellt_am: '2027-01-01' })).status).toBe(422);
  expect((await erfasse(jc, 'trainer1')).status).toBe(404);
  const fremd = await neuerVerein(t.pool, baum.kreis);
  expect((await api('POST', `/v2/vereine/${fremd}/fuehrungszeugnisse`, { person_id: lena, ausgestellt_am: '2026-05-01', einschlaegig_verurteilt: false }, await tok('admin1'))).status).toBe(404);
});

it('ein anderer Verein der Person sieht nur „liegt vor, gültig bis“, nie das Ergebnis', async () => {
  await erfasse(jc, 'admin1', { einschlaegig_verurteilt: true });
  const sicht = await api('GET', `/v2/vereine/${b}/fuehrungszeugnisse/${lena}`, null, adminB);
  expect(sicht.body).toEqual({ eigene: null, andere: { liegt_vor: true, gueltig_bis: '2031-06-01' } });
  const eigene = await api('GET', `/v2/vereine/${jc}/fuehrungszeugnisse/${lena}`, null, await tok('admin1'));
  expect(eigene.body.eigene).toMatchObject({ einschlaegig_verurteilt: true });
  expect(eigene.body.andere.liegt_vor).toBe(false);
  expect(JSON.stringify(sicht.body)).not.toContain('verurteilt');
  const liste = await api('GET', `/v2/vereine/${b}/fuehrungszeugnisse`, null, adminB);
  expect(liste.body.einsichten).toEqual([]);
});

it('Apps lesen nur mit Scope mitglieder:efz; im Abgleich erscheinen Einsichten nicht', async () => {
  await erfasse();
  await q(`update anwendungen set scopes = array_remove(scopes, 'mitglieder:efz') where schluessel = $1`, [CLIENT]);
  expect((await api('GET', `/v2/vereine/${jc}/fuehrungszeugnisse`, null, await tok('admin1'))).status).toBe(404);
  const abgleich = await api('GET', `/v1/abgleich?verein_id=${jc}`, null, await tok('admin1'));
  expect(JSON.stringify(abgleich.body)).not.toContain('fuehrungszeugnis');
});

it('Ende der Tätigkeit: nach der Frist (90 Tage) ist die Einsicht endgültig gelöscht', async () => {
  const r = await erfasse();
  const e = await api('POST', `/v2/vereine/${jc}/fuehrungszeugnisse/${lena}/taetigkeit-beendet`, null, await tok('admin1'));
  expect(e.status).toBe(200);
  expect(e.body.eigene).toMatchObject({ taetigkeit_beendet_am: '2026-06-01', loeschen_ab: '2026-08-30' });
  const lauf = () => fuehreAus(t.pool, 'fuehrungszeugnisse', {}, { jetzt: uhr });
  await lauf();
  expect((await q('select count(*)::int n from lizenzen where id = $1', [r.body.id]))[0].n).toBe(1);
  uhr = new Date('2026-08-30T10:00:00Z');
  await lauf();
  expect((await q('select count(*)::int n from lizenzen where id = $1', [r.body.id]))[0].n).toBe(0);
  const a = await q(`select objekt_id, grund from audit_log where aktion = 'geloescht' and objekt_art = 'fuehrungszeugnis_einsicht'`);
  expect(a).toEqual([{ objekt_id: r.body.id, grund: 'Löschfrist nach Ende der Tätigkeit' }]);
});
  expect([200, 204, 404]).toContain(austritt.statusCode);
});

it('jährliche Erinnerung an laufende Einsichten, einmal je Jahr', async () => {
  await erfasse();
  const lauf = () => fuehreAus(t.pool, 'fuehrungszeugnisse', {}, { jetzt: uhr });
  const n = async () => (await q(`select count(*)::int n from nachrichten where art = 'fuehrungszeugnis_erinnerung'`))[0].n;
  await lauf();
  expect(await n()).toBe(0);
  uhr = new Date('2027-06-02T10:00:00Z');
  await lauf(); await lauf();
  const erste = await n();
  expect(erste).toBeGreaterThan(0);
  uhr = new Date('2027-09-01T10:00:00Z');
  await lauf();
  expect(await n()).toBe(erste);
});
