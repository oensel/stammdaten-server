// DokuMe-Tor (/v2/dokume/*): nur der Stammdaten-Server spricht mit DokuMe; Apps nutzen Sitzung + freigegebene Aufrufe (nachgebautes DokuMe)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT, cfgDefault, neueApp } from './helper.js';

const aufrufe = [];
async function fakeFetch(url, opt = {}) {
  const u = new URL(url);
  aufrufe.push({ m: opt.method || 'GET', p: u.pathname, profil: opt.headers?.['X-DOKUME-PROFILEID'], body: opt.body });
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  if (u.pathname.endsWith('/oauth2/login')) return new URLSearchParams(opt.body).get('password') === 'geheim' ? json(200, { access_token: 'tok-d' }) : json(401, {});
  if (opt.headers?.authorization !== 'Bearer tok-d') return json(401, { MESSAGE: 'OAuth verification failed' });
  if (u.pathname.endsWith('/functions.php/groups')) return json(200, { SUCCESS: true, MESSAGE: [{ NAME: 'JC Demo e.V.', USERINTERFACE_ID: '55758' }] });
  if (u.pathname.endsWith('/general/access/info')) return json(200, { SUCCESS: true, MESSAGE: { APPS: [{ LINK: 'licenses_reviews' }] } });
  if (u.pathname.endsWith('/licensemanager/reviews/host/exams') && opt.method === 'POST') return json(200, { SUCCESS: true, MESSAGE: { ID: 777 } });
  if (u.pathname.endsWith('/club_management/member/all')) return json(200, { SUCCESS: true, MESSAGE: { MEMBERS: [] } });
  return json(404, {});
}

let t; let app; let verein;
beforeAll(async () => {
  t = await neueApp({ dokumeFetch: fakeFetch, dokumeUrl: 'https://dokume.test' });
  app = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientGeheimnis })).body.access_token;
  verein = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
});
afterAll(() => t.schliessen());

describe('DokuMe-Tor', () => {
  it('Anmeldung → Sitzung; Vereine; freigegebener Aufruf mit Profil; Passwort und Token verlassen den Server nicht', async () => {
    expect((await t.api('POST', '/v2/dokume/anmelden', { verein_id: verein, benutzer: 'a@b.de', passwort: 'falsch' }, app)).body.code).toBe('dokume_login');
    const a = await t.api('POST', '/v2/dokume/anmelden', { verein_id: verein, benutzer: 'a@b.de', passwort: 'geheim' }, app);
    expect(a.status).toBe(200);
    expect(JSON.stringify(a.body)).not.toContain('tok-d');
    const sitzung = a.body.sitzung;
    const v = await t.api('GET', `/v2/dokume/vereine?verein_id=${verein}&sitzung=${sitzung}`, undefined, app);
    expect(v.body.vereine).toEqual([{ profil: 55758, name: 'JC Demo e.V.' }]);
    const r = await t.api('POST', '/v2/dokume/aufruf', { verein_id: verein, sitzung, profil: 55758, methode: 'POST', pfad: 'licensemanager/reviews/host/exams', body: { LOCATION: 'Dojo' } }, app);
    expect(r.body).toEqual({ ergebnis: { ID: 777 } });
    expect(aufrufe.at(-1)).toMatchObject({ m: 'POST', profil: '55758', body: JSON.stringify({ LOCATION: 'Dojo' }) });
    // Import mit der Sitzung statt Token
    const imp = await t.api('POST', '/mitglieder/import-dokume', { verein_id: verein, sitzung, profil: 55758, pruefen: true }, app);
    expect(imp.status).toBe(200);
  });

  it('nicht freigegeben (…/pay, Mitgliederliste) → 403; fremde oder abgemeldete Sitzung → abgewiesen', async () => {
    const sitzung = (await t.api('POST', '/v2/dokume/anmelden', { verein_id: verein, benutzer: 'a@b.de', passwort: 'geheim' }, app)).body.sitzung;
    const vorher = aufrufe.length;
    for (const [methode, pfad] of [['POST', 'licensemanager/reviews/host/exams/5/pay'], ['GET', 'club_management/member/all'], ['GET', 'billing/finance/customer/balance/at/48958']]) {
      const r = await t.api('POST', '/v2/dokume/aufruf', { verein_id: verein, sitzung, methode, pfad }, app);
      expect(r.status).toBe(403);
      expect(r.body.code).toBe('dokume_nicht_freigegeben');
    }
    expect(aufrufe.length).toBe(vorher); // nichts ging an DokuMe
    expect((await t.api('POST', '/v2/dokume/aufruf', { verein_id: verein, sitzung: crypto.randomUUID(), methode: 'GET', pfad: 'licensemanager/reviews/host/exams' }, app)).body.code).toBe('dokume_anmelden');
    await t.api('POST', '/v2/dokume/abmelden', { verein_id: verein, sitzung }, app);
    expect((await t.api('GET', `/v2/dokume/vereine?verein_id=${verein}&sitzung=${sitzung}`, undefined, app)).body.code).toBe('dokume_anmelden');
  });

  it('nur für Anwendungen: Benutzer-Token wird abgewiesen', async () => {
    const admin = (await t.login('admin1')).body.access_token;
    expect((await t.api('POST', '/v2/dokume/anmelden', { verein_id: verein, benutzer: 'a', passwort: 'geheim' }, admin)).status).toBeGreaterThanOrEqual(400);
  });
});
