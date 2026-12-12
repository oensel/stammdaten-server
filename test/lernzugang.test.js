// Lernzugang: Einladung durch Kyu-Manager-Pro (App-Token) und Einlösen durch Eltern/Kinder (src/module/zugang/lernzugang.js).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CLIENT, cfgDefault, neueApp } from './helper.js';

let t; let verein; let appToken; let mails = [];
beforeAll(async () => {
  t = await neueApp({ mailer: { send: async (m) => { mails.push(m); return { ok: true }; } } });
  verein = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
  const r = await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientGeheimnis });
  appToken = r.body.access_token;
});
afterAll(() => t.schliessen());
beforeEach(() => { mails = []; });

let nr = 7000;
const mitglied = async (vorname, geburtsdatum, email) => {
  const m = (await t.pool.query(
    `insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, email) values ($1,$2,$3,'Lernzugang',$4) returning id, person_id`, [verein, nr++, vorname, email])).rows[0];
  await t.pool.query('update personen set geburtsdatum = $2 where id = $1', [m.person_id, geburtsdatum]);
  return m.id;
};
const einladen = (body, tok = appToken) => t.api('POST', '/v2/lernzugang/einladungen', { verein_id: verein, ...body }, tok);
const tokenAus = (mail) => /#lernzugang=([\w-]+)/.exec(mail.text)[1];
const einloesen = (token, extra = {}) => t.api('POST', '/v2/auth/lernzugang-einloesen', { token, client_id: CLIENT, ...extra });
const claims = async (r) => (await t.pruefe(r.body.access_token)).payload;

describe('Einladung', () => {
  it('Elternteil direkt, Kinder in der Einladung: Mail mit Vornamen, Verknüpfung erst beim Einlösen, Link wiederverwendbar', async () => {
    const mail = 'berger@example.org';
    const papa = await mitglied('Thomas', '1983-03-01', mail), mia = await mitglied('Mia', '2015-05-01', mail), ben = await mitglied('Ben', '2017-08-20', mail);
    const r = await einladen({ email: 'Berger@Example.org', anrede: 'direkt', empfaenger_id: papa, kinder_ids: [mia, ben], elternteil_id: papa });
    expect(r.status).toBe(202);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe(mail);
    expect(mails[0].text).toContain('Hallo Thomas,');
    expect(mails[0].text).toContain('für Mia und Ben');
    expect(mails[0].text).not.toContain('Lernzugang'); // keine Nachnamen
    expect((await t.pool.query(`select count(*)::int n from erziehungsberechtigte where mitglied_id = any($1)`, [[mia, ben]])).rows[0].n).toBe(0);

    const token = tokenAus(mails[0]);
    expect((await t.pool.query(`select count(*)::int n from einmal_tokens where token_hash = $1`, [token])).rows[0].n).toBe(0); // nur Hash
    const e = await einloesen(token);
    expect(e.status).toBe(200);
    expect(e.body.angemeldet).toBe(true);
    const c = await claims(e);
    expect(c.mitglied_id).toBe(papa);
    expect([...c.mitglied_ids].sort()).toEqual([papa, mia, ben].sort());
    expect(c.rolle).toBe('mitglied');
    expect((await t.pool.query(`select count(*)::int n from personen_zugriffe z join mitglieder m on m.person_id = z.person_id where m.id = any($1) and z.art = 'erziehungsberechtigt' and z.umfang = 'lesen'`, [[mia, ben]])).rows[0].n).toBe(0); // Lernzugang: keine Personenakte
    // Auch ein (älterer) Zugriff wirkt für den Lernzugang nicht: keine Adresse/Telefon der Kinder über /ich/personen
    await t.pool.query(`insert into personen_zugriffe (person_id, benutzer_id, art, umfang, erteilt_am) select m.person_id, $2, 'erziehungsberechtigt', 'lesen', now() from mitglieder m where m.id = $1`, [mia, c.sub]);
    const ich = await t.api('GET', '/v2/ich/personen', undefined, e.body.access_token);
    expect(ich.status).toBe(200);
    expect(ich.body.personen.map((p) => p.vorname)).not.toContain('Mia');
    expect(r.body.gueltig_bis).toBeNull(); // ohne Ablauf
    // Erneut öffnen (anderes Gerät): wieder angemeldet, nichts neu verknüpft – ein entzogenes Kind bleibt entzogen
    await t.pool.query(`update erziehungsberechtigte set geloescht_am = now() where mitglied_id = $1`, [ben]);
    const w = await einloesen(token);
    expect(w.status).toBe(200);
    expect((await t.pool.query(`select count(*)::int n from erziehungsberechtigte where mitglied_id = $1 and geloescht_am is null`, [ben])).rows[0].n).toBe(0);
    // Neue Einladung widerruft den alten Link
    expect((await einladen({ email: mail, anrede: 'direkt', empfaenger_id: papa, kinder_ids: [mia], elternteil_id: papa })).status).toBe(202);
    expect((await einloesen(token)).status).toBe(401);
    expect((await einloesen(tokenAus(mails[1]))).status).toBe(200);
  });

  it('Eltern angesprochen: nur das Kind, kein eigenes Mitglied; Cookie bei Web-Clients', async () => {
    const mail = 'sommer@example.org';
    const emma = await mitglied('Emma', '2014-01-01', mail);
    expect((await einladen({ email: mail, anrede: 'eltern', kinder_ids: [emma] })).status).toBe(202);
    expect(mails[0].text).toContain('Liebe Eltern von Emma,');
    const e = await einloesen(tokenAus(mails[0]), { client_typ: 'web' });
    expect(e.status).toBe(200);
    expect(e.body.refresh_token).toBeUndefined();
    expect(String(e.headers['set-cookie'])).toContain('HttpOnly');
    const c = await claims(e);
    expect(c.mitglied_id).toBeNull();
    expect(c.mitglied_ids).toEqual([emma]);
  });

  it('Konto mit Passwort und bestätigter Adresse: Kinder kommen dazu, Anmeldung bleibt normal; unbestätigte Adresse wird abgelehnt', async () => {
    const mail = 'trainer-eltern@example.org';
    const kind = await mitglied('Lea', '2013-02-02', mail);
    await t.pool.query(`update benutzer set email = $1 where benutzername = 'trainer1'`, [mail]);
    expect((await einladen({ email: mail, anrede: 'eltern', kinder_ids: [kind] })).body.code).toBe('konto_unbestaetigt');
    expect(mails).toHaveLength(0);
    await t.pool.query(`update benutzer set email_bestaetigt_am = now() where benutzername = 'trainer1'`);
    expect((await einladen({ email: mail, anrede: 'eltern', kinder_ids: [kind] })).status).toBe(202);
    const e = await einloesen(tokenAus(mails[0]));
    expect(e.body).toEqual({ ok: true, angemeldet: false });
    const c = await claims(await t.login('trainer1'));
    expect(c.mitglied_ids).toContain(kind);
    expect(c.rolle).toBeTruthy(); // bisherige Rolle bleibt
  });

  it('lehnt ab: andere Adresse, fremder Verein, fehlender Scope, ohne Token', async () => {
    const kind = await mitglied('Tom', '2016-06-06', 'tom@example.org');
    expect((await einladen({ email: 'anders@example.org', anrede: 'eltern', kinder_ids: [kind] })).body.code).toBe('email_abweichend');
    expect((await einladen({ email: 'tom@example.org', anrede: 'direkt', kinder_ids: [kind] })).status).toBe(400); // empfaenger_id fehlt
    expect((await t.api('POST', '/v2/lernzugang/einladungen', { verein_id: '00000000-0000-4000-8000-000000000001', email: 'tom@example.org', anrede: 'eltern', kinder_ids: [kind] }, appToken)).status).toBe(403);
    expect((await t.api('POST', '/v2/lernzugang/einladungen', { verein_id: verein, email: 'tom@example.org', anrede: 'eltern', kinder_ids: [kind] })).status).toBe(401);
    await t.pool.query(`update anwendungen set client_scopes = array_remove(client_scopes, 'lernzugang:einladen') where schluessel = $1`, [CLIENT]);
    try { expect((await einladen({ email: 'tom@example.org', anrede: 'eltern', kinder_ids: [kind] })).body.code).toBe('scope_fehlt'); }
    finally { await t.pool.query(`update anwendungen set client_scopes = array_append(client_scopes, 'lernzugang:einladen') where schluessel = $1`, [CLIENT]); }
    expect(mails).toHaveLength(0);
  });

  it('abgelaufener oder erfundener Link: 401', async () => {
    const mail = 'alt@example.org';
    const kind = await mitglied('Ida', '2012-12-12', mail);
    await einladen({ email: mail, anrede: 'eltern', kinder_ids: [kind] });
    await t.pool.query(`update einmal_tokens set laeuft_ab_am = now() - interval '1 minute' where zweck = 'lernzugang'`);
    expect((await einloesen(tokenAus(mails[0]))).status).toBe(401);
    expect((await einloesen('erfunden-erfunden-erfunden')).status).toBe(401);
  });
});

describe('Rolle lernzugang', () => {
  it('Konto ohne Passwort bekommt den Claim lernzugang, Konten mit Passwort nicht', async () => {
    const mail = 'rolle@example.org';
    const kind = await mitglied('Rolf', '2014-04-04', mail);
    await einladen({ email: mail, anrede: 'eltern', kinder_ids: [kind] });
    const e = await einloesen(tokenAus(mails[0]));
    expect((await claims(e)).lernzugang).toBe(true);
    expect(e.body.benutzer.lernzugang).toBe(true);
    const normal = await claims(await t.login('trainer1'));
    expect(normal.lernzugang).toBeUndefined();
  });
});
