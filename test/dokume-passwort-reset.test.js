// Passwort vergessen über DokuMe: neues Passwort erst nach Wartezeit, Warn-Mail mit Abbruch-Link, Sitzungen enden bei Aktivierung
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { CLIENT, neueApp, PW } from './helper.js';

let t;
let jetzt;
const mails = [];
const NEU = 'Neues-Passwort-42';
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const vor = (stunden) => { jetzt = new Date(jetzt.getTime() + stunden * 3600_000); };

beforeAll(async () => {
  t = await neueApp({ uhr: () => jetzt, mailer: { send: async (m) => { mails.push(m); return { ok: true }; } } });
});
afterAll(() => t.schliessen());
beforeEach(() => { jetzt = new Date(); mails.length = 0; });

let nr = 0;
/** Konto über die DokuMe-Registrierung anlegen (hat damit eine DokuMe-ID); Benutzername = Mailadresse. */
async function konto(dokumeId) {
  const name = `reset${++nr}@example.test`;
  const s = await t.api('POST', '/v2/registrierung/start', { anwendung: CLIENT, benutzername: name, passwort: PW });
  const r = await t.api('POST', '/v2/registrierung/dokume', {
    auftrag: s.body.auftrag, person: { dokume_benutzer_id: dokumeId }, verein: { profil: 78000 + nr, name: `JC Reset ${nr}` }, administrator: false,
    konto_vereine: [{ profil: 78000 + nr }],
  });
  expect(r.status).toBe(201);
  return { name, id: r.body.benutzer_id };
}

/** DokuMe-Weg wie die Login-Seite + Erweiterung: Start, dann POST /v2/registrierung/dokume mit dem Auftrag. */
async function beantragen(dokumeId, passwort = NEU) {
  const s = await t.api('POST', '/v2/passwort-vergessen/dokume', { passwort_neu: passwort });
  expect(s.status).toBe(201);
  const r = await t.api('POST', '/v2/registrierung/dokume', { auftrag: s.body.auftrag, person: { dokume_benutzer_id: dokumeId }, konto_vereine: [{ profil: 1 }] });
  return { s, r, stand: await t.api('GET', `/v2/registrierung/stand?auftrag=${s.body.auftrag}`) };
}
const abbruchToken = (mail) => /#token=([\w-]+)/.exec(mail.text)[1];

it('Antrag: altes Passwort gilt weiter, Mail ohne Passwort mit Datum und Abbruch-Link; Stand fertig', async () => {
  const k = await konto('81001');
  const { r, stand } = await beantragen('81001');
  expect(r.status).toBe(201);
  expect(r.body).toMatchObject({ passwort_zuruecksetzen: true, vereine: [] });
  expect(new Date(r.body.wirksam_ab).getTime()).toBe(jetzt.getTime() + 24 * 3600_000);
  expect(stand.body).toEqual({ status: 'fertig', passwort_zuruecksetzen: true, wirksam_ab: r.body.wirksam_ab });
  expect((await q('select status from dokume_passwort_antraege where benutzer_id = $1', [k.id]))).toEqual([{ status: 'offen' }]);
  expect((await t.login(k.name)).status).toBe(200);
  expect((await t.login(k.name, {}, NEU)).status).toBe(401);
  expect(mails).toHaveLength(1);
  expect(mails[0].to).toBe(k.name);
  expect(mails[0].text).not.toContain(NEU);
  expect(mails[0].text).toMatch(/gilt ab \d\d\.\d\d\.\d{4}, \d\d:\d\d Uhr/);
  expect(mails[0].text).toContain('/dokume-zuruecksetzen-abbrechen#token=');
});

it('Aktivierung nach Frist beim Login: neues Passwort gilt sofort, altes nicht mehr, Sitzungen enden, Fehlversuche zurück', async () => {
  const k = await konto('81002');
  const alt = await t.login(k.name);
  expect(alt.status).toBe(200);
  await beantragen('81002');
  await t.login(k.name, {}, 'falsch-falsch-1');
  vor(23);
  expect((await t.login(k.name, {}, NEU)).status).toBe(401); // Frist noch nicht um
  vor(1);
  const neu = await t.login(k.name, {}, NEU);
  expect(neu.status).toBe(200);
  const [b] = await q('select fehlversuche, muss_passwort_aendern from benutzer where id = $1', [k.id]);
  expect(b).toEqual({ fehlversuche: 0, muss_passwort_aendern: false });
  expect((await t.login(k.name)).status).toBe(401);
  expect((await t.refresh(alt.body.refresh_token)).status).toBe(401); // alte Sitzung beendet
  expect((await t.refresh(neu.body.refresh_token)).status).toBe(200);
  expect((await q('select status from dokume_passwort_antraege where benutzer_id = $1', [k.id]))).toEqual([{ status: 'aktiviert' }]);
});

it('Abbruch per Mail-Link: Antrag verworfen, altes Passwort bleibt auch nach Fristablauf; Link nur einmal', async () => {
  const k = await konto('81003');
  await beantragen('81003');
  const token = abbruchToken(mails[0]);
  const a = await t.api('POST', '/v2/passwort-vergessen/dokume/abbrechen', { token });
  expect(a.status).toBe(200);
  expect(a.body).toEqual({ ok: true, abgebrochen: true });
  expect((await t.api('POST', '/v2/passwort-vergessen/dokume/abbrechen', { token })).body.code).toBe('link_ungueltig');
  vor(25);
  expect((await t.login(k.name, {}, NEU)).status).toBe(401);
  expect((await t.login(k.name)).status).toBe(200);
  expect((await q('select status from dokume_passwort_antraege where benutzer_id = $1', [k.id]))).toEqual([{ status: 'abgebrochen' }]);
});

it('fremde oder fehlende DokuMe-ID: gleiche Antwort, kein Antrag, keine Mail', async () => {
  const k = await konto('81004');
  const { r, stand } = await beantragen('99999999');
  expect(r.status).toBe(201);
  expect(r.body).toMatchObject({ passwort_zuruecksetzen: true, vereine: [] });
  expect(stand.body.status).toBe('fertig');
  expect(mails).toHaveLength(0);
  expect((await q('select count(*)::int n from dokume_passwort_antraege where benutzer_id = $1', [k.id]))[0].n).toBe(0);
  // leere DokuMe-ID passt zu keinem Konto (Konten ohne hinterlegte ID kommen nie in Frage)
  expect((await beantragen('')).r.status).toBe(201);
  expect(mails).toHaveLength(0);
  // Auftrag ungültig / zu kurzes Passwort
  expect((await t.api('POST', '/v2/registrierung/dokume', { auftrag: 'x'.repeat(30), person: { dokume_benutzer_id: '81004' }, konto_vereine: [{ profil: 1 }] })).body.code).toBe('auftrag_ungueltig');
  expect((await t.api('POST', '/v2/passwort-vergessen/dokume', { passwort_neu: 'kurz' })).body.code).toBe('passwort_zu_kurz');
});

it('neuer Antrag ersetzt den offenen (alter Abbruch-Link ungültig); höchstens 3 je Tag', async () => {
  const k = await konto('81005');
  await beantragen('81005', 'Erstes-Passwort-1');
  const altToken = abbruchToken(mails[0]);
  await beantragen('81005');
  expect((await q('select status from dokume_passwort_antraege where benutzer_id = $1 order by beantragt_am, status', [k.id])).map((x) => x.status).sort()).toEqual(['offen', 'verworfen']);
  expect((await t.api('POST', '/v2/passwort-vergessen/dokume/abbrechen', { token: altToken })).body.code).toBe('link_ungueltig');
  vor(1); await beantragen('81005');
  vor(1); const vierter = await beantragen('81005', 'Viertes-Passwort-4');
  expect(vierter.r.status).toBe(201); // gleiche Antwort, aber nichts angelegt
  expect(mails).toHaveLength(3);
  vor(24);
  expect((await t.login(k.name, {}, 'Viertes-Passwort-4')).status).toBe(401);
  expect((await t.login(k.name, {}, NEU)).status).toBe(200);
});

it('Mail-Reset verwirft einen offenen DokuMe-Antrag', async () => {
  const k = await konto('81006');
  await beantragen('81006');
  await t.api('POST', '/auth/passwort-vergessen', { kennung: k.name });
  const token = /#token=([\w-]+)/.exec(mails.find((m) => m.subject === 'Passwort zurücksetzen').text)[1];
  expect((await t.api('POST', '/auth/passwort-zuruecksetzen', { token, passwort_neu: 'Mail-Passwort-7' })).status).toBe(200);
  expect((await q('select status from dokume_passwort_antraege where benutzer_id = $1', [k.id]))).toEqual([{ status: 'verworfen' }]);
  vor(25);
  expect((await t.login(k.name, {}, NEU)).status).toBe(401);
  expect((await t.login(k.name, {}, 'Mail-Passwort-7')).status).toBe(200);
});
