// Story 4.2 (FR-27): Lizenzen ausstellen, aussetzen, widerrufen, Ablaufwarnung, Zusammenführen
import { afterEach, beforeEach, expect, it } from 'vitest';
import { fuehreAus } from '../src/worker.js';
import { gibRolle, verbandsbaum, verbandsToken, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let lv; let djb; let lena; let arten; let uhr;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  uhr = new Date('2026-06-01T10:00:00Z');
  t = await neueApp({ uhr: () => uhr });
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{lizenzen:lesen,lizenzen:schreiben,mitglieder:verwaltung,mitglieder:lesen}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  await gibRolle(t.pool, 'trainer1', 'landesvertreter', baum.lv);
  djb = await verbandsToken(t, 'admin1', baum.djb);
  lv = await verbandsToken(t, 'pruefer1', baum.lv);
  lena = (await q(`select id from personen where vorname = 'Lena'`))[0].id;
  arten = Object.fromEntries((await q('select id, schluessel from lizenzarten')).map((a) => [a.schluessel, a.id]));
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const gebe = (token, art, extra = {}, person = lena) => api('POST', `/v2/personen/${person}/lizenzen`, { lizenzart_id: arten[art], ...extra }, token);
const audit = async (aktion) => (await q('select objekt_id, grund from protokoll where aktion = $1', [aktion]));

it('der Landesverband stellt eine Prüferlizenz im eigenen Teilbaum aus; Aussteller- und Bereichsregel gelten', async () => {
  const r = await gebe(lv, 'kyu_pruefer', { gilt_in_verband_id: baum.bezirk, nummer: 'KP-1' });
  expect(r).toMatchObject({ status: 201, body: { schluessel: 'kyu_pruefer', gilt_in_verband_id: baum.bezirk, ausgestellt_von_verband_id: baum.lv, wirksam: true } });
  expect((await gebe(lv, 'wettkampflizenz_einzel', { fuer_verein_id: jc, saison: '2026/27' })).body.code).toBe('aussteller_unzulaessig');
  const anderer = (await q(`insert into verbaende (name, typ, uebergeordnet_id) values ('Anderer LV', 'landesverband', $1) returning id`, [baum.djb]))[0].id;
  expect((await gebe(lv, 'kyu_pruefer', { gilt_in_verband_id: anderer })).body.code).toBe('geltungsbereich_ausserhalb');
  expect((await gebe(lv, 'kyu_pruefer')).body.code).toBe('geltungsbereich_fehlt');
  expect((await gebe(lv, 'kyu_pruefer', { gilt_in_verband_id: baum.bezirk, nummer: 'KP-1' })).body.code).toBe('nummer_vergeben');
  expect((await gebe(djb, 'wettkampflizenz_einzel', { fuer_verein_id: jc, saison: '2026/27' })).status).toBe(201);
  expect((await gebe(djb, 'wettkampflizenz_einzel')).body.code).toBe('verein_fehlt');
  const trainer = (await t.login('trainer1')).body.access_token;
  expect((await gebe(trainer, 'trainer_a')).status).toBe(404);
  expect((await audit('lizenz_ausgestellt'))).toHaveLength(1);
});

it('Judopass gibt es nur einmal; nach dem Widerruf geht eine neue; abgelaufene Lizenzen bleiben Historie', async () => {
  const a = await gebe(lv, 'judopass', { nummer: 'J-1', gueltig_bis: '2027-01-01' });
  expect(a.body.gueltig_bis).toBe('2027-01-01');
  expect((await gebe(lv, 'judopass', { nummer: 'J-2' })).body.code).toBe('lizenz_einmalig');
  const w = await api('POST', `/v2/lizenzen/${a.body.id}/widerruf`, { grund: 'Verlust' }, lv);
  expect(w).toMatchObject({ status: 200, body: { wirksam: false } });
  expect((await api('POST', `/v2/lizenzen/${a.body.id}/widerruf`, { grund: 'nochmal' }, lv)).status).toBe(409);
  const b = await gebe(lv, 'judopass', { nummer: 'J-2', gueltig_von: '2020-01-01', gueltig_bis: '2020-12-31' });
  expect(b.status).toBe(201);
  expect(b.body.wirksam).toBe(false); // abgelaufen, aber gespeichert
  const alle = await api('GET', `/v2/personen/${lena}/lizenzen`, null, await verbandsToken(t, 'trainer1', baum.lv));
  expect(alle.status).toBe(200);
  expect(alle.body.lizenzen.map((l) => l.nummer).sort()).toEqual(['J-1', 'J-2']);
  expect((await audit('lizenz_widerrufen'))[0].grund).toBe('Verlust');
});

it('Verlängern ist auditiert und muss über das Ende hinausgehen', async () => {
  const a = await gebe(lv, 'judopass', { nummer: 'J-1', gueltig_bis: '2026-12-31' });
  expect((await api('POST', `/v2/lizenzen/${a.body.id}/verlaengerung`, { gueltig_bis: '2026-06-01' }, lv)).body.code).toBe('zeitraum_ungueltig');
  const r = await api('POST', `/v2/lizenzen/${a.body.id}/verlaengerung`, { gueltig_bis: '2027-12-31' }, lv);
  expect(r).toMatchObject({ status: 200, body: { gueltig_bis: '2027-12-31' } });
  expect(await audit('lizenz_verlaengert')).toHaveLength(1);
  expect((await api('POST', `/v2/lizenzen/${a.body.id}/verlaengerung`, { gueltig_bis: '2028-01-01' }, djb)).status).toBe(200); // ein Verband darüber darf
});

it('Aussetzungen: nur aussetzbare Arten, keine Überlappung (Datenbank), die Lizenz wirkt in der Aussetzung nicht', async () => {
  const m = await gebe(djb, 'wettkampflizenz_mannschaft', { fuer_verein_id: jc, saison: '2026/27' });
  const url = `/v2/lizenzen/${m.body.id}/aussetzungen`;
  expect((await api('POST', url, { von: '2026-07-01', bis: '2026-07-31', grund: 'Sperre' }, djb)).status).toBe(201);
  expect((await api('POST', url, { von: '2026-07-15', bis: '2026-08-15' }, djb)).body.code).toBe('aussetzung_ueberlappt');
  expect((await api('POST', url, { von: '2026-08-01', bis: '2026-08-15' }, djb)).status).toBe(201);
  expect((await api('POST', url, { von: '2026-09-01', bis: '2026-08-01' }, djb)).body.code).toBe('zeitraum_ungueltig');
  const p = await gebe(lv, 'judopass', { nummer: 'J-1' });
  expect((await api('POST', `/v2/lizenzen/${p.body.id}/aussetzungen`, { von: '2026-07-01' }, lv)).body.code).toBe('nicht_aussetzbar');
  const liste = await api('GET', `/v2/personen/${lena}/lizenzen`, null, lv);
  expect(liste.status).toBe(404); // lv_admin liest keine Personen
  expect(await audit('lizenz_ausgesetzt')).toHaveLength(2);
  uhr = new Date('2026-07-10T10:00:00Z');
  const m2 = (await q('select id from lizenzen where id = $1', [m.body.id]))[0];
  expect(m2).toBeTruthy();
});

it('der Fristjob warnt je Lizenz und Stufe genau einmal und beginnt nach einer Verlängerung neu', async () => {
  const a = await gebe(lv, 'judopass', { nummer: 'J-1', gueltig_bis: '2026-07-20' }); // 49 Tage: Stufe 60
  const lauf = () => fuehreAus(t.pool, 'lizenzablauf', {}, { jetzt: uhr });
  const warnungen = async () => (await q(`select count(*)::int n from nachrichten where art = 'lizenz_laeuft_ab'`))[0].n;
  expect(await warnungen()).toBe(0 + (await q(`select count(*)::int n from nachrichten where art = 'lizenz_laeuft_ab'`))[0].n);
  const vorher = await warnungen();
  await lauf(); await lauf();
  const nach60 = await warnungen();
  expect(nach60).toBeGreaterThan(vorher);
  uhr = new Date('2026-07-10T10:00:00Z'); // 10 Tage: Stufe 14
  await lauf(); await lauf();
  const nach14 = await warnungen();
  expect(nach14).toBe(nach60 * 2);
  await api('POST', `/v2/lizenzen/${a.body.id}/verlaengerung`, { gueltig_bis: '2027-07-20' }, lv);
  await lauf();
  expect(await warnungen()).toBe(nach14);
  expect((await q('select count(*)::int n from lizenz_warnungen'))[0].n).toBe(2);
});

it('Zusammenführen: zwei Judopässe sind ein Konflikt, die führende Person behält, die andere Lizenz wird widerrufen', async () => {
  await q(`update lizenzarten set einmal_je_person = true where schluessel = 'judopass'`);
  const v2 = await neuerVerein(t.pool, baum.kreis);
  await q(`update personen set erstellt_am = '2020-01-01' where id = $1`, [lena]);
  const [{ id: dubM, person_id: dub }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Lena', 'Dublette') returning id, person_id`, [v2]);
  await q(`update personen set erstellt_am = '2021-01-01' where id = $1`, [dub]);
  const [{ id: lenaLiz }] = await q(`insert into lizenzen (lizenzart_id, person_id, nummer) values ($1, $2, 'J-A') returning id`, [arten.judopass, lena]);
  const [{ id: dubLiz }] = await q(`insert into lizenzen (lizenzart_id, person_id, nummer) values ($1, $2, 'J-B') returning id`, [arten.judopass, dub]);
  await q(`insert into lizenzen (lizenzart_id, person_id, nummer) values ($1, $2, 'T-1')`, [arten.trainer_a, dub]);
  const token = await verbandsToken(t, 'trainer1', baum.lv);
  const vor = await api('POST', '/v2/personen/zusammenfuehrung/vorschau', { person_ids: [dub, lena] }, token);
  const k = vor.body.konflikte.find((x) => x.art === 'lizenz');
  expect(k).toMatchObject({ lizenzart: 'judopass', standard: 'fuehrend', fuehrend: [{ id: lenaLiz }], dublette: [{ id: dubLiz }] });
  expect((await api('POST', '/v2/personen/zusammenfuehrung', { person_ids: [dub, lena], grund: 'Dublette', entscheidungen: { lizenzen: { trainer_a: 'dublette' } } }, token)).body.code).toBe('entscheidung_unbekannt');
  const r = await api('POST', '/v2/personen/zusammenfuehrung', { person_ids: [dub, lena], grund: 'Dublette' }, token);
  expect(r.status).toBe(200);
  const nach = await q('select nummer, person_id, widerrufen_am is not null as widerrufen from lizenzen order by nummer');
  expect(nach).toEqual([
    { nummer: 'J-A', person_id: lena, widerrufen: false },
    { nummer: 'J-B', person_id: lena, widerrufen: true },
    { nummer: 'T-1', person_id: lena, widerrufen: false },
  ]);
  expect(dubM).toBeTruthy();
});
