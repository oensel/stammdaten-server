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
  expect((await q(`select count(*)::int n from protokoll where aktion = 'verein_angelegt' and objekt_id = $1`, [r.body.verein_id]))[0].n).toBe(1);
  expect((await dokume(s.body.auftrag)).body.code).toBe('auftrag_ungueltig');
});

it('Mitglied ohne Admin-Rolle: kommt in den bestehenden Verein; ein unbekannter Verein wird angelegt (Rolle mitglied)', async () => {
  let s = await start('ben');
  const r = await dokume(s.body.auftrag, { person: { dokume_benutzer_id: '70002', vorname: 'Ben' }, administrator: false });
  expect(r.body).toMatchObject({ verein_neu: false, rolle: 'mitglied' });
  s = await start('cleo');
  const x = await dokume(s.body.auftrag, { person: { dokume_benutzer_id: '70003' }, administrator: false, verein: { profil: 77002, name: 'JC Unbekannt' }, konto_vereine: [{ profil: 77002 }] });
  expect(x.body).toMatchObject({ verein: 'JC Unbekannt', verein_neu: true, rolle: 'mitglied' });
});

it('alle Vereine des DokuMe-Kontos: vorhandene verknüpfen, fehlende anlegen, Rolle je Verein, Stammverein = Heimatverein', async () => {
  const s = await start('fritz@example.org');
  const r = await t.api('POST', '/v2/registrierung/dokume', {
    auftrag: s.body.auftrag, person: { dokume_benutzer_id: '70010', vorname: 'Fritz', nachname: 'Viel' },
    vereine: [
      { profil: 77001, name: 'JC Neustadt', administrator: false },
      { profil: 77003, name: 'JSV Altdorf', vereinsnummer: 'V-1003', lv: 'NWJV', administrator: true },
      { profil: 77004, name: 'TSV Mitte', administrator: false },
    ],
    stammverein: 77003,
    konto_vereine: [{ profil: 77001 }, { profil: 77003 }, { profil: 77004 }, { profil: 77005 }],
  });
  expect(r.status).toBe(201);
  expect(r.body).toMatchObject({ verein: 'JSV Altdorf', verein_neu: true, rolle: 'admin' });
  expect(r.body.vereine.map((v) => [v.verein, v.neu, v.rolle, v.stammverein])).toEqual([
    ['JC Neustadt', false, 'mitglied', false], ['JSV Altdorf', true, 'admin', true], ['TSV Mitte', true, 'mitglied', false]]);
  const b = (await q(`select email, heimatverein_id from benutzer where benutzername = 'fritz@example.org'`))[0];
  expect(b).toEqual({ email: 'fritz@example.org', heimatverein_id: r.body.verein_id });
  const frei = await q(`select count(*)::int n from anwendung_vereine av join anwendungen a on a.id = av.anwendung_id where a.schluessel = $1 and av.verein_id = any($2)`, [CLIENT, r.body.vereine.map((v) => v.verein_id)]);
  expect(frei[0].n).toBe(3);
  const login = await t.login('fritz@example.org');
  expect(login.status).toBe(200);
});

it('Stammverein muss übernommen werden; Vereine nur aus dem eigenen DokuMe-Konto', async () => {
  let s = await start('gina');
  const basis = { person: { dokume_benutzer_id: '70011' }, vereine: [{ profil: 77006, name: 'A', administrator: true }], konto_vereine: [{ profil: 77006 }] };
  expect((await t.api('POST', '/v2/registrierung/dokume', { auftrag: s.body.auftrag, ...basis, stammverein: 77007 })).body.code).toBe('stammverein_ungueltig');
  s = await start('gina');
  expect((await t.api('POST', '/v2/registrierung/dokume', { auftrag: s.body.auftrag, ...basis, konto_vereine: [{ profil: 1 }] })).body.code).toBe('dokume_verein_fremd');
  expect(await q(`select 1 from vereine where dokume_profil = 77006`)).toEqual([]);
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

it('Daten gleich mitholen: Import-Auftrag nur für Admin-Vereine ohne Import bzw. älter als 7 Tage; einmal verwendbar', async () => {
  const s = await start('hanna@example.org');
  const r = await t.api('POST', '/v2/registrierung/dokume', {
    auftrag: s.body.auftrag, person: { dokume_benutzer_id: '70020', vorname: 'Hanna' },
    vereine: [{ profil: 77101, name: 'JC Import', administrator: true }, { profil: 77102, name: 'JC Nur Mitglied', administrator: false }],
    konto_vereine: [{ profil: 77101 }, { profil: 77102 }],
  });
  expect(r.status).toBe(201);
  const [adm, mit] = r.body.vereine;
  expect(adm.import_auftrag).toEqual(expect.any(String));
  expect(mit.import_auftrag).toBeUndefined();
  expect((await t.api('GET', `/v2/registrierung/stand?auftrag=${s.body.auftrag}`)).body.vereine[0].import_auftrag).toBeUndefined();
  const imp = (auftrag, body) => t.app.inject({ method: 'POST', url: '/mitglieder/import-dokume', headers: { 'x-dokume-import': auftrag }, payload: body })
    .then((x) => ({ status: x.statusCode, body: JSON.parse(x.body) }));
  const daten = { mitglieder: [{ ID: '990', ACTIVE: '1', CLUB_MANAGEMENT_FIELD_VALUES: { field_10459: 'Ida', field_10461: 'Import', field_10465: '2014-05-06', field_0_2_LICENSE: ['Judopass (J-0000990)'] } }],
    guthaben: [{ BALANCE: '7', PRODUCT_ID: { ID: '11', NAME: 'Kyumarke' } }] };
  expect((await imp(adm.import_auftrag, { profil: 77102, daten })).body.code).toBe('import_ungueltig'); // anderer Verein (Auftrag verbraucht)
  const s2 = await start('ina@example.org');
  const r2 = await t.api('POST', '/v2/registrierung/dokume', {
    auftrag: s2.body.auftrag, person: { dokume_benutzer_id: '70021' }, vereine: [{ profil: 77101, name: 'JC Import', administrator: true }], konto_vereine: [{ profil: 77101 }],
  });
  const ok = await imp(r2.body.vereine[0].import_auftrag, { profil: 77101, daten });
  expect(ok.status).toBe(200);
  expect(ok.body.guthaben).toEqual({ arten: 1 });
  expect((await q(`select count(*)::int n from mitglieder where verein_id = $1`, [adm.verein_id]))[0].n).toBe(1);
  expect((await q(`select dokume_import_am is not null as da from vereine where id = $1`, [adm.verein_id]))[0].da).toBe(true);
  expect((await imp(r2.body.vereine[0].import_auftrag, { profil: 77101, daten })).body.code).toBe('auftrag_ungueltig');
  // frischer Import → die nächste Registrierung holt nichts; nach 7 Tagen wieder
  const s3 = await start('jan@example.org');
  const r3 = await t.api('POST', '/v2/registrierung/dokume', {
    auftrag: s3.body.auftrag, person: { dokume_benutzer_id: '70022' }, vereine: [{ profil: 77101, name: 'JC Import', administrator: true }], konto_vereine: [{ profil: 77101 }],
  });
  expect(r3.body.vereine[0].import_auftrag).toBeUndefined();
  await q(`update vereine set dokume_import_am = now() - interval '8 days' where id = $1`, [adm.verein_id]);
  const s4 = await start('kai@example.org');
  const r4 = await t.api('POST', '/v2/registrierung/dokume', {
    auftrag: s4.body.auftrag, person: { dokume_benutzer_id: '70023' }, vereine: [{ profil: 77101, name: 'JC Import', administrator: true }], konto_vereine: [{ profil: 77101 }],
  });
  expect(r4.body.vereine[0].import_auftrag).toEqual(expect.any(String));
});
