// Portal hajime-pro.de (/v2/portal): Übersicht des Vereins und Modulbuchung mit Bestätigung, Recht und Audit; Seiten / und /portal
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { neueApp } from './helper.js';
import { portalCsp } from '../src/module/portal/seite.js';

let t; let jc;
const q = (sql, p) => t.pool.query(sql, p).then((r) => r.rows);
const token = async (name) => (await t.login(name, { client_id: 'hajime-portal', client_typ: 'web' })).body.access_token;
const P = (m, u, body, tok, verein) => t.app.inject({
  method: m, url: `/v2${u}`, payload: body ?? undefined,
  headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), ...(verein ? { 'x-verein': verein } : {}) },
}).then((r) => ({ status: r.statusCode, body: r.body ? JSON.parse(r.body) : null }));
const gebucht = async () => (await q(`select a.schluessel from anwendung_vereine av join anwendungen a on a.id = av.anwendung_id where av.verein_id = $1 order by 1`, [jc])).map((r) => r.schluessel);

beforeAll(async () => {
  t = await neueApp();
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
});
afterAll(() => t.schliessen());

describe('Seiten', () => {
  it('/portal liefert das Portal, / leitet dorthin, die Anmeldeseite trägt Hajime Pro', async () => {
    const r = await t.app.inject({ method: 'GET', url: '/portal' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('/portal/portal.js');
    expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    // Das Dashboard fragt die gebuchten Apps direkt ab: deren Herkünfte stehen in connect-src
    expect(portalCsp(['http://localhost:3001'])).toContain("connect-src 'self' http://localhost:3001;");
    const s = await t.app.inject({ method: 'GET', url: '/' });
    expect(s.statusCode).toBe(302);
    expect(s.headers.location).toBe('/portal');
    expect((await t.app.inject({ method: 'GET', url: '/portal/portal.js' })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/portal/gi-hell.png' })).headers['content-type']).toBe('image/png');
    expect((await t.app.inject({ method: 'GET', url: '/portal/geheim.txt' })).statusCode).toBe(404);
    const a = (await t.app.inject({ method: 'GET', url: '/anmelden' })).body;
    expect(a).toContain('HAJIME PRO');
    expect(a).not.toContain('regPasswort2');
  });
});

describe('Übersicht', () => {
  it('Vereins-Admin sieht Module mit Preis und darf buchen; Unangemeldete bekommen 401', async () => {
    expect((await P('GET', '/portal')).status).toBe(401);
    const r = await P('GET', '/portal', undefined, await token('admin1'), jc);
    expect(r.status).toBe(200);
    expect(r.body.verein).toMatchObject({ verein_id: jc, name: 'JC Demo' });
    expect(r.body.darf_buchen).toBe(true);
    expect(r.body.module.map((m) => m.schluessel)).toEqual(['dojo-master-pro', 'kyu-manager-pro', 'hajime-pro']);
    expect(r.body.module.find((m) => m.schluessel === 'kyu-manager-pro')).toMatchObject({ name: 'Training & Prüfung', preis_cent: expect.any(Number), gebucht: expect.any(Boolean), immer_aktiv: false });
    // Turniere & Events ist für jeden Verein immer aktiv, ohne Monatspreis (Kosten je Turnier)
    expect(r.body.module.find((m) => m.schluessel === 'hajime-pro')).toMatchObject({ gebucht: true, immer_aktiv: true, preis_cent: null });
    expect(r.body.kennzahlen.mitglieder).toEqual(expect.any(Number));
  });

  it('ein normales Mitglied sieht den Verein, darf aber nicht buchen', async () => {
    const tok = await token('schueler1');
    const r = await P('GET', '/portal', undefined, tok, jc);
    expect(r.status).toBe(200);
    expect(r.body.darf_buchen).toBe(false);
    const vorher = await gebucht();
    expect((await P('PUT', '/portal/module', { module: [], bestaetigt: true }, tok, jc)).status).toBe(404);
    expect(await gebucht()).toEqual(vorher);
  });
});

describe('Modulbuchung', () => {
  it('bucht und bestellt ab, nur mit Bestätigung, jede Änderung im Audit', async () => {
    const tok = await token('admin1');
    expect((await P('PUT', '/portal/module', { module: ['kyu-manager-pro'], bestaetigt: false }, tok, jc)).body.code).toBe('bestaetigung_fehlt');
    expect((await P('PUT', '/portal/module', { module: ['stammdaten-konsole'], bestaetigt: true }, tok, jc)).body.code).toBe('modul_unbekannt');

    let r = await P('PUT', '/portal/module', { module: ['dojo-master-pro', 'kyu-manager-pro'], bestaetigt: true }, tok, jc);
    expect(r.status).toBe(200);
    expect((await gebucht()).filter((s) => s !== 'stammdaten-konsole')).toEqual(expect.arrayContaining(['dojo-master-pro', 'kyu-manager-pro']));
    const vorherHajime = (await gebucht()).includes('hajime-pro');

    r = await P('PUT', '/portal/module', { module: ['kyu-manager-pro'], bestaetigt: true }, tok, jc);
    expect(r.body.aenderungen).toEqual([{ anwendung: 'dojo-master-pro', gebucht: false }]);
    const audit = await q(`select aktion, alt, neu from protokoll where objekt_art = 'anwendung_freigabe' and coalesce(neu, alt)->>'quelle' = 'portal' and coalesce(neu, alt)->>'verein_id' = $1 order by id`, [jc]);
    expect(audit.at(-1)).toMatchObject({ aktion: 'recht_entzogen', alt: { anwendung: 'dojo-master-pro', verein_id: jc, quelle: 'portal' } });
    expect(audit.some((a) => a.aktion === 'recht_vergeben' && a.neu.anwendung === 'kyu-manager-pro') || (await gebucht()).includes('kyu-manager-pro')).toBe(true);

    const u = await P('GET', '/portal', undefined, tok, jc);
    expect(u.body.module.filter((m) => m.gebucht).map((m) => m.schluessel)).toEqual(['kyu-manager-pro', 'hajime-pro']);
    // Abwählen lässt das immer aktive Modul unberührt: keine Änderung, kein Audit
    expect((await gebucht()).includes('hajime-pro')).toBe(vorherHajime);
    expect(r.body.aenderungen.map((x) => x.anwendung)).not.toContain('hajime-pro');

    // Kacheln: nur gebuchte Module tragen Daten; der Admin sieht Trainingsgruppen und Prüfungen
    const kyu = u.body.module.find((m) => m.schluessel === 'kyu-manager-pro');
    expect(kyu.daten.map((k) => k.titel)).toEqual(expect.arrayContaining(['Trainingsgruppen', 'Anstehende Prüfungen', 'Lernzugänge']));
    // Die Mitgliederzahl steht nur oben in den allgemeinen Kennzahlen
    expect(kyu.daten.map((k) => k.titel)).not.toContain('Mitglieder');
    // Lernzugänge: Konten mit gültigem Zugangslink im Verein; abgelaufene zählen nicht
    const [b1, b2] = (await q(`select id from benutzer where geloescht_am is null order by benutzername limit 2`)).map((r) => r.id);
    await q(`insert into einmal_tokens (benutzer_id, verein_id, zweck, token_hash, laeuft_ab_am) values ($1, $3, 'lernzugang', repeat('1', 64), 'infinity'), ($2, $3, 'lernzugang', repeat('2', 64), now() - interval '1 day')`, [b1, b2, jc]);
    const vorher = kyu.daten.find((k) => k.titel === 'Lernzugänge').wert;
    const lz = (await P('GET', '/portal', undefined, tok, jc)).body.module.find((m) => m.schluessel === 'kyu-manager-pro').daten.find((k) => k.titel === 'Lernzugänge');
    expect(lz.wert).toBe(vorher + 1);
    await q(`delete from einmal_tokens where token_hash in (repeat('1', 64), repeat('2', 64))`);
    for (const k of kyu.daten) expect(k.wert).toEqual(expect.any(Number));
    // Auch der Turnier-Manager trägt keine Mitgliederzahl
    expect(u.body.module.find((m) => m.schluessel === 'hajime-pro').daten.map((k) => k.titel)).not.toContain('Mitglieder');
    expect(u.body.module.find((m) => m.schluessel === 'dojo-master-pro').daten).toEqual([]);

    // Ein normales Mitglied sieht keine Forderungen und Anträge des Vereins
    await P('PUT', '/portal/module', { module: ['dojo-master-pro', 'kyu-manager-pro'], bestaetigt: true }, tok, jc);
    const m = await P('GET', '/portal', undefined, await token('schueler1'), jc);
    const titel = m.body.module.find((x) => x.schluessel === 'dojo-master-pro').daten.map((k) => k.titel);
    expect(titel).not.toContain('Offene Forderungen');
    expect(titel).not.toContain('Offene Aufnahmeanträge');
    const a = await P('GET', '/portal', undefined, tok, jc);
    expect(a.body.module.find((x) => x.schluessel === 'dojo-master-pro').daten.map((k) => k.titel)).toEqual(expect.arrayContaining(['Mitglieder', 'Offene Forderungen']));

    // Verwaltung gebucht: ablaufende Lizenzen und (mit Training & Prüfung) anstehende Prüfungen aus den Stammdaten
    expect(a.body.verwaltung).toMatchObject({ lizenzen: expect.any(Array), pruefungen: expect.any(Array) });
    expect(m.body.verwaltung.lizenzen).toBeNull();
  });
});
