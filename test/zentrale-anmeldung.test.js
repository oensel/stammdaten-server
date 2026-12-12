// Zentrale Anmeldung (docs/zentrale-anmeldung.md): Seite, Rücksprung-Code mit PKCE/Client-Secret, Konto-Lizenz und Prüfer-PIN
import { createHash } from 'node:crypto';
import argon2 from 'argon2';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { geheimnisHashen } from '../src/passwords.js';
import { CLIENT, PW, neueApp } from './helper.js';

const RUECK = 'https://kyu.example.org/anmeldung/zurueck';
const VERIFIER = 'a'.repeat(20) + 'B_-'.repeat(10) + 'z'.repeat(13);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const web = { client_typ: 'web' };

let t; let adminId; let personId; let jcDemo;
const code = async (token, extra = {}) => t.api('POST', '/v2/anmeldung/code', { client: CLIENT, redirect_uri: RUECK, code_challenge: CHALLENGE, code_challenge_method: 'S256', ...extra }, token);
const einloesen = (c, extra = {}) => t.api('POST', '/v2/anmeldung/token', { client: CLIENT, code: c, redirect_uri: RUECK, code_verifier: VERIFIER, ...extra });

beforeAll(async () => {
  t = await neueApp();
  const q = (s, p) => t.pool.query(s, p);
  adminId = (await q(`select id from benutzer where benutzername = 'admin1'`)).rows[0].id;
  jcDemo = (await q(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
  await q(`update anwendungen set redirect_uris = $1, client_geheimnis_hash = $2 where schluessel = $3`, [[RUECK], await geheimnisHashen('geheim-123'), CLIENT]);
  personId = (await q(`select id from personen where benutzer_id = $1 order by id limit 1`, [adminId])).rows[0]?.id;
  if (!personId) {
    personId = (await q(`select m.person_id from benutzer_vereine bv join mitglieder m on m.id = bv.mitglied_id where bv.benutzer_id = $1 limit 1`, [adminId])).rows[0].person_id;
    await q(`update personen set benutzer_id = $1 where id = $2`, [adminId, personId]);
  }
});
afterAll(() => t.schliessen());

describe('Anmeldeseite', () => {
  it('GET /anmelden liefert die Seite mit strenger CSP', async () => {
    const r = await t.app.inject({ method: 'GET', url: `/anmelden?client=${CLIENT}&redirect_uri=${encodeURIComponent(RUECK)}` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    expect(r.body).toContain('/v2/anmeldung/code');
  });

  it('Client-Info nur mit eingetragener Rücksprung-Adresse', async () => {
    const ok = await t.api('GET', `/v2/anmeldung/client?client=${CLIENT}&redirect_uri=${encodeURIComponent(RUECK)}`);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ schluessel: CLIENT, name: expect.any(String) });
    const falsch = await t.api('GET', `/v2/anmeldung/client?client=${CLIENT}&redirect_uri=${encodeURIComponent('https://boese.example/x')}`);
    expect(falsch.status).toBe(400);
    expect(JSON.stringify(falsch.body)).toContain('redirect_uri_ungueltig');
    expect((await t.api('GET', `/v2/anmeldung/client?client=gibt-es-nicht&redirect_uri=${encodeURIComponent(RUECK)}`)).status).toBe(400);
  });
});

describe('Rücksprung mit Code', () => {
  it('falscher Verifier entwertet den Code', async () => {
    const l = await t.login('admin1', web);
    expect(l.status).toBe(200);
    const c = await code(l.body.access_token);
    expect(c.status).toBe(201);
    expect(c.body.code).toEqual(expect.any(String));
    expect((await einloesen(c.body.code, { code_verifier: 'x'.repeat(43) })).status).toBe(400);
    const tok = await einloesen(c.body.code);
    expect(tok.status).toBe(400);
  });

  it('richtiger Verifier: Tokens mit gleicher sid, zweites Einlösen scheitert', async () => {
    const l = await t.login('admin1', web);
    const sid = (await t.pruefe(l.body.access_token)).payload.sid;
    const c = (await code(l.body.access_token)).body.code;
    const tok = await einloesen(c);
    expect(tok.status).toBe(200);
    expect(tok.body).toMatchObject({ token_type: 'Bearer', refresh_token: expect.any(String) });
    const { payload } = await t.pruefe(tok.body.access_token);
    expect(payload.sid).toBe(sid);
    expect(payload.azp).toBe(CLIENT);
    expect((await einloesen(c)).status).toBe(400);
    // Refresh der App funktioniert
    expect((await t.refresh(tok.body.refresh_token)).status).toBe(200);
  });

  it('falsche Rücksprung-Adresse oder ohne PKCE und ohne Secret: kein Token', async () => {
    const l = await t.login('admin1', web);
    expect((await code(l.body.access_token, { redirect_uri: 'https://boese.example/x' })).status).toBe(400);
    const ohne = (await t.api('POST', '/v2/anmeldung/code', { client: CLIENT, redirect_uri: RUECK }, l.body.access_token)).body.code;
    expect((await t.api('POST', '/v2/anmeldung/token', { client: CLIENT, code: ohne, redirect_uri: RUECK })).status).toBe(400);
  });

  it('mit client_secret der App (ohne PKCE)', async () => {
    const l = await t.login('admin1', web);
    const c = (await t.api('POST', '/v2/anmeldung/code', { client: CLIENT, redirect_uri: RUECK }, l.body.access_token)).body.code;
    expect((await t.api('POST', '/v2/anmeldung/token', { client: CLIENT, code: c, redirect_uri: RUECK, client_secret: 'falsch' })).status).toBe(401);
    const c2 = (await t.api('POST', '/v2/anmeldung/code', { client: CLIENT, redirect_uri: RUECK }, l.body.access_token)).body.code;
    const ok = await t.api('POST', '/v2/anmeldung/token', { client: CLIENT, code: c2, redirect_uri: RUECK, client_secret: 'geheim-123' });
    expect(ok.status).toBe(200);
  });

  it('nach dem Abmelden der zentralen Sitzung lässt sich kein Code mehr einlösen', async () => {
    const l = await t.login('admin1', web);
    const c = (await code(l.body.access_token)).body.code;
    const rt = decodeURIComponent(/sd_refresh=([^;]*)/.exec(l.headers['set-cookie'])[1]);
    expect((await t.api('POST', '/auth/logout', { refresh_token: rt })).status).toBe(204);
    const r = await einloesen(c);
    expect(r.status).toBe(401);
  });
});

describe('Kyu-Prüfer: Lizenz und PIN', () => {
  let token;
  beforeAll(async () => {
    await t.pool.query(`insert into lizenzen (lizenzart_id, person_id, nummer) select id, $1, 'KP-1' from lizenzarten where schluessel = 'kyu_pruefer'`, [personId]);
    token = (await t.login('admin1', web)).body.access_token;
  });

  it('Token trägt Lizenz und PIN-Pflicht; ohne PIN gibt es keinen Code', async () => {
    const { payload } = await t.pruefe(token);
    expect(payload.lizenzen).toEqual(['kyu_pruefer']);
    expect(payload.pin_pflicht).toBe(true);
    const c = await code(token);
    expect(c.status).toBe(409);
    expect(JSON.stringify(c.body)).toContain('pin_pflicht');
    expect((await t.api('GET', '/v2/pruefer-pin', null, token)).body).toMatchObject({ kyu_pruefer: true, pin_pflicht: true, gesetzt: false, pin_hash: null });
  });

  it('PIN: 4–8 Ziffern, nur mit Passwort, gespeichert als argon2id-Hash', async () => {
    for (const pin of ['123', '123456789', '12a4']) expect((await t.api('PUT', '/v2/pruefer-pin', { pin, passwort: PW }, token)).status).toBe(400);
    expect((await t.api('PUT', '/v2/pruefer-pin', { pin: '4711', passwort: 'falsch' }, token)).status).toBe(401);
    expect((await t.api('PUT', '/v2/pruefer-pin', { pin: '4711', passwort: PW }, token)).status).toBe(200);
    const stand = (await t.api('GET', '/v2/pruefer-pin', null, token)).body;
    expect(stand).toMatchObject({ kyu_pruefer: true, pin_pflicht: false, gesetzt: true });
    expect(stand.pin_hash).toMatch(/^\$argon2id\$/);
    expect(await argon2.verify(stand.pin_hash, '4711')).toBe(true);
    expect(await argon2.verify(stand.pin_hash, '4712')).toBe(false);
    expect((await t.pool.query('select pruefer_pin_hash from benutzer where id = $1', [adminId])).rows[0].pruefer_pin_hash).not.toContain('4711');
  });

  it('nach dem Festlegen: Code geht, neues Token ohne PIN-Pflicht; PIN jederzeit änderbar', async () => {
    expect((await code(token)).status).toBe(201);
    const neu = (await t.login('admin1', web)).body.access_token;
    const { payload } = await t.pruefe(neu);
    expect(payload.lizenzen).toEqual(['kyu_pruefer']);
    expect(payload.pin_pflicht).toBeUndefined();
    expect((await t.api('PUT', '/v2/pruefer-pin', { pin: '12345678', passwort: PW }, neu)).status).toBe(200);
    const hash = (await t.api('GET', '/v2/pruefer-pin', null, neu)).body.pin_hash;
    expect(await argon2.verify(hash, '12345678')).toBe(true);
  });

  it('Prüfer des Vereins mit PIN-Hash für den Offline-Betrieb', async () => {
    const r = await t.api('GET', `/v2/vereine/${jcDemo}/pruefer`, null, token);
    expect(r.status).toBe(200);
    const ich = r.body.pruefer.find((p) => p.benutzer_id === adminId);
    expect(ich.pin_hash).toMatch(/^\$argon2id\$/);
  });

  it('widerrufene Lizenz: kein Claim, keine Pflicht, nicht mehr in der Prüferliste', async () => {
    await t.pool.query(`update lizenzen set widerrufen_am = now() where nummer = 'KP-1' and person_id = $1`, [personId]);
    const neu = (await t.login('admin1', web)).body.access_token;
    const { payload } = await t.pruefe(neu);
    expect(payload.lizenzen).toBeUndefined();
    expect(payload.pin_pflicht).toBeUndefined();
    const r = await t.api('GET', `/v2/vereine/${jcDemo}/pruefer`, null, neu);
    expect(r.body.pruefer.find((p) => p.benutzer_id === adminId)).toBeUndefined();
  });
});

describe('Rücksprung-Adressen (Migration 071)', () => {
  it('sind für die drei Apps eingetragen', async () => {
    const r = await t.api('GET', `/v2/anmeldung/client?client=dojo-master-pro&redirect_uri=${encodeURIComponent('https://dojo.hajime-pro.de/auth/zurueck')}`);
    expect(r.status).toBe(200);
    expect((await t.api('GET', `/v2/anmeldung/client?client=hajime-pro&redirect_uri=${encodeURIComponent('https://hajime-pro.de/auth/zurueck')}`)).status).toBe(200);
    expect((await t.api('GET', `/v2/anmeldung/client?client=hajime-pro&redirect_uri=${encodeURIComponent('https://hajime-pro.de/auth/zurueck/x')}`)).status).toBe(400);
  });
});

describe('Passwort vergessen auf der Anmeldeseite', () => {
  it('die Seite nutzt den DokuMe-Weg mit Wartezeit', async () => {
    const r = await t.app.inject({ method: 'GET', url: '/anmelden' });
    expect(r.body).toContain('/v2/passwort-vergessen/dokume');
    expect(r.body).toContain("art: 'passwort'");
  });
});

describe('Logos und dunkle Darstellung', () => {
  it('liefert je App ein helles und ein dunkles Logo, sonst 404', async () => {
    for (const app of ['hajime-pro', 'dojo-master-pro', 'kyu-manager-pro']) {
      for (const datei of [`${app}.png`, `${app}-dunkel.png`]) {
        const r = await t.app.inject({ method: 'GET', url: `/anmelden/logo/${datei}` });
        expect(r.statusCode, datei).toBe(200);
        expect(r.headers['content-type']).toBe('image/png');
        expect(r.rawPayload.subarray(1, 4).toString()).toBe('PNG');
      }
    }
    for (const falsch of ['unbekannt.png', '..%2Fpackage.json', 'hajime-pro.svg']) expect((await t.app.inject({ method: 'GET', url: `/anmelden/logo/${falsch}` })).statusCode).toBe(404);
  });

  it('die Seite folgt dem Betriebssystem (hell/dunkel) und kennt die drei Marken', async () => {
    const r = await t.app.inject({ method: 'GET', url: '/anmelden' });
    expect(r.body).toContain('@media (prefers-color-scheme: dark)');
    expect(r.body).toContain('media="(prefers-color-scheme: dark)"');
    for (const name of ['Hajime Pro', 'Dojo Master Pro', 'Kyu-Manager Pro']) expect(r.body).toContain(name);
  });
});
