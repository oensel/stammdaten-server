// Super-Admin-Konsole: Oberfläche unter GET /admin und ihre Assets (die API prüft test/admin*.test.js)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { neueApp } from './helper.js';

let t;
beforeAll(async () => { t = await neueApp(); });
afterAll(() => t.schliessen());

const holen = (url) => t.app.inject({ method: 'GET', url });

describe('Super-Admin-Oberfläche', () => {
  it('GET /admin liefert HTML mit strenger CSP und ohne Anmeldung', async () => {
    const r = await holen('/admin');
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
    expect(r.headers['content-security-policy']).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(r.body).toContain('/admin/konsole.js');
    expect(r.body).toContain('/admin/vendor/dialoge.js');
  });

  it.each([
    ['/admin/konsole.js', /javascript/], ['/admin/konsole.css', /css/],
    ['/admin/vendor/dialoge.js', /javascript/], ['/admin/vendor/benutzermenue.js', /javascript/], ['/admin/vendor/benutzermenue.css', /css/],
    ['/admin/vendor/material-icons.woff2', /woff2/], ['/admin/vendor/LICENSE-material-icons.txt', /text\/plain/],
  ])('Asset %s ist erreichbar', async (url, typ) => {
    const r = await holen(url);
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toMatch(typ);
    expect(r.rawPayload.length).toBeGreaterThan(100);
  });

  it('unbekannte Dateien und Pfadtricks liefern 404', async () => {
    for (const url of ['/admin/gibtsnicht.js', '/admin/vendor/gibtsnicht.js', '/admin/vendor/..%2Fkonsole.js', '/admin/..%2Fpackage.json', '/admin/__proto__']) {
      expect((await holen(url)).statusCode).toBe(404);
    }
  });
});
