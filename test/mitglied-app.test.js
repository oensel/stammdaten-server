// PATCH /v2/mitglieder/:id – Personendaten aus Apps (Kyu-Manager-Pro: DokuMe-Abgleich)
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLIENT, cfgDefault, neueApp } from './helper.js';

let t; let verein; let mitglied; let anderes; let token;
beforeAll(async () => {
  t = await neueApp();
  verein = (await t.pool.query(`select id from vereine where name = 'JC Demo'`)).rows[0].id;
  mitglied = (await t.pool.query(`select id from mitglieder where verein_id = $1 and mitgliedsnr = 1`, [verein])).rows[0].id;
  anderes = (await t.pool.query(`select id from mitglieder where verein_id = $1 and mitgliedsnr = 2`, [verein])).rows[0].id;
  token = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: CLIENT, client_secret: cfgDefault.demoClientGeheimnis })).body.access_token;
});
afterAll(() => t.schliessen());

const patch = (body, id = mitglied, tok = token) => t.api('PATCH', `/v2/mitglieder/${id}`, { verein_id: verein, ...body }, tok);
const abgleich = (seit = '') => t.api('GET', `/v2/abgleich?hoechstens=1000${seit ? `&seit=${seit}` : ''}`, null, token);
const zeile = async (id = mitglied) => (await t.pool.query('select m.*, p.vorname as p_vorname, p.geburtsdatum as p_geb from mitglieder m join personen p on p.id = m.person_id where m.id = $1', [id])).rows[0];
const pass = async (id = mitglied) => (await t.pool.query(`select nummer from lizenzen where mitglied_id = $1 and art = 'judopass' and geloescht_am is null`, [id])).rows.map((r) => r.nummer);

describe('Personendaten aus Apps', () => {
  it('Name, Geburtsdatum, DJB-ID, Judopass ändern; Person folgt; erscheint im Abgleich', async () => {
    const vorher = (await abgleich()).body.stand;
    const r = await patch({ vorname: 'Lena-Marie', geburtsdatum: '2015-01-02', judopass_nr: 'J-0004782', djb_id: '1450165' });
    expect(r.status).toBe(200);
    expect(r.body.geaendert.sort()).toEqual(['djb_id', 'geburtsdatum', 'judopass_nr', 'vorname']);
    const z = await zeile();
    expect([z.vorname, z.p_vorname, z.geburtsdatum, z.p_geb, z.djb_id, z.geaendert_von]).toEqual(['Lena-Marie', 'Lena-Marie', '2015-01-02', '2015-01-02', '1450165', null]);
    expect(await pass()).toEqual(['J-0004782']);
    const d = (await abgleich(vorher)).body;
    expect(d.mitgliedschaften.map((m) => m.id)).toContain(mitglied);
    expect(d.mitgliedschaften.find((m) => m.id === mitglied).djb_id).toBe('1450165');
  });

  it('unverändert → nichts geändert', async () => {
    const r = await patch({ vorname: 'Lena-Marie', judopass_nr: 'J-0004782' });
    expect(r.body.geaendert).toEqual([]);
  });

  it('Judopass-Nr. oder DJB-ID eines anderen Mitglieds → 409', async () => {
    expect((await patch({ judopass_nr: 'J-0004782' }, anderes)).body.code).toBe('judopass_vergeben');
    expect((await patch({ djb_id: '1450165' }, anderes)).body.code).toBe('djb_id_vergeben');
  });

  it('fremdes Mitglied 404, ohne Felder 400, ohne Anwendungs-Token 401/403', async () => {
    expect((await patch({ vorname: 'X' }, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await patch({})).status).toBe(400);
    expect((await patch({ vorname: 'X' }, mitglied, null)).status).toBe(401);
    const user = (await t.login('trainer1')).body.access_token;
    expect((await patch({ vorname: 'X' }, mitglied, user)).status).toBe(403);
  });

  it('ohne Scope mitglieder:abgleich → 403', async () => {
    await t.pool.query(`update anwendungen set client_scopes = array_remove(client_scopes, 'mitglieder:abgleich') where schluessel = 'kyu-manager-pro'`);
    try {
      expect((await patch({ vorname: 'Y' })).body.code).toBe('scope_fehlt');
    } finally {
      await t.pool.query(`update anwendungen set client_scopes = array_append(client_scopes, 'mitglieder:abgleich') where schluessel = 'kyu-manager-pro'`);
    }
  });
});
