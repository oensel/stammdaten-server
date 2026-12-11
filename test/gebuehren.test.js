// Epic 5 (FR-40 bis FR-44, FR-49): Gebührenarten, Regeln, Auflösung, Forderungen, Vereinsforderungen
import { afterEach, beforeEach, expect, it } from 'vitest';
import { inTransaktion } from '../src/db.js';
import { forderungErstatten, forderungErzeugen, forderungStatus, forderungStornieren, preisAufloesen } from '../src/module/finanzen/dienst.js';
import { fuehreAus } from '../src/worker.js';
import { systemCtx } from '../src/pipeline/ctx.js';
import { gibRolle, verbandsbaum, verbandsToken, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let b; let djb; let lv; let uhr; let ctx; let lena; let adminJc;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
beforeEach(async () => {
  uhr = new Date('2026-06-01T10:00:00Z');
  t = await neueApp({ uhr: () => uhr });
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{vereine:finanzen,forderungen:verein}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  b = await neuerVerein(t.pool, baum.kreis);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  djb = await verbandsToken(t, 'admin1', baum.djb);
  lv = await verbandsToken(t, 'pruefer1', baum.lv);
  adminJc = await tok('admin1');
  lena = (await q(`select id from personen where vorname = 'Lena'`))[0].id;
  ctx = systemCtx('test', { jetzt: uhr });
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const regel = (token, art, preis_cent, extra = {}) => api('POST', '/v2/gebuehrenregeln', { art, preis_cent, gueltig_ab: '2026-06-01', ...extra }, token);
const setze = (art, setzer, preis, ab = '2026-01-01', extra = {}) => q(
  `insert into gebuehrenregeln (art, setzer_verband_id, setzer_verein_id, ebene, preis_cent, modul, ziel_stufe, zahler, empfaenger, gueltig_ab)
   select $1, $2, $3, $4, $5, $6, $7, coalesce($8, a.standard_zahler), coalesce($9, a.standard_empfaenger), $10::date from gebuehrenarten a where a.schluessel = $1`,
  [art, setzer.verband ?? null, setzer.verein ?? null, setzer.ebene, preis, extra.modul ?? null, extra.stufe ?? null, extra.zahler ?? null, extra.empfaenger ?? null, ab]);
const DJB = () => ({ verband: baum.djb, ebene: 1 });
const LV = () => ({ verband: baum.lv, ebene: 2 });
const KREIS = () => ({ verband: baum.kreis, ebene: 4 });
const loese = (art, extra = {}) => preisAufloesen(ctx, t.pool, { art, bezug_id: jc, datum: '2026-06-01', ...extra });

it('5.1: der Katalog enthält die Gebührenarten, Kyu und Dan getrennt; nur der DJB ändert die Entscheidungsebene, auditiert', async () => {
  const r = await api('GET', '/v2/gebuehrenarten', null, lv);
  const nach = Object.fromEntries(r.body.gebuehrenarten.map((a) => [a.schluessel, a]));
  for (const k of ['judopass', 'jahressichtmarke', 'modulgebuehr_kyu', 'modulgebuehr_dan', 'graduierungsgebuehr_kyu', 'graduierungsgebuehr_dan', 'startgeld']) expect(nach[k]).toBeTruthy();
  expect(nach.modulgebuehr_kyu.ziel_art).toBe('kyu');
  expect(nach.modulgebuehr_dan.ziel_art).toBe('dan');
  expect(nach.judopass).toMatchObject({ setzende_ebene_name: 'djb', entscheidungsebene_name: 'kreis' });
  const p = await api('PATCH', '/v2/gebuehrenarten/judopass', { entscheidungsebene: 'landesverband' }, djb);
  expect(p).toMatchObject({ status: 200, body: { entscheidungsebene: 2 } });
  const a = await q(`select alt, neu from protokoll where aktion = 'entscheidungsebene_geaendert'`);
  expect(a[0].alt.entscheidungsebene).toBe(4);
  expect(a[0].neu.entscheidungsebene).toBe(2);
  expect((await api('PATCH', '/v2/gebuehrenarten/judopass', { entscheidungsebene: 'verein' }, lv)).status).toBe(404);
  expect((await api('PATCH', '/v2/gebuehrenarten/judopass', { setzende_ebene: 'verein', entscheidungsebene: 'djb' }, djb)).body.code).toBe('ebene_ungueltig');
  expect((await api('PATCH', '/v2/gebuehrenarten/judopass', { standard_zahler: 'verein', standard_empfaenger: 'kreis' }, djb)).body.code).toBe('zahler_empfaenger_unzulaessig');
});

it('5.2: Regeln nur im Rahmen der Entscheidungsebene, ab heute, mit Zahler-Regel P10 und Ausnahme P16', async () => {
  expect((await regel(djb, 'judopass', 1500)).status).toBe(201);
  expect((await regel(lv, 'judopass', 1800)).status).toBe(201); // LV überschreibt (Entscheidungsebene Kreis)
  expect((await regel(lv, 'judopass', 1900, { gueltig_ab: '2026-05-31' })).body.code).toBe('stichtag_vergangenheit');
  expect((await regel(lv, 'judopass', 1900)).body.code).toBe('regel_vorhanden');
  expect((await regel(lv, 'mitgliedsbeitrag', 1000)).body.code).toBe('ebene_unzulaessig'); // liegt ganz beim Verein
  expect((await regel(lv, 'graduierungsgebuehr_dan', 5000)).status).toBe(201);
  expect((await regel(djb, 'judopass', 1500, { gueltig_ab: '2026-07-01', empfaenger: 'kreis' })).body.code).toBe('zahler_empfaenger_unzulaessig');
  expect((await regel(djb, 'startgeld', 500, { empfaenger: 'djb' })).status).toBe(201); // P16: Startgeld geht an den Veranstalter
  expect((await regel(adminJc, 'pruefungsgebuehr_kyu', 800)).status).toBe(201); // der Verein überschreibt seine Prüfungsgebühr
  expect((await regel(adminJc, 'judopass', 800)).body.code).toBe('ebene_unzulaessig');
  const trainer = await tok('trainer1');
  expect((await regel(trainer, 'pruefungsgebuehr_kyu', 800)).status).toBe(404);
  expect(await q(`select count(*)::int n from protokoll where aktion = 'gebuehrenregel_geaendert'`)).toEqual([{ n: 5 }]);
});

it('5.2: Modulpreise mit Standard je Gradart, Preis je Zielgrad, abweichendes Modul und 0 €; die Ebene sieht Wert und Quelle', async () => {
  expect((await regel(djb, 'modulgebuehr_kyu', 0)).status).toBe(201);
  expect((await regel(djb, 'modulgebuehr_kyu', 500, { ziel_stufe: 3 })).status).toBe(201);
  expect((await regel(djb, 'modulgebuehr_kyu', 900, { modul: 'kata' })).status).toBe(201);
  expect((await regel(djb, 'judopass', 100, { modul: 'kata' })).body.code).toBe('preisart_unzulaessig');
  const g = await api('GET', '/v2/gebuehrenregeln/geltend?art=modulgebuehr_kyu&datum=2026-06-02', null, lv);
  expect(g.body.regel).toMatchObject({ preis_cent: 0, ebene: 1, ebene_name: 'djb', quelle: { verband_id: baum.djb } });
  await regel(lv, 'judopass', 1800);
  await regel(djb, 'judopass', 1500);
  const j = await api('GET', '/v2/gebuehrenregeln/geltend?art=judopass', null, lv);
  expect(j.body.regel).toMatchObject({ preis_cent: 1800, ebene_name: 'landesverband', quelle: { verband_id: baum.lv } });
  expect((await api('GET', '/v2/gebuehrenregeln/geltend?art=judopass', null, await tok('trainer1'))).status).toBe(404);
});

// SYS-UNIT-002: tabellengetrieben, je Zeile der Entscheidungstabelle (FR-41)
const TABELLE = [
  // art, Standardpreis (DJB), erwarteter Zahler, Empfängerart, Empfänger
  ['judopass', 1500, 'verein', 'landesverband', () => ({ art: 'verband', id: baum.lv })],
  ['jahressichtmarke', 700, 'verein', 'landesverband', () => ({ art: 'verband', id: baum.lv })],
  ['pruefungsgebuehr_kyu', 800, 'person', 'verein', () => ({ art: 'verein', id: jc })],
  ['modulgebuehr_kyu', 50, 'person', 'verein', () => ({ art: 'verein', id: jc })], // Kyu: Heimatverein, auch wenn ein anderer Verein prüft
  ['graduierungsgebuehr_kyu', 300, 'verein', 'landesverband', () => ({ art: 'verband', id: baum.lv })],
  ['modulgebuehr_dan', 2500, 'person', 'landesverband', () => ({ art: 'verband', id: baum.lv })],
  ['graduierungsgebuehr_dan', 6000, 'person', 'landesverband', () => ({ art: 'verband', id: baum.lv })],
  ['mitgliedsbeitrag', 1200, 'person', 'verein', () => ({ art: 'verein', id: jc })],
];
it.each(TABELLE)('5.3: %s löst Preis, Zahler und Empfänger wie die Entscheidungstabelle auf', async (art, preis, zahler, empfaengerart, empfaenger) => {
  await setze(art, art === 'mitgliedsbeitrag' ? { verein: jc, ebene: 5 } : DJB(), preis);
  const r = await loese(art);
  expect(r).toMatchObject({ preis_cent: preis, zahler, empfaengerart, empfaenger: empfaenger() });
});

it('5.3: die unterste Ebene im Pfad gilt, sonst die nächsthöhere; Stichtage und Leistungsdatum zählen', async () => {
  await setze('judopass', DJB(), 1500);
  expect((await loese('judopass')).preis_cent).toBe(1500);
  await setze('judopass', LV(), 1800);
  expect(await loese('judopass')).toMatchObject({ preis_cent: 1800, ebene: 2 });
  await setze('judopass', KREIS(), 2000, '2026-07-01');
  expect((await loese('judopass')).preis_cent).toBe(1800); // Kreisregel gilt erst ab Juli
  expect((await loese('judopass', { datum: '2026-07-01' })).preis_cent).toBe(2000);
  const anderer = await preisAufloesen(ctx, t.pool, { art: 'judopass', bezug_id: await neuerVerein(t.pool, baum.kreis), datum: '2026-07-15' });
  expect(anderer.preis_cent).toBe(2000); // gleicher Kreis
  expect(await loese('judopass', { datum: '2025-01-01' })).toBeNull(); // vor jeder Regel
  // Modulpreis: Modul vor Zielgrad vor Standard
  await setze('modulgebuehr_kyu', DJB(), 0);
  await setze('modulgebuehr_kyu', DJB(), 500, '2026-01-01', { stufe: 3 });
  await setze('modulgebuehr_kyu', DJB(), 900, '2026-01-01', { modul: 'kata' });
  expect((await loese('modulgebuehr_kyu', { modul: 'kata', ziel_stufe: 3 })).preis_cent).toBe(900);
  expect((await loese('modulgebuehr_kyu', { modul: 'nage', ziel_stufe: 3 })).preis_cent).toBe(500);
  expect((await loese('modulgebuehr_kyu', { modul: 'nage', ziel_stufe: 5 })).preis_cent).toBe(0);
  // Startgeld: der Veranstalter ist Empfänger
  await setze('startgeld', DJB(), 500);
  const s = await loese('startgeld', { veranstalter: { art: 'verein', id: b } });
  expect(s.empfaenger).toEqual({ art: 'verein', id: b });
});

const erzeuge = (c, extra = {}) => forderungErzeugen(ctx, c, {
  art: 'judopass', bezug_art: 'judopass_antrag', bezug_id: 'a0000000-0000-4000-8000-000000000001', zahler: { art: 'verein', id: jc }, verein_id: jc, datum: '2026-06-01', person_id: lena, ...extra,
});

it('5.4: Forderungen entstehen in der Transaktion des Aufrufers, nie doppelt, nie mit 0 €', async () => {
  await setze('judopass', DJB(), 1500);
  // Rollback des Aufrufers nimmt die Forderung mit
  await inTransaktion(t.pool, async (c) => { await erzeuge(c); throw new Error('Abbruch'); }).catch(() => {});
  expect(await q('select count(*)::int n from forderungen')).toEqual([{ n: 0 }]);
  const f1 = await inTransaktion(t.pool, (c) => erzeuge(c));
  expect(f1).toMatchObject({ status: 'offen', betrag_cent: 1500, empfaenger_verband_id: baum.lv, zahler_verein_id: jc, bezugsverein_id: jc });
  const f2 = await inTransaktion(t.pool, (c) => erzeuge(c));
  expect(f2.id).toBe(f1.id);
  expect(await q('select count(*)::int n from forderungen')).toEqual([{ n: 1 }]);
  // Storno, dann ist eine Neuerfassung möglich
  await inTransaktion(t.pool, (c) => forderungStornieren(ctx, c, { id: f1.id, grund: 'Irrtum' }));
  const f3 = await inTransaktion(t.pool, (c) => erzeuge(c));
  expect(f3.id).not.toBe(f1.id);
  // 0 €: keine Forderung
  await setze('jahressichtmarke', DJB(), 0);
  expect(await inTransaktion(t.pool, (c) => erzeuge(c, { art: 'jahressichtmarke', bezug_id: 'a0000000-0000-4000-8000-000000000002' }))).toBeNull();
  // Außerhalb einer Transaktion wird abgewiesen
  await expect(erzeuge(t.pool)).rejects.toThrow();
});

it('5.4: ohne Preis entsteht die Forderung zurückgestellt, der Empfänger erfährt es, der Worker setzt sie mit dem ersten gültigen Preis auf offen', async () => {
  await gibRolle(t.pool, 'trainer1', 'verbandskassierer', baum.lv);
  const trainerId = (await q(`select id from benutzer where benutzername = 'trainer1'`))[0].id;
  const f = await inTransaktion(t.pool, (c) => erzeuge(c));
  expect(f).toMatchObject({ status: 'zurueckgestellt', betrag_cent: null, empfaenger_verband_id: baum.lv });
  expect(await q(`select benutzer_id from nachrichten where art = 'forderung_zurueckgestellt'`)).toEqual([{ benutzer_id: trainerId }]);
  const lauf = () => fuehreAus(t.pool, 'forderungspreise', {}, { jetzt: uhr });
  await lauf();
  expect(await forderungStatus(ctx, t.pool, { id: f.id })).toBe('zurueckgestellt');
  await setze('judopass', DJB(), 1500, '2026-09-01'); // erster Preis ab dem Leistungsdatum
  await setze('judopass', DJB(), 1700, '2026-10-01');
  await lauf();
  const nach = await q('select status, betrag_cent from forderungen where id = $1', [f.id]);
  expect(nach).toEqual([{ status: 'offen', betrag_cent: 1500 }]);
  const v = await q('select von_status, nach_status, grund from forderung_verlauf where forderung_id = $1 order by id', [f.id]);
  expect(v.map((x) => x.nach_status)).toEqual(['zurueckgestellt', 'offen']);
});

it('5.4: Storno und Erstattung mit Grund und Statusweg; Zusammenführen hängt Forderungen zur führenden Person um', async () => {
  await setze('pruefungsgebuehr_kyu', DJB(), 800);
  const mk = (id) => inTransaktion(t.pool, (c) => forderungErzeugen(ctx, c, { art: 'pruefungsgebuehr_kyu', bezug_art: 'pruefung', bezug_id: id, zahler: { art: 'person', id: lena }, verein_id: jc, datum: '2026-06-01', person_id: lena }));
  const a = await mk('b0000000-0000-4000-8000-000000000001');
  expect(a).toMatchObject({ zahler_person_id: lena, empfaenger_verein_id: jc, betrag_cent: 800 });
  await expect(inTransaktion(t.pool, (c) => forderungStornieren(ctx, c, { id: a.id, grund: '' }))).rejects.toThrow();
  await expect(inTransaktion(t.pool, (c) => forderungErstatten(ctx, c, { id: a.id, grund: 'Rückgabe' }))).rejects.toMatchObject({ code: 'status_unzulaessig' }); // noch nicht bezahlt
  await q(`update forderungen set status = 'bezahlt' where id = $1`, [a.id]);
  await expect(inTransaktion(t.pool, (c) => forderungStornieren(ctx, c, { id: a.id, grund: 'zu spät' }))).rejects.toMatchObject({ code: 'status_unzulaessig' });
  const g = await inTransaktion(t.pool, (c) => forderungErstatten(ctx, c, { id: a.id, grund: 'Rückgabe' }));
  expect(g).toMatchObject({ betrag_cent: -800, gutschrift_fuer_id: a.id });
  // Zusammenführen: die Forderungen folgen der führenden Person, die Beträge bleiben
  const [{ person_id: dub }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Lena', 'Dublette') returning person_id`, [b]);
  await q(`update forderungen set zahler_person_id = $2, person_id = $2 where id = $1`, [a.id, dub]);
  await q(`update personen set heimatverein_id = null, zusammengefuehrt_in = $2, zusammengefuehrt_am = now() where id = $1`, [dub, lena]);
  expect(await q('select zahler_person_id, person_id, betrag_cent from forderungen where id = $1', [a.id])).toEqual([{ zahler_person_id: lena, person_id: lena, betrag_cent: 800 }]);
});

it('5.5: Dojo Master Pro sieht nur Forderungen mit dem Verein als Empfänger und meldet „bezahlt“ oder „zurückgebucht“', async () => {
  await setze('pruefungsgebuehr_kyu', DJB(), 800);
  await setze('judopass', DJB(), 1500);
  const mk = (art, id, extra = {}) => inTransaktion(t.pool, (c) => forderungErzeugen(ctx, c, { art, bezug_art: 'x', bezug_id: id, zahler: { art: 'person', id: lena }, verein_id: jc, datum: '2026-06-01', person_id: lena, ...extra }));
  const kyu = await mk('pruefungsgebuehr_kyu', 'c0000000-0000-4000-8000-000000000001');
  await mk('judopass', 'c0000000-0000-4000-8000-000000000002', { zahler: { art: 'verein', id: jc } }); // Empfänger Landesverband
  const liste = await api('GET', `/v2/vereine/${jc}/forderungen`, null, adminJc);
  expect(liste.status).toBe(200);
  expect(liste.body.forderungen.map((f) => f.id)).toEqual([kyu.id]);
  const z = await api('POST', `/v2/forderungen/${kyu.id}/zahlstatus`, { status: 'bezahlt' }, adminJc);
  expect(z).toMatchObject({ status: 200, body: { status: 'bezahlt' } });
  expect((await api('POST', `/v2/forderungen/${kyu.id}/zahlstatus`, { status: 'zurueckgebucht' }, adminJc)).body.status).toBe('zurueckgebucht');
  expect((await api('POST', `/v2/forderungen/${kyu.id}/zahlstatus`, { status: 'erlassen' }, adminJc)).body.code).toBe('status_unbekannt');
  const [{ id: verlauf }] = await q('select count(*)::int as id from forderung_verlauf where forderung_id = $1', [kyu.id]);
  expect(verlauf).toBe(3);
  expect((await api('GET', `/v2/vereine/${b}/forderungen`, null, adminJc)).status).toBe(404);
  await q(`update anwendungen set scopes = array_remove(scopes, 'forderungen:verein') where schluessel = $1`, [CLIENT]);
  expect((await api('GET', `/v2/vereine/${jc}/forderungen`, null, await tok('admin1'))).status).toBe(404);
});
