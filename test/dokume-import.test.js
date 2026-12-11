// POST /mitglieder/import-dokume – Mitglieder direkt aus DokuMe (DJB-Portal), gegen ein nachgebautes DokuMe
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT, cfgDefault, neueApp } from './helper.js';

const dm = (id, vn, nn, geb, lizenzen, active = '1') => ({
  ID: String(id), ACTIVE: active,
  CLUB_MANAGEMENT_FIELD_VALUES: { field_10459: vn, field_10461: nn, field_10465: geb, field_0_2_LICENSE: lizenzen },
});
const MITGLIEDER = [
  dm(901, 'Mia', 'Becker', '2016-04-12', ['Judopass (J-0151281)', '8. Kyu - Weiß-Gelb (KYU-1)', '6. Kyu - Gelb-Orange (KYU-2)']),
  dm(902, 'Anton', 'Admin', '1975-01-30', ['Judopass (J-0000005)', '3. Dan - Schwarz (DAN-3)', 'Graduierungslizenz - NW (GL-7)']),
  dm(903, 'Alt', 'Inaktiv', '1990-01-01', ['Judopass (J-9)'], '0'),
];
const aufrufe = [];
/** Antwort auf den Export: null = 404 (wie bisher), 'queued', oder CSV-Text */
let exportAntwort = null;
async function fakeFetch(url, opt = {}) {
  const u = new URL(url);
  aufrufe.push(`${opt.method || 'GET'} ${u.pathname}`);
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  if (u.pathname.endsWith('/oauth2/login')) {
    return new URLSearchParams(opt.body).get('password') === 'geheim' ? json(200, { access_token: 'tok-dokume-1', id: 7 }) : json(401, { error: 'invalid' });
  }
  if (opt.headers?.authorization !== 'Bearer tok-dokume-1') return json(401, { MESSAGE: 'OAuth verification failed' });
  if (u.pathname.endsWith('/functions.php/groups')) return json(200, { SUCCESS: true, MESSAGE: [{ NAME: 'JC Demo e.V.', USERINTERFACE_ID: '55758' }, { NAME: 'DJB - KeyUser', USERINTERFACE_ID: '1' }] });
  if (u.pathname.endsWith('/general/access/info')) {
    return json(200, { SUCCESS: true, MESSAGE: { APPS: opt.headers['X-DOKUME-PROFILEID'] === '55758' ? [{ LINK: 'licenses_reviews' }] : [] } });
  }
  if (u.pathname.endsWith('/billing/finance/customer/balance/at/48958')) {
    return json(200, { SUCCESS: true, MESSAGE: [
      { BALANCE: '27', PRODUCT_ID: { ID: '11', NAME: 'Kyumarke' } },
      { BALANCE: '15', PRODUCT_ID: { ID: '12', NAME: '8. Kyu' } },
      { BALANCE: '15', PRODUCT_ID: { ID: '21', NAME: 'Beitragsmarke', YEAR: '2026' } },
      { BALANCE: '23', PRODUCT_ID: { ID: '20', NAME: 'Beitragsmarke', YEAR: '2025' } },
    ] });
  }
  if (u.pathname.endsWith('/club_management/member/export')) {
    if (exportAntwort === 'queued') return { ...json(200, { SUCCESS: true, MESSAGE: 'queued' }), headers: new Headers({ 'content-type': 'application/json' }) };
    if (exportAntwort) return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/csv; charset=utf-8' }), text: async () => exportAntwort };
  }
  if (u.pathname.endsWith('/club_management/member/all')) return json(200, { SUCCESS: true, MESSAGE: { MEMBERS: MITGLIEDER } });
  return json(404, {});
}

let t; let admin; let verein;
beforeAll(async () => {
  t = await neueApp({ dokumeFetch: fakeFetch, dokumeUrl: 'https://dokume.test' });
  admin = (await t.login('admin1')).body.access_token;
  verein = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
});
afterAll(() => t.schliessen());

const imp = (body, tok = admin) => t.api('POST', '/mitglieder/import-dokume', body, tok);

describe('Import direkt aus DokuMe', () => {
  it('falsches Passwort → 401; Trockenlauf ändert nichts', async () => {
    expect((await imp({ benutzer: 'a@b.de', passwort: 'falsch' })).body.code).toBe('dokume_login');
    const r = await imp({ benutzer: 'a@b.de', passwort: 'geheim', pruefen: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ trockenlauf: true, profil: 55758, mitglieder: { neu: 1, aktualisiert: 0 } });
    expect((await t.pool.query(`select count(*)::int n from mitglieder where verein_id = $1 and djb_id = '901'`, [verein])).rows[0].n).toBe(0);
  });

  it('Mitglieder, Graduierungen, Judopass und Graduierungslizenz; Konto wird mit dem Mitglied gleichen Namens verbunden', async () => {
    // Anton Admin gibt es schon (Seed, ohne DJB-ID) → Konfliktliste statt Dublette; ohne Geburtsdatum-Treffer wäre er neu
    const r = await imp({ token: 'tok-dokume-1' });
    expect(r.status).toBe(200);
    expect(r.body.mitglieder.neu).toBe(1); // Mia; Inaktive entfallen
    const mia = (await t.pool.query(`select id from mitglieder where verein_id = $1 and djb_id = '901'`, [verein])).rows[0];
    const grads = (await t.pool.query(`select art, stufe, urkunden_nr from graduierungen where mitglied_id = $1 order by stufe desc`, [mia.id])).rows;
    expect(grads).toEqual([{ art: 'kyu', stufe: 8, urkunden_nr: 'KYU-1' }, { art: 'kyu', stufe: 6, urkunden_nr: 'KYU-2' }]);
    const pass = (await t.pool.query(`select nummer from lizenzen where mitglied_id = $1 and art = 'judopass'`, [mia.id])).rows;
    expect(pass).toEqual([{ nummer: 'J-0151281' }]);
    expect(aufrufe.some((a) => /\/pay\b/.test(a))).toBe(false);
  });

  it('Konto ohne Mitglied → nach dem Import mit dem gleichnamigen Mitglied verbunden; Prüferlizenz kommt mit', async () => {
    // admin1 (Anton Admin) vom Mitglied lösen und das Seed-Mitglied entfernen: der Import legt ihn neu an und verbindet das Konto
    await t.pool.query(`update benutzer_vereine set mitglied_id = null where verein_id = $1 and benutzer_id = (select id from benutzer where benutzername = 'admin1')`, [verein]);
    await t.pool.query(`update mitglieder set geloescht_am = now() where verein_id = $1 and vorname = 'Anton' and nachname = 'Admin' and djb_id is null`, [verein]);
    const r = await imp({ token: 'tok-dokume-1' });
    expect(r.body.konten_verknuepft).toBe(1);
    const z = (await t.pool.query(
      `select m.djb_id from benutzer_vereine bv join mitglieder m on m.id = bv.mitglied_id where bv.verein_id = $1 and bv.benutzer_id = (select id from benutzer where benutzername = 'admin1')`, [verein])).rows[0];
    expect(z.djb_id).toBe('902');
    const gl = (await t.pool.query(`select art, nummer from lizenzen where mitglied_id = (select id from mitglieder where djb_id = '902' and verein_id = $1) and art = 'graduierungslizenz'`, [verein])).rows;
    expect(gl).toEqual([{ art: 'graduierungslizenz', nummer: 'GL-7' }]);
    // Recht „pruefer“ hängt an der Lizenz: admin1 bekommt es, pruefer1 (Mitglied ohne Graduierungslizenz) verliert es
    expect(r.body.pruefer.erteilt).toBe(1); // pruefer1 wurde schon beim ersten Import entzogen
    const recht = async (bn) => (await t.pool.query(
      `select count(*)::int n from benutzer_rechte br join rechte r on r.id = br.recht_id join benutzer b on b.id = br.benutzer_id
        where b.benutzername = $1 and br.verein_id = $2 and r.schluessel = 'pruefer' and br.geloescht_am is null`, [bn, verein])).rows[0].n;
    expect(await recht('admin1')).toBe(1);
    expect(await recht('pruefer1')).toBe(0);
    expect((await t.login('pruefer1')).body.access_token).toBeTruthy();
    expect((await imp({ token: 'tok-dokume-1' })).body.pruefer).toEqual({ erteilt: 0, entzogen: 0 }); // stabil
  });

  it('Rechte: Trainer ohne mitglieder:import → 403; App per Client-Credentials mit freigegebenem Verein → 200', async () => {
    const trainer = (await t.login('trainer1')).body.access_token;
    expect((await imp({ token: 'tok-dokume-1' }, trainer)).body.code).toBe('scope_fehlt');
    const appTok = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientSecret })).body.access_token;
    expect((await imp({ token: 'tok-dokume-1', verein_id: verein, pruefen: true }, appTok)).status).toBe(200);
    expect((await imp({ token: 'tok-dokume-1', pruefen: true }, appTok)).body.code).toBe('verein_fehlt');
  });
});

describe('Import aus dem DokuMe-Export (Prüfungsdatum je Graduierung)', () => {
  it('übernimmt Nr. und Datum jeder Graduierung aus dem Export, auch nachträglich bei vorhandenen Graduierungen', async () => {
    exportAntwort = 'ID;Vorname;Nachname;Geburtsdatum;8. Kyu - Weiß-Gelb Nr.;8. Kyu - Weiß-Gelb Datum;6. Kyu - Gelb-Orange Nr.;6. Kyu - Gelb-Orange Datum;Judopass Nr.\n'
      + '901;Mia;Becker;12.04.2016;KYU-1;15.06.2023;KYU-2;20.11.2025;J-0151281\n';
    const r = await imp({ token: 'tok-dokume-1' });
    expect(r.status).toBe(200);
    expect(r.body.quelle).toBe('export');
    const mia = (await t.pool.query(`select id from mitglieder where verein_id = $1 and djb_id = '901'`, [verein])).rows[0];
    const grads = (await t.pool.query(`select stufe, urkunden_nr, to_char(datum, 'YYYY-MM-DD') datum from graduierungen where mitglied_id = $1 and geloescht_am is null order by stufe desc`, [mia.id])).rows;
    expect(grads).toEqual([{ stufe: 8, urkunden_nr: 'KYU-1', datum: '2023-06-15' }, { stufe: 6, urkunden_nr: 'KYU-2', datum: '2025-11-20' }]);
  });

  it('Export nur in der Warteschlange („queued“) → Mitgliederliste ohne Daten, vorhandene Daten bleiben', async () => {
    exportAntwort = 'queued';
    const r = await imp({ token: 'tok-dokume-1' });
    expect(r.status).toBe(200);
    expect(r.body.quelle).toBe('liste');
    const mia = (await t.pool.query(`select id from mitglieder where verein_id = $1 and djb_id = '901'`, [verein])).rows[0];
    const d8 = (await t.pool.query(`select to_char(datum, 'YYYY-MM-DD') d from graduierungen where mitglied_id = $1 and stufe = 8 and geloescht_am is null`, [mia.id])).rows[0].d;
    expect(d8).toBe('2023-06-15');
    exportAntwort = null;
  });
});

describe('Guthaben aus DokuMe', () => {
  it('der Import speichert alle Guthabenarten des Vereins; Apps lesen sie über GET /v2/dokume/guthaben', async () => {
    const r = await imp({ token: 'tok-dokume-1' });
    expect(r.status).toBe(200);
    expect(r.body.guthaben).toEqual({ arten: 4 });
    const app = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientSecret })).body.access_token;
    const g = await t.api('GET', `/v2/dokume/guthaben?verein_id=${verein}`, undefined, app);
    expect(g.status).toBe(200);
    expect(g.body.guthaben.map((x) => [x.name, x.zusatz, x.menge])).toEqual([
      ['8. Kyu', null, 15], ['Beitragsmarke', '2025', 23], ['Beitragsmarke', '2026', 15], ['Kyumarke', null, 27],
    ]);
    expect(typeof g.body.stand_am).toBe('string');
    // ohne App-Token (Benutzer) kein Zugriff
    expect((await t.api('GET', `/v2/dokume/guthaben?verein_id=${verein}`, undefined, admin)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('Daten von der Browser-Erweiterung (kein DokuMe-Aufruf im Server)', () => {
  it('App liefert Mitglieder + Guthaben → Import ohne Aufruf an DokuMe; ohne profil oder Daten → 400', async () => {
    const appTok = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientSecret })).body.access_token;
    const vorher = aufrufe.length;
    const r = await imp({
      verein_id: verein, profil: 55758,
      daten: { mitglieder: [...MITGLIEDER, dm(904, 'Lea', 'Neu', '2015-02-03', ['Judopass (J-0000904)', '7. Kyu - Gelb (KYU-9)'])], guthaben: [{ BALANCE: '5', PRODUCT_ID: { ID: '11', NAME: 'Kyumarke' } }] },
    }, appTok);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ profil: 55758, quelle: 'liste', guthaben: { arten: 1 } });
    expect(aufrufe.length).toBe(vorher);
    expect((await t.pool.query(`select count(*)::int n from mitglieder where verein_id = $1 and djb_id = '904'`, [verein])).rows[0].n).toBe(1);
    expect((await imp({ verein_id: verein, daten: { mitglieder: [] } }, appTok)).status).toBe(400);
    expect((await imp({ verein_id: verein, profil: 55758, daten: {} }, appTok)).status).toBe(400);
  });
});

describe('DokuMe-Vereinsnummer am Verein (vereine.dokume_profil)', () => {
  it('der erste Import verknüpft; Apps lesen sie über GET /v2/dokume/verein; ein anderer DokuMe-Verein → 409', async () => {
    const appTok = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientSecret })).body.access_token;
    const v = await t.api('GET', `/v2/dokume/verein?verein_id=${verein}`, undefined, appTok);
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ verein_id: verein, dokume_profil: 55758 }); // aus den Importen oben
    const r = await imp({ verein_id: verein, profil: 99999, daten: { mitglieder: MITGLIEDER } }, appTok);
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('dokume_fremder_verein');
    // dieselbe Nummer an einem zweiten Verein → 409
    const zweiter = (await t.pool.query(`insert into vereine (name, ist_mandant, verband_id) select 'Zweiter', true, verband_id from vereine where id = $1 returning id`, [verein])).rows[0].id;
    await expect(t.pool.query('update vereine set dokume_profil = 55758 where id = $1', [zweiter])).rejects.toThrow();
    expect((await t.api('GET', `/v2/dokume/verein?verein_id=${verein}`, undefined, admin)).status).toBeGreaterThanOrEqual(400);
  });
});

describe('Zahlerdaten für die Abrechnung (Scope zahler:dokume)', () => {
  const appToken = async () => (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientSecret })).body.access_token;
  const EXPORT = 'ID;Vorname;Nachname;Geburtsdatum;Email;Kontoinhaber;IBAN (SEPA);Anmelde-Datum;Beitragsart;Judopass Nr.\n'
    + '901;Mia;Becker;12.04.2016;eltern@example.de;Eva Becker;DE89 3704 0044 0532 0130 00;15.08.2020;1. Kind;J-0151281\n';
  it('ohne Scope: keine Zahlerdaten; mit Scope: nur Zahler- und Zuordnungsspalten, nichts davon gespeichert', async () => {
    exportAntwort = EXPORT;
    let r = await imp({ token: 'tok-dokume-1', verein_id: verein }, await appToken());
    expect(r.status).toBe(200);
    expect(r.body.zahler).toBeUndefined();
    await t.pool.query(`update anwendungen set scopes = array_append(scopes, 'zahler:dokume'), client_scopes = array_append(client_scopes, 'zahler:dokume') where schluessel = $1`, [CLIENT]);
    r = await imp({ token: 'tok-dokume-1', verein_id: verein }, await appToken());
    expect(r.body.zahler).toEqual([{ ID: '901', Vorname: 'Mia', Nachname: 'Becker', Geburtsdatum: '12.04.2016', Email: 'eltern@example.de', Kontoinhaber: 'Eva Becker', 'IBAN (SEPA)': 'DE89 3704 0044 0532 0130 00', 'Anmelde-Datum': '15.08.2020', Beitragsart: '1. Kind' }]);
    const iban = (await t.pool.query(`select count(*)::int n from konten where iban_maske like '%3000'`)).rows[0].n;
    expect(iban).toBe(0);
    exportAntwort = null; // nur Mitgliederliste → keine Zahlerdaten verfügbar
    r = await imp({ token: 'tok-dokume-1', verein_id: verein }, await appToken());
    expect(r.body.quelle).toBe('liste');
    expect(r.body.zahler).toBeNull();
    await t.pool.query(`update anwendungen set scopes = array_remove(scopes, 'zahler:dokume'), client_scopes = array_remove(client_scopes, 'zahler:dokume') where schluessel = $1`, [CLIENT]);
  });
});
