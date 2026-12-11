// Story 4.1 (FR-26): Lizenzarten-Katalog; Lizenzen gewähren Rechte über darf()
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let djbToken; let lvToken;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{lizenzen:lesen,lizenzen:schreiben,mitglieder:verwaltung,graduierungen:lesen}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  djbToken = await verbandsToken(t, 'admin1', baum.djb);
  lvToken = await verbandsToken(t, 'pruefer1', baum.lv);
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const neueArt = { schluessel: 'ersthelfer_plus', name: 'Ersthelfer Plus', geltung: 'verband', ausstellende_ebenen: ['landesverband'], berechtigungen: [] };

it('der Katalog ist lesbar; Trainer A bis C und Erste Hilfe sind reine Nachweise, Prüferlizenzen gewähren Rechte', async () => {
  const token = (await t.login('trainer1')).body.access_token;
  const r = await api('GET', '/v2/lizenzarten', null, token);
  expect(r.status).toBe(200);
  const nach = Object.fromEntries(r.body.lizenzarten.map((a) => [a.schluessel, a]));
  for (const k of ['trainer_a', 'trainer_b', 'trainer_c', 'erste_hilfe', 'ehrenkodex']) expect(nach[k].berechtigungen).toEqual([]);
  expect(nach.kyu_pruefer).toMatchObject({ gradart: 'kyu', geltung: 'verband' });
  expect(nach.kyu_pruefer.berechtigungen.map((b) => b.recht)).toContain('pruefung:ANLEGEN');
  expect(nach.dan_pruefer.gradart).toBe('dan');
});

it('der DJB legt bundesweite Arten an, ein LV nur Arten für sein Gebiet; auditiert', async () => {
  const djb = await api('POST', '/v2/lizenzarten', { ...neueArt, schluessel: 'djb_art', geltung: 'bundesweit', ausstellende_ebenen: ['dachverband'] }, djbToken);
  expect(djb.status).toBe(201);
  expect(djb.body.verband_id).toBe(baum.djb);
  const lv = await api('POST', '/v2/lizenzarten', neueArt, lvToken);
  expect(lv).toMatchObject({ status: 201, body: { verband_id: baum.lv, schluessel: 'ersthelfer_plus' } });
  expect((await api('POST', '/v2/lizenzarten', { ...neueArt, schluessel: 'lv_bundesweit', geltung: 'bundesweit' }, lvToken)).body.code).toBe('geltung_unzulaessig');
  expect((await api('POST', '/v2/lizenzarten', { ...neueArt, schluessel: 'lv_djb', ausstellende_ebenen: ['dachverband'] }, lvToken)).body.code).toBe('ebene_unzulaessig');
  expect((await api('POST', '/v2/lizenzarten', neueArt, lvToken)).body.code).toBe('schluessel_vorhanden');
  expect((await api('POST', '/v2/lizenzarten', { ...neueArt, schluessel: 'x_art', berechtigungen: [{ recht: 'gibt:LESEN' }] }, lvToken)).body.code).toBe('recht_unbekannt');
  const a = await q(`select objekt_id from protokoll where aktion = 'lizenzart_geaendert'`);
  expect(a).toHaveLength(2);
});

it('ein LV ändert und löscht keine Arten des DJB und keine Systemarten; unbeteiligte erhalten 404', async () => {
  const system = (await api('GET', '/v2/lizenzarten', null, lvToken)).body.lizenzarten.find((a) => a.schluessel === 'trainer_a');
  const ohne = await t.app.inject({ method: 'PATCH', url: `/v2/lizenzarten/${system.id}`, payload: { name: 'X' }, headers: { authorization: `Bearer ${lvToken}`, 'if-match': `"${system.aenderungs_nr}"` } });
  expect(ohne.statusCode).toBe(404);
  expect((await api('DELETE', `/v2/lizenzarten/${system.id}`, null, lvToken)).status).toBe(404);
  const eigene = (await api('POST', '/v2/lizenzarten', neueArt, lvToken)).body;
  const r = await t.app.inject({ method: 'PATCH', url: `/v2/lizenzarten/${eigene.id}`, payload: { name: 'Neu', berechtigungen: [{ recht: 'pruefung:LESEN' }] }, headers: { authorization: `Bearer ${lvToken}`, 'if-match': `"${eigene.aenderungs_nr}"` } });
  expect(r.statusCode).toBe(200);
  expect(r.json()).toMatchObject({ name: 'Neu', berechtigungen: [{ recht: 'pruefung:LESEN' }] });
  const trainer = (await t.login('trainer1')).body.access_token;
  expect((await api('POST', '/v2/lizenzarten', { ...neueArt, schluessel: 'kein_recht' }, trainer)).status).toBe(404);
  expect((await api('DELETE', `/v2/lizenzarten/${eigene.id}`, null, lvToken)).status).toBe(200);
  expect((await api('GET', '/v2/lizenzarten', null, lvToken)).body.lizenzarten.some((x) => x.id === eigene.id)).toBe(false);
});

it('eine gültige Lizenz mit Berechtigungen wirkt im Geltungsbereich, eine abgelaufene, widerrufene oder fremde nicht', async () => {
  const [{ id: person }] = await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'trainer1')`);
  const art = (await api('POST', '/v2/lizenzarten', { ...neueArt, schluessel: 'leser', berechtigungen: [{ recht: 'lizenz:AENDERN' }] }, lvToken)).body.id;
  const geben = (extra) => q(`insert into lizenzen (lizenzart_id, person_id, gilt_in_verband_id, gueltig_bis, widerrufen_am) values ($1,$2,$3,$4,$5) returning id`,
    [art, person, extra.verband ?? baum.lv, extra.bis ?? null, extra.widerruf ?? null]);
  const im = async () => {
    const token = (await t.login('trainer1')).body.access_token;
    return (await api('GET', '/v2/ich', null, token)).body;
  };
  expect((await im()).berechtigungen).not.toContain('lizenz:AENDERN');
  await geben({ bis: '2000-01-01' });
  await geben({ widerruf: new Date().toISOString() });
  expect((await im()).berechtigungen).not.toContain('lizenz:AENDERN');
  const [{ id }] = await geben({});
  const r = await im();
  expect(r.rollen).toContain('leser'); // im Heimatverein JC Demo, das unter dem Landesverband liegt
  expect(r.berechtigungen).toContain('lizenz:AENDERN');
  await q('update lizenzen set gilt_in_verband_id = $2 where id = $1', [id, baum.bezirk]);
  await q(`update verbaende set uebergeordnet_id = uebergeordnet_id where id = $1`, [baum.bezirk]);
  // anderer Bereich: JC Demo liegt unter dem Kreis, also auch unter dem Bezirk
  expect((await im()).berechtigungen).toContain('lizenz:AENDERN');
  const fremd = (await q(`insert into verbaende (name, typ, uebergeordnet_id) values ('Anderer LV', 'landesverband', $1) returning id`, [baum.djb]))[0].id;
  await q('update lizenzen set gilt_in_verband_id = $2 where id = $1', [id, fremd]);
  expect((await im()).berechtigungen).not.toContain('lizenz:AENDERN');
});
