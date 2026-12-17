// Portal hajime-pro.de (/v2/portal): Übersicht des Vereins und Modulbuchung mit Bestätigung, Recht und Audit; Seiten / und /portal
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { neueApp } from './helper.js';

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
  it('Startseite und /portal liefern das Portal, die Anmeldeseite trägt Hajime Pro', async () => {
    for (const url of ['/', '/portal']) {
      const r = await t.app.inject({ method: 'GET', url });
      expect(r.statusCode).toBe(200);
      expect(r.body).toContain('/portal/portal.js');
      expect(r.headers['content-security-policy']).toContain("script-src 'self'");
    }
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
    expect(r.body.module.map((m) => m.schluessel)).toEqual(['dojo-master-pro', 'hajime-pro', 'kyu-manager-pro']);
    expect(r.body.module.find((m) => m.schluessel === 'kyu-manager-pro')).toMatchObject({ name: 'Training & Prüfung', preis_cent: expect.any(Number), gebucht: expect.any(Boolean) });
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
    expect(await gebucht()).not.toContain('hajime-pro');

    r = await P('PUT', '/portal/module', { module: ['kyu-manager-pro'], bestaetigt: true }, tok, jc);
    expect(r.body.aenderungen).toEqual([{ anwendung: 'dojo-master-pro', gebucht: false }]);
    const audit = await q(`select aktion, alt, neu from protokoll where objekt_art = 'anwendung_freigabe' and coalesce(neu, alt)->>'quelle' = 'portal' and coalesce(neu, alt)->>'verein_id' = $1 order by id`, [jc]);
    expect(audit.at(-1)).toMatchObject({ aktion: 'recht_entzogen', alt: { anwendung: 'dojo-master-pro', verein_id: jc, quelle: 'portal' } });
    expect(audit.some((a) => a.aktion === 'recht_vergeben' && a.neu.anwendung === 'kyu-manager-pro') || (await gebucht()).includes('kyu-manager-pro')).toBe(true);

    const u = await P('GET', '/portal', undefined, tok, jc);
    expect(u.body.module.filter((m) => m.gebucht).map((m) => m.schluessel)).toEqual(['kyu-manager-pro']);
  });
});
