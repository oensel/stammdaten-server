// POST /v2/dokume/import-auftrag und GET /v2/dokume/import-stand – Import auf Abruf (Hajime Pro, Bereich Teilnehmer)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { neueApp } from './helper.js';

let t; let admin; let verein;
beforeAll(async () => {
  t = await neueApp({});
  admin = (await t.login('admin1')).body.access_token;
  verein = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
});
afterAll(() => t.schliessen());

describe('Import-Auftrag auf Abruf', () => {
  it('ohne Anmeldung → 401', async () => {
    expect((await t.api('POST', '/v2/dokume/import-auftrag', { verein_id: verein })).status).toBe(401);
  });
  it('Verein ohne DokuMe-Verknüpfung → 409, mit Verknüpfung → Auftrag, der den Import freischaltet', async () => {
    await t.pool.query('update vereine set dokume_profil = null where id = $1', [verein]);
    const ohne = await t.api('POST', '/v2/dokume/import-auftrag', { verein_id: verein }, admin);
    expect(ohne.status).toBe(409);
    expect(ohne.body.code).toBe('dokume_verein_unbekannt');
    await t.pool.query('update vereine set dokume_profil = 55758 where id = $1', [verein]);
    const r = await t.api('POST', '/v2/dokume/import-auftrag', { verein_id: verein }, admin);
    expect(r.status).toBe(200);
    expect(r.body.profil).toBe(55758);
    const imp = await t.app.inject({ method: 'POST', url: '/mitglieder/import-dokume', headers: { 'x-dokume-import': r.body.import_auftrag }, payload: { profil: 55758, daten: { mitglieder: [] } } });
    expect(imp.statusCode).not.toBe(403); // Auftrag eingelöst (Inhalt leer: anderer Fehler oder 200)
  });
  it('Stand liefert dokume_import_am', async () => {
    const r = await t.api('GET', `/v2/dokume/import-stand?verein_id=${verein}`, undefined, admin);
    expect(r.status).toBe(200);
    expect(r.body).toHaveProperty('dokume_import_am');
  });
});
