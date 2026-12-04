// Registrierung über DokuMe (Kyu-Manager-Pro docs/PLAN-dokume-abgleich.md, Schritt 3): Konto + ggf. Verein ohne Freigabe
import { afterAll, beforeAll, expect, it } from 'vitest';
import { CLIENT, neueApp, PW } from './helper.js';

let t;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeAll(async () => { t = await neueApp(); });
afterAll(() => t.schliessen());

const start = (benutzername, extra = {}) => t.api('POST', '/v2/registrierung/start', { anwendung: CLIENT, benutzername, passwort: PW, ...extra });
const dokume = (auftrag, extra = {}) => t.api('POST', '/v2/registrierung/dokume', {
  auftrag, person: { dokume_benutzer_id: '70001', vorname: 'Anna', nachname: 'Admin' },
  verein: { profil: 77001, name: 'JC Neustadt', vereinsnummer: 'V-000999' }, administrator: true,
  konto_vereine: [{ profil: 77001, name: 'JC Neustadt' }], ...extra,
});

it('DokuMe-Administrator: Verein und Konto entstehen sofort, Admin-Rolle, App freigegeben, Anmeldung klappt; Auftrag einmal', async () => {
  const s = await start('anna');
  expect(s.status).toBe(201);
  expect((await t.api('GET', `/v2/registrierung/stand?auftrag=${s.body.auftrag}`)).body.status).toBe('offen');
  const r = await dokume(s.body.auftrag);
  expect(r.status).toBe(201);
  expect(r.body).toMatchObject({ benutzername: 'anna', verein: 'JC Neustadt', verein_neu: true, rolle: 'admin' });
  expect((await q('select dokume_profil, vereinsnummer from vereine where id = $1', [r.body.verein_id]))[0]).toEqual({ dokume_profil: 77001, vereinsnummer: 'V-000999' });
  expect((await t.api('GET', `/v2/registrierung/stand?auftrag=${s.body.auftrag}`)).body).toMatchObject({ status: 'fertig', benutzername: 'anna' });
  const login = await t.login('anna');
  expect(login.status).toBe(200);
  expect(login.body.benutzer.vereine).toMatchObject([{ id: r.body.verein_id, rolle: 'admin' }]);
  expect((await q(`select count(*)::int n from audit_log where aktion = 'verein_angelegt' and objekt_id = $1`, [r.body.verein_id]))[0].n).toBe(1);
  expect((await dokume(s.body.auftrag)).body.code).toBe('auftrag_ungueltig');
});

it('Mitglied ohne Admin-Rolle: kommt in den bestehenden Verein; ist der Verein unbekannt → 409', async () => {
  let s = await start('ben');
  const r = await dokume(s.body.auftrag, { person: { dokume_benutzer_id: '70002', vorname: 'Ben' }, administrator: false });
  expect(r.body).toMatchObject({ verein_neu: false, rolle: 'mitglied' });
  s = await start('cleo');
  const x = await dokume(s.body.auftrag, { person: { dokume_benutzer_id: '70003' }, administrator: false, verein: { profil: 77002, name: 'Unbekannt' }, konto_vereine: [{ profil: 77002 }] });
  expect(x.body.code).toBe('verein_nicht_registriert');
  expect(await q(`select 1 from benutzer where benutzername = 'cleo'`)).toEqual([]);
});

it('Verein nicht im DokuMe-Konto, doppeltes DokuMe-Konto, vergebener Benutzername, falscher Auftrag', async () => {
  let s = await start('dora');
  expect((await dokume(s.body.auftrag, { person: { dokume_benutzer_id: '70004' }, konto_vereine: [{ profil: 1 }] })).body.code).toBe('dokume_verein_fremd');
  s = await start('dora');
  expect((await dokume(s.body.auftrag)).body.code).toBe('konto_vorhanden'); // 70001 = anna
  expect((await start('anna')).body.code).toBe('schon_vorhanden');
  expect((await dokume('x'.repeat(43))).body.code).toBe('auftrag_ungueltig');
  expect((await start('emil', { anwendung: 'gibt-es-nicht' })).status).toBe(404);
});

it('mit NUR_DOKUME_REGISTRIERUNG (Standard): QR-Selbstregistrierung und Einladung für neue Konten → 410', async () => {
  const t2 = await neueApp({ nurDokumeRegistrierung: true });
  try {
    const admin = (await t2.login('admin1')).body.access_token;
    const verein = (await t2.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
    const code = (await t2.api('POST', `/v2/vereine/${verein}/qr-codes`, {}, admin)).body.token;
    expect((await t2.api('POST', '/v2/auth/registrieren', { token: code, benutzername: 'qrneu', vorname: 'Q', nachname: 'R', passwort: PW })).body.code).toBe('registrierung_nur_dokume');
    const e = await t2.api('POST', '/einladungen', { email: 'ganz-neu@example.org' }, admin);
    expect([e.status, e.body.code]).toEqual([410, 'registrierung_nur_dokume']);
  } finally { await t2.schliessen(); }
});
