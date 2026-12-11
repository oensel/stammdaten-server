// Stories 10.1 bis 10.4 (FR-47, FR-52 bis FR-55, NFR-13): Konten, Mandate, Sichtbarkeit, Zahlungsweise
import { afterEach, beforeEach, expect, it } from 'vitest';
import { zahlungsweiseFuer } from '../src/module/finanzen/zahlung.js';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

const IBAN = 'DE89370400440532013000';
let t; let baum; let jc; let kassierer; let adminJc; let trainerT; let schuelerT; let sa; let lvKonto;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
beforeEach(async () => {
  t = await neueApp({ uhr: () => new Date('2026-06-15T10:00:00Z') });
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{vereine:finanzen,zahlungen:mandate}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await q(`update personen set geburtsdatum = '1980-01-01' where benutzer_id = (select id from benutzer where benutzername = 'trainer1')`);
  await q(`update personen set geburtsdatum = '2012-03-04' where benutzer_id = (select id from benutzer where benutzername = 'schueler1')`);
  await gibRolle(t.pool, 'pruefer1', 'verbandskassierer', baum.lv);
  kassierer = await verbandsToken(t, 'pruefer1', baum.lv);
  adminJc = await tok('admin1');
  trainerT = await tok('trainer1');
  schuelerT = await tok('schueler1');
  await q(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  sa = (await t.login('eltern1')).body.access_token;
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const konto = (token, extra = {}) => api('POST', '/v2/konten', { inhaber: 'person', kontoinhaber: 'Thomas Trainer', iban: IBAN, ...extra }, token);
const richteGlaeubigerEin = async () => {
  lvKonto = (await konto(kassierer, { inhaber: 'verband', verband_id: baum.lv, kontoinhaber: 'LV', iban: 'DE02120300000000202051' })).body;
  return api('PUT', `/v2/verbaende/${baum.lv}/glaeubiger`, { glaeubiger_id: 'DE98ZZZ09999999999', konto_id: lvKonto.id }, kassierer);
};

it('10.1: Konten gehören einem Inhaber, die IBAN ist verschlüsselt und nie im Klartext sichtbar, Dubletten je Inhaber werden erkannt', async () => {
  const r = await konto(trainerT);
  expect(r).toMatchObject({ status: 201, body: { kontoinhaber: 'Thomas Trainer', iban_maske: 'DE89 **** **** **** 3000' } });
  expect(JSON.stringify(r.body)).not.toContain(IBAN);
  const zeile = (await q('select iban_verschluesselt, iban_hash from konten where id = $1', [r.body.id]))[0];
  expect(zeile.iban_verschluesselt).not.toContain(IBAN);
  expect(zeile.iban_hash).toMatch(/^[0-9a-f]{64}$/);
  expect((await konto(trainerT, { iban: 'DE89 3704 0044 0532 0130 00' })).body.code).toBe('konto_vorhanden');
  expect((await konto(trainerT, { iban: 'DE00 1234 5678 9012 3456' })).body.code).toBe('iban_ungueltig');
  expect((await konto(trainerT, { iban: 'DE89370400440532013001' })).body.code).toBe('iban_ungueltig');
  const liste = await api('GET', '/v2/konten', null, trainerT);
  expect(JSON.stringify(liste.body)).not.toContain(IBAN);
  expect(liste.body.konten).toHaveLength(1);
  expect((await api('GET', '/v2/konten', null, schuelerT)).body.konten).toEqual([]); // fremde Konten sieht niemand
  expect((await api('DELETE', `/v2/konten/${r.body.id}`, null, schuelerT)).status).toBe(404);
  expect((await api('DELETE', `/v2/konten/${r.body.id}`, null, trainerT)).status).toBe(200);
});

it('10.1/10.3: der Super-Admin sieht eine IBAN nur per Notfallzugriff mit Grund und Audit', async () => {
  const k = (await konto(trainerT)).body;
  expect((await api('POST', `/v2/konten/${k.id}/notfallzugriff`, { grund: 'x' }, trainerT)).status).toBe(404);
  const r = await api('POST', `/v2/konten/${k.id}/notfallzugriff`, { grund: 'Rückfrage der Bank' }, sa);
  expect(r.body.iban).toBe(IBAN);
  expect(await q(`select grund from protokoll where aktion = 'bankdaten_notfallzugriff'`)).toEqual([{ grund: 'Rückfrage der Bank' }]);
});

it('10.2: Mandate: Zustimmung, Volljährigkeit, ein aktives je Konto und Gläubiger, Gläubiger-ID; Konto mit Mandat nicht löschbar; Widerruf', async () => {
  const k = (await konto(trainerT)).body;
  const ohne = await api('POST', '/v2/mandate', { konto_id: k.id, glaeubiger_verband_id: baum.lv, haekchen: true }, trainerT);
  expect(ohne.body.code).toBe('glaeubiger_unvollstaendig'); // der Landesverband hat noch keine Gläubiger-ID
  expect((await richteGlaeubigerEin()).status).toBe(200);
  expect((await api('POST', '/v2/mandate', { konto_id: k.id, glaeubiger_verband_id: baum.lv, haekchen: false }, trainerT)).body.code).toBe('zustimmung_fehlt');
  const m = await api('POST', '/v2/mandate', { konto_id: k.id, glaeubiger_verband_id: baum.lv, haekchen: true }, trainerT);
  expect(m).toMatchObject({ status: 201, body: { status: 'aktiv', art: 'core', text_version: 'v1', konto: { iban: 'DE89 **** **** **** 3000' } } });
  expect(m.body.referenz).toMatch(/^M[0-9A-F]{18}$/);
  expect(JSON.stringify(m.body)).not.toContain(IBAN);
  const gespeichert = (await q('select haekchen, text_volltext, erteilt_von, erteilt_am from mandate where id = $1', [m.body.id]))[0];
  expect(gespeichert).toMatchObject({ haekchen: true });
  expect(gespeichert.text_volltext).toContain('Lastschrift');
  expect((await q(`select count(*)::int n from nachrichten where art = 'mandat_erteilt'`))[0].n).toBe(1);
  expect((await api('POST', '/v2/mandate', { konto_id: k.id, glaeubiger_verband_id: baum.lv, haekchen: true }, trainerT)).body.code).toBe('mandat_vorhanden');
  expect((await api('DELETE', `/v2/konten/${k.id}`, null, trainerT)).body.code).toBe('konto_mit_mandat');
  // Minderjährige erteilen keine Mandate
  const kk = (await konto(schuelerT, { kontoinhaber: 'Lena', iban: 'DE02120300000000202051' })).body;
  expect((await api('POST', '/v2/mandate', { konto_id: kk.id, glaeubiger_verband_id: baum.lv, haekchen: true }, schuelerT)).body.code).toBe('minderjaehrig');
  const w = await api('POST', `/v2/mandate/${m.body.id}/widerruf`, null, trainerT);
  expect(w).toMatchObject({ status: 200, body: { status: 'widerrufen', forderungen_auf_ueberweisung: 0 } });
  expect((await q('select aufbewahren_bis::text from mandate where id = $1', [m.body.id]))[0].aufbewahren_bis).toBe('2027-08-15'); // 14 Monate
  expect((await api('POST', `/v2/mandate/${m.body.id}/widerruf`, null, trainerT)).body.code).toBe('status_unzulaessig');
  expect((await api('DELETE', `/v2/konten/${k.id}`, null, trainerT)).status).toBe(200);
});

it('10.2: B2B-Mandate nur für Vereinskonten, bis zur Bankbestätigung ausstehend', async () => {
  await richteGlaeubigerEin();
  const pk = (await konto(trainerT)).body;
  expect((await api('POST', '/v2/mandate', { konto_id: pk.id, glaeubiger_verband_id: baum.lv, art: 'b2b', haekchen: true }, trainerT)).body.code).toBe('b2b_nur_vereine');
  const vk = (await konto(adminJc, { inhaber: 'verein', verein_id: jc, kontoinhaber: 'JC Demo e.V.', iban: 'DE44500105175407324931' })).body;
  const m = await api('POST', '/v2/mandate', { konto_id: vk.id, glaeubiger_verband_id: baum.lv, art: 'b2b', haekchen: true }, adminJc);
  expect(m.body.status).toBe('bankbestaetigung_ausstehend');
  expect((await q(`select count(*)::int n from nachrichten where art = 'mandat_b2b'`))[0].n).toBe(1);
  expect((await api('POST', `/v2/mandate/${m.body.id}/bankbestaetigung`, null, adminJc)).status).toBe(404);
  expect((await api('POST', `/v2/mandate/${m.body.id}/bankbestaetigung`, null, kassierer)).body.status).toBe('aktiv');
});

it('10.3: Kontoinhaber sehen eigene Mandate, der Kassierer des Gläubigers nur die mit seinem Gläubiger, alle anderen 404', async () => {
  await richteGlaeubigerEin();
  const k = (await konto(trainerT)).body;
  const m = (await api('POST', '/v2/mandate', { konto_id: k.id, glaeubiger_verband_id: baum.lv, haekchen: true }, trainerT)).body;
  expect((await api('GET', `/v2/mandate/${m.id}`, null, trainerT)).status).toBe(200);
  const lv = await api('GET', '/v2/mandate', null, kassierer);
  expect(lv.body.mandate.map((x) => x.id)).toEqual([m.id]);
  expect(JSON.stringify(lv.body)).not.toContain(IBAN);
  expect((await api('GET', `/v2/mandate/${m.id}`, null, kassierer)).status).toBe(200);
  expect((await api('GET', `/v2/mandate/${m.id}`, null, schuelerT)).status).toBe(404);
  expect((await api('GET', `/v2/mandate/${m.id}`, null, adminJc)).status).toBe(404);
});

it('10.3: Dojo Master Pro liest nur Mandate mit dem eigenen Verein als Gläubiger und meldet die Nutzung', async () => {
  const k = (await konto(trainerT)).body;
  const m = (await api('POST', '/v2/mandate', { konto_id: k.id, glaeubiger_verein_id: jc, haekchen: true }, trainerT)).body;
  const dojo = (await t.login('admin1', { client_id: 'dojo-master-pro' })).body.access_token;
  const r = await api('GET', `/v2/vereine/${jc}/vereinsmandate`, null, dojo);
  expect(r.body.mandate.map((x) => x.id)).toEqual([m.id]);
  expect(JSON.stringify(r.body)).not.toContain(IBAN);
  expect((await api('POST', `/v2/mandate/${m.id}/nutzung`, null, dojo)).status).toBe(200);
  expect((await q('select zuletzt_genutzt_am from mandate where id = $1', [m.id]))[0].zuletzt_genutzt_am).not.toBeNull();
  await q(`update anwendungen set scopes = array_remove(scopes, 'zahlungen:mandate') where schluessel = $1`, [CLIENT]);
  expect((await api('GET', `/v2/vereine/${jc}/vereinsmandate`, null, await tok('admin1'))).status).toBe(404); // ohne Scope zahlungen:mandate
});

it('10.4: Zahlungsweise: Lastschrift nur mit Mandat und ab dem nächsten Monatsersten, der LV wird informiert; ohne Eintrag Überweisung; unvollständiger LV', async () => {
  expect((await api('PUT', `/v2/vereine/${jc}/zahlungsweise`, { art: 'lastschrift' }, adminJc)).body.code).toBe('glaeubiger_unvollstaendig');
  expect((await api('GET', `/v2/verbaende/${baum.lv}/glaeubiger`, null, kassierer)).body.vollstaendig).toBe(false);
  await richteGlaeubigerEin();
  expect((await api('GET', `/v2/verbaende/${baum.lv}/glaeubiger`, null, kassierer)).body.vollstaendig).toBe(true);
  expect((await api('PUT', `/v2/vereine/${jc}/zahlungsweise`, { art: 'lastschrift' }, adminJc)).body.code).toBe('mandat_fehlt');
  const vk = (await konto(adminJc, { inhaber: 'verein', verein_id: jc, kontoinhaber: 'JC Demo e.V.', iban: 'DE44500105175407324931' })).body;
  await api('POST', '/v2/mandate', { konto_id: vk.id, glaeubiger_verband_id: baum.lv, haekchen: true }, adminJc);
  const r = await api('PUT', `/v2/vereine/${jc}/zahlungsweise`, { art: 'lastschrift' }, adminJc);
  expect(r).toMatchObject({ status: 200, body: { art: 'lastschrift', gueltig_ab: '2026-07-01', verband_id: baum.lv } });
  expect((await q(`select count(*)::int n from nachrichten where art = 'zahlungsweise_gewechselt'`))[0].n).toBeGreaterThan(0);
  expect(await zahlungsweiseFuer(t.pool, { vereinId: jc, verbandId: baum.lv, monat: '2026-06-01' })).toEqual({ art: 'ueberweisung', mandat_id: null }); // laufender Monat bleibt
  expect((await zahlungsweiseFuer(t.pool, { vereinId: jc, verbandId: baum.lv, monat: '2026-07-01' })).art).toBe('lastschrift');
  // Wechsel zurück lässt das Mandat bestehen
  await api('PUT', `/v2/vereine/${jc}/zahlungsweise`, { art: 'ueberweisung' }, adminJc);
  expect((await q(`select count(*)::int n from mandate where status = 'aktiv'`))[0].n).toBe(1);
  expect((await api('PUT', `/v2/vereine/${jc}/zahlungsweise`, { art: 'ueberweisung' }, trainerT)).status).toBe(404);
  const lesen = await api('GET', `/v2/vereine/${jc}/zahlungsweise`, null, adminJc);
  expect(lesen.body.verband_id).toBe(baum.lv);
  // Verbandswechsel: gegenüber dem neuen LV gilt wieder Überweisung bis zur neuen Festlegung
  expect(await zahlungsweiseFuer(t.pool, { vereinId: jc, verbandId: baum.bezirk, monat: '2026-07-01' })).toEqual({ art: 'ueberweisung', mandat_id: null });
});
