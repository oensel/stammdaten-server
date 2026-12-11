// Prüfungen aus DokuMe (Menü „Prüfungen“) beim DokuMe-Import, „mit Gürtel“ vom Kyu-Manager, Lesen über GET /v2/dokume/pruefungen
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT, cfgDefault, neueApp } from './helper.js';

const aufrufe = [];
let exams = [
  { ID: '501', STATUS: '4', PAYMENT_STATUS: '4', LOCATION: 'Senden', REVIEW_DATE: '2026-12-07 17:30:00', EXAMINER_ID: '55751', LAST_UPDATE: '2026-12-08 16:21:58' },
  { ID: '502', STATUS: '1', PAYMENT_STATUS: null, LOCATION: 'Senden', REVIEW_DATE: '2026-12-03 19:38:00', EXAMINER_ID: null, LAST_UPDATE: '2026-12-03 18:38:45' },
];
const teilnehmer = {
  501: [
    { MEMBER_ID: '901', NAME: 'Mia Becker', LICENSE_TYPE_ID: '62', PASSED: '1' },
    { MEMBER_ID: '905', NAME: 'Ben Fremd', LICENSE_TYPE_ID: '56', PASSED: '0' },
  ],
  502: [],
};
async function fakeFetch(url, opt = {}) {
  const u = new URL(url);
  aufrufe.push(`${opt.method || 'GET'} ${u.pathname}`);
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  if (opt.headers?.authorization !== 'Bearer tok-pruefung') return json(401, { MESSAGE: 'OAuth verification failed' });
  if (u.pathname.endsWith('/club_management/member/all')) return json(200, { SUCCESS: true, MESSAGE: { MEMBERS: [] } });
  if (u.pathname.endsWith('/licensemanager/reviews/host/exams')) return json(200, { SUCCESS: true, MESSAGE: exams });
  const m = /\/licensemanager\/reviews\/host\/exams\/(\d+)$/.exec(u.pathname);
  if (m) return json(200, { SUCCESS: true, MESSAGE: { ...exams.find((e) => e.ID === m[1]), LICENSE_REVIEW_EVENT_PARTICIPATION: teilnehmer[m[1]] } });
  return json(404, {});
}

let t; let admin; let app; let verein;
beforeAll(async () => {
  t = await neueApp({ dokumeFetch: fakeFetch, dokumeUrl: 'https://dokume.test' });
  admin = (await t.login('admin1')).body.access_token;
  app = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientGeheimnis })).body.access_token;
  verein = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
});
afterAll(() => t.schliessen());

const lesen = async () => (await t.api('GET', `/v2/dokume/pruefungen?verein_id=${verein}`, undefined, app)).body.pruefungen;
const detailAufrufe = () => aufrufe.filter((a) => /exams\/\d+$/.test(a)).length;

describe('Prüfungen aus DokuMe', () => {
  it('der Import liest alle Prüfungen mit Prüflingen; Apps lesen sie mit „mit Gürtel“', async () => {
    // Gürtel kann schon gemeldet sein, bevor die Prüfung aus DokuMe gelesen wurde
    const g = await t.api('PUT', '/v2/dokume/pruefungen/501/guertel', { verein_id: verein, prueflinge: [{ djb_id: '901', mit_guertel: true }, { djb_id: '905', mit_guertel: false }] }, app);
    expect(g.status).toBe(200);
    expect(g.body).toEqual({ gemeldet: 2 });

    const r = await t.api('POST', '/mitglieder/import-dokume', { token: 'tok-pruefung', profil: 55758 }, admin);
    expect(r.status).toBe(200);
    expect(r.body.pruefungen).toEqual({ pruefungen: 2, gelesen: 2 });
    const p = await lesen();
    expect(p.map((x) => [x.dokume_pruefung_nr, x.pruefung_am, x.abgeschlossen, x.bezahlt])).toEqual([['501', '2026-12-07T17:30', true, true], ['502', '2026-12-03T19:38', false, false]]);
    expect(p[0].prueflinge).toEqual([
      { djb_id: '905', name: 'Ben Fremd', ziel_kyu: 8, bestanden: false, mit_guertel: false },
      { djb_id: '901', name: 'Mia Becker', ziel_kyu: 7, bestanden: true, mit_guertel: true },
    ].sort((a, b) => a.name.localeCompare(b.name)));
  });

  it('erneuter Import liest Prüflinge nur bei geänderter Prüfung; in DokuMe gelöschte verschwinden', async () => {
    await t.api('PUT', '/v2/dokume/pruefungen/502/guertel', { verein_id: verein, prueflinge: [{ djb_id: '907', mit_guertel: true }] }, app);
    const vorher = detailAufrufe();
    exams = [{ ...exams[0], LAST_UPDATE: '2026-12-09 10:00:00' }];
    teilnehmer[501] = [teilnehmer[501][0]];
    const r = await t.api('POST', '/mitglieder/import-dokume', { token: 'tok-pruefung', profil: 55758 }, admin);
    expect(r.body.pruefungen).toEqual({ pruefungen: 1, gelesen: 1 });
    expect(detailAufrufe()).toBe(vorher + 1);
    const p = await lesen();
    expect(p.map((x) => x.dokume_pruefung_nr)).toEqual(['501']);
    expect(p[0].prueflinge.map((x) => [x.djb_id, x.mit_guertel])).toEqual([['901', true]]); // Gürtel übersteht das Neulesen
    // gelöschte Prüfung nimmt ihre Prüflinge samt Gürtel mit
    expect((await t.pool.query("select count(*)::int as n from dokume_prueflinge where dokume_pruefung_nr = '502'")).rows[0].n).toBe(0);
    const r2 = await t.api('POST', '/mitglieder/import-dokume', { token: 'tok-pruefung', profil: 55758 }, admin);
    expect(r2.body.pruefungen).toEqual({ pruefungen: 1, gelesen: 0 });
  });

  it('Gürtel melden: Änderung überschreibt; ohne App-Token oder mit falschen Daten abgelehnt', async () => {
    await t.api('PUT', '/v2/dokume/pruefungen/501/guertel', { verein_id: verein, prueflinge: [{ djb_id: '901', mit_guertel: false }] }, app);
    expect((await lesen())[0].prueflinge[0].mit_guertel).toBe(false);
    expect((await t.api('PUT', '/v2/dokume/pruefungen/501/guertel', { verein_id: verein, prueflinge: [{ djb_id: '901', mit_guertel: true }] }, admin)).status).toBeGreaterThanOrEqual(400);
    // Meldung zu einer noch nicht gelesenen Prüfung bleibt bis zum Import unsichtbar
    await t.api('PUT', '/v2/dokume/pruefungen/777/guertel', { verein_id: verein, prueflinge: [{ djb_id: '901', mit_guertel: true }] }, app);
    expect((await lesen()).map((x) => x.dokume_pruefung_nr)).toEqual(['501']);
    expect((await t.api('PUT', '/v2/dokume/pruefungen/abc/guertel', { verein_id: verein, prueflinge: [] }, app)).status).toBe(400);
    expect((await t.api('GET', `/v2/dokume/pruefungen?verein_id=${verein}`, undefined, admin)).status).toBeGreaterThanOrEqual(400);
  });
});
