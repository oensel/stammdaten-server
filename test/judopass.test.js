// Epic 9 (FR-30 bis FR-33, FR-45, AD-14): Judopass mit signierten Codes, Anträgen, Sperrliste, Jahressichtmarken
import { afterEach, beforeEach, expect, it } from 'vitest';
import { codePruefen } from '../src/passwords.js';
import { vereinswechselUebernehmen } from '../src/module/judopass/dienst.js';
import { systemCtx } from '../src/pipeline/ctx.js';
import { gibRolle, verbandsbaum, verbandsToken, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let lv; let adminJc; let lena; let appToken; let sa; let heuer;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
beforeEach(async () => {
  t = await neueApp();
  heuer = new Date().getUTCFullYear();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{lizenzen:lesen,lizenzen:schreiben,lizenzen:judopass,vereine:finanzen,mitglieder:verwaltung}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'trainer1', 'landesvertreter', baum.lv);
  lv = await verbandsToken(t, 'trainer1', baum.lv);
  adminJc = await tok('admin1');
  lena = (await q(`select id from personen where vorname = 'Lena'`))[0].id;
  await q(`delete from lizenzen where art = 'judopass'`);
  for (const [art, preis] of [['judopass', 1500], ['jahressichtmarke', 700]]) {
    await q(`insert into gebuehrenregeln (art, setzer_verband_id, ebene, preis_cent, zahler, empfaenger, gueltig_ab) select $1, $2, 1, $3, standard_zahler, standard_empfaenger, '2020-01-01' from gebuehrenarten where schluessel = $1`, [art, baum.djb, preis]);
  }
  await q(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  sa = (await t.login('eltern1')).body.access_token;
  const scopes = ['mitglieder:lesen', 'lizenzen:judopass'];
  const geheim = (await t.api('POST', '/v2/anwendungen', { schluessel: 'jp-app', name: 'JudoPass', scopes, client_scopes: scopes, port: 9400 }, sa)).body.client_geheimnis;
  appToken = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: 'jp-app', client_secret: geheim })).body.access_token;
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const stelle = (art, extra = {}, person = lena, token = adminJc) => api('POST', `/v2/personen/${person}/judopass/antraege`, { art, ...extra }, token);
const entscheide = (id, extra = { entscheidung: 'genehmigen' }, token = lv) => api('POST', `/v2/judopass/antraege/${id}/entscheidung`, extra, token);
const pruefdaten = async () => (await api('GET', '/v2/judopass/pruefdaten', null, appToken)).body;
const schluesselMap = (pd) => Object.fromEntries(pd.schluessel.map((s) => [s.kid, s]));
const erteile = async (person = lena) => { const a = await stelle('erteilung', {}, person); return entscheide(a.body.id); };

it('9.2/9.3: Erteilung: Antrag im Eingang, Genehmigung legt Pass, Code, Sichtmarke und beide Forderungen atomar an', async () => {
  const a = await stelle('erteilung');
  expect(a).toMatchObject({ status: 201, body: { art: 'erteilung', status: 'offen', verein_id: jc } });
  expect((await api('GET', '/v2/judopass/eingang', null, lv)).body.antraege.map((x) => x.id)).toEqual([a.body.id]);
  expect((await entscheide(a.body.id, { entscheidung: 'genehmigen' }, adminJc)).status).toBe(404); // nur der Landesverband entscheidet
  const r = await entscheide(a.body.id);
  expect(r).toMatchObject({ status: 200, body: { status: 'genehmigt', pass: { gueltig_bis: `${heuer}-12-31` } } });
  expect(r.body.pass.nummer).toMatch(/^JP-\d+$/);
  const f = await q(`select art, betrag_cent, empfaenger_verband_id from forderungen order by art`);
  expect(f).toEqual([{ art: 'jahressichtmarke', betrag_cent: 700, empfaenger_verband_id: baum.lv }, { art: 'judopass', betrag_cent: 1500, empfaenger_verband_id: baum.lv }]);
  expect(await q('select count(*)::int n from judopass_sichtmarken')).toEqual([{ n: 1 }]);
  // der Code ist offline prüfbar (Signatur und Inhalt)
  const pd = await pruefdaten();
  const geprueft = codePruefen(r.body.code, schluesselMap(pd));
  expect(geprueft).toMatchObject({ gueltig: true, inhalt: { n: r.body.pass.nummer, v: 'Lena', b: `${heuer}-12-31` } });
  expect(pd.sperrliste).toEqual([]);
  // ein zweiter Pass entsteht nicht
  expect((await stelle('erteilung')).body.code).toBe('pass_vorhanden');
  expect((await q(`select audit.aktion from protokoll audit where audit.aktion = 'lizenz_ausgestellt' and audit.objekt_art = 'judopass'`))).toHaveLength(1);
});

it('9.3: geänderte Daten seit dem Antrag, Ablehnung nur mit Grund, keine Teilgenehmigung; ein offener Antrag je Art', async () => {
  const a = (await stelle('erteilung')).body;
  expect((await stelle('erteilung')).body.code).toBe('antrag_vorhanden');
  await q(`update personen set nachname = 'Geaendert' where id = $1`, [lena]);
  expect((await entscheide(a.id)).body.code).toBe('daten_geaendert');
  expect((await entscheide(a.id, { entscheidung: 'ablehnen' })).body.code).toBe('grund_fehlt');
  const ab = await entscheide(a.id, { entscheidung: 'ablehnen', grund: 'Foto fehlt' });
  expect(ab).toMatchObject({ status: 200, body: { status: 'abgelehnt', grund: 'Foto fehlt' } });
  expect((await entscheide(a.id)).body.code).toBe('status_unzulaessig');
  const zurueck = await stelle('erteilung');
  expect((await api('POST', `/v2/judopass/antraege/${zurueck.body.id}/zurueckziehen`, null, adminJc)).body.status).toBe('zurueckgezogen');
  expect((await api('POST', `/v2/judopass/antraege/${zurueck.body.id}/zurueckziehen`, null, adminJc)).body.code).toBe('status_unzulaessig');
});

it('9.2/9.4: Änderung erzeugt einen neuen Code, der alte steht auf der Sperrliste; Ausnahme-Direktänderung mit Grund und Audit', async () => {
  const erst = (await erteile()).body;
  const a = await stelle('aenderung', { daten: { nachname: 'Neuname' } });
  const r = await entscheide(a.body.id);
  expect(r.status).toBe(200);
  expect((await q('select nachname from personen where id = $1', [lena]))[0].nachname).toBe('Neuname');
  expect(r.body.code).not.toBe(erst.code);
  const pd = await pruefdaten();
  expect(pd.sperrliste).toMatchObject([{ grund: 'ersetzt' }]);
  expect(codePruefen(r.body.code, schluesselMap(pd)).inhalt.nn).toBe('Neuname');
  const direkt = await api('POST', `/v2/personen/${lena}/judopass/aenderung`, { daten: { nationalitaet: 'Schweiz' }, grund: 'Pass der Schweiz vorgelegt' }, lv);
  expect(direkt.status).toBe(200);
  expect((await pruefdaten()).sperrliste).toHaveLength(2);
  expect(await q(`select grund from protokoll where aktion = 'lv_direktaenderung' and objekt_art = 'judopass'`)).toEqual([{ grund: 'Pass der Schweiz vorgelegt' }]);
  expect((await api('POST', `/v2/personen/${lena}/judopass/aenderung`, { daten: { nachname: 'X' }, grund: 'x' }, adminJc)).status).toBe(404);
  const anzeige = await api('GET', `/v2/personen/${lena}/judopass`, null, await tok('schueler1'));
  expect(anzeige.body.pass.code).toBeTruthy();
  expect(anzeige.body.historie.map((h) => h.status)).toEqual(['ersetzt', 'ersetzt', 'aktuell']);
});

it('9.5: Sammelverlängerung ohne die Abgewählten; parallele Verlängerungen ergeben genau eine Sichtmarke und eine Forderung', async () => {
  await erteile();
  const andere = (await q(`select person_id from mitglieder where vorname = 'Tim' limit 1`))[0]?.person_id;
  const s = await api('POST', `/v2/vereine/${jc}/judopass/sammelverlaengerung`, { jahr: heuer + 1, abgewaehlt: andere ? [andere] : [] }, adminJc);
  expect(s).toMatchObject({ status: 201, body: { angelegt: 1 } });
  expect((await api('POST', `/v2/vereine/${jc}/judopass/sammelverlaengerung`, { jahr: heuer + 1 }, adminJc)).body).toMatchObject({ angelegt: 0, uebersprungen: [lena] });
  expect((await api('POST', `/v2/vereine/${jc}/judopass/sammelverlaengerung`, { jahr: heuer + 5 }, adminJc)).body.code).toBe('jahr_ungueltig');
  const eingang = (await api('GET', '/v2/judopass/eingang', null, lv)).body.antraege;
  const r = await entscheide(eingang[0].id);
  expect(r.body.pass.gueltig_bis).toBe(`${heuer + 1}-12-31`);
  // eine zweite Verlängerung für dasselbe Jahr verkürzt nichts und bucht nichts doppelt
  const zweite = await stelle('verlaengerung', { jahr: heuer + 1 });
  const r2 = await entscheide(zweite.body.id);
  expect(r2.body.pass.gueltig_bis).toBe(`${heuer + 1}-12-31`);
  expect((await q('select count(*)::int n from forderungen where art = $1', ['jahressichtmarke']))[0].n).toBe(2); // heuer und nächstes Jahr, je einmal
  expect((await q('select count(*)::int n from judopass_sichtmarken'))[0].n).toBe(2);
});

it('9.5: Stornierung der Jahressichtmarke: Gutschrift über finanzen, Gültigkeit zurückgesetzt, neuer Code', async () => {
  await erteile();
  const v = await stelle('verlaengerung', { jahr: heuer + 1 });
  const r = await entscheide(v.body.id);
  const pass = (await q(`select id from lizenzen where art = 'judopass'`))[0].id;
  await q(`update forderungen set status = 'bezahlt' where art = 'jahressichtmarke' and betrag_cent = 700 and leistungsdatum is not null and id in (select id from forderungen where art = 'jahressichtmarke' order by erstellt_am desc limit 1)`);
  const s = await api('POST', `/v2/judopass/${pass}/sichtmarken/${heuer + 1}/storno`, { grund: 'Irrtum' }, lv);
  expect(s).toMatchObject({ status: 200, body: { pass: { gueltig_bis: `${heuer}-12-31` } } });
  expect(s.body.code).not.toBe(r.body.code);
  expect(s.body.forderungen).toEqual({ storniert: 0, erstattet: 1 });
  expect(await q(`select betrag_cent from forderungen where gutschrift_fuer_id is not null`)).toEqual([{ betrag_cent: -700 }]);
  expect((await api('POST', `/v2/judopass/${pass}/sichtmarken/${heuer + 1}/storno`, { grund: 'nochmal' }, lv)).body.code).toBe('status_unzulaessig');
});

it('9.1: Rotation: ein alter Pass bleibt gültig, manipulierte Codes und fremde Schlüssel sind ungültig', async () => {
  const r = (await erteile()).body;
  const alt = (await pruefdaten()).schluessel;
  expect(alt).toHaveLength(1);
  expect((await api('POST', '/v2/judopass/schluessel/rotation', null, lv)).status).toBe(404); // nur der Super-Admin
  expect((await api('POST', '/v2/judopass/schluessel/rotation', null, sa)).status).toBe(201);
  const neu = await pruefdaten();
  expect(neu.schluessel.map((s) => s.status).sort()).toEqual(['aktiv', 'rotiert']);
  expect(codePruefen(r.code, schluesselMap(neu)).gueltig).toBe(true); // der alte Pass bleibt gültig
  const manipuliert = r.code.replace(/\.[^.]+$/, `.${Buffer.from('falsch').toString('base64url')}`);
  expect(codePruefen(manipuliert, schluesselMap(neu))).toMatchObject({ gueltig: false, grund: 'signatur' });
  const teile = r.code.split('.');
  teile[2] = `${teile[2].slice(0, -2)}AA`;
  expect(codePruefen(teile.join('.'), schluesselMap(neu)).gueltig).toBe(false);
  const fremd = { [alt[0].kid]: { oeffentlich: neu.schluessel.find((s) => s.status === 'aktiv').oeffentlich, symmetrisch: alt[0].symmetrisch } };
  expect(codePruefen(r.code, fremd).gueltig).toBe(false);
  expect(codePruefen(r.code, {})).toMatchObject({ gueltig: false, grund: 'schluessel_unbekannt' });
  expect(codePruefen('Quatsch', {}).gueltig).toBe(false);
  // Benutzer-Tokens dürfen die Prüfdaten nicht abrufen
  expect((await api('GET', '/v2/judopass/pruefdaten', null, adminJc)).status).toBeGreaterThanOrEqual(403);
});

it('9.6: Vereinswechsel nimmt offene Anträge mit, die Eingangsbox folgt dem Verbandswechsel; Zusammenführen: der ältere Pass bleibt, der andere kommt auf die Sperrliste', async () => {
  const a = (await stelle('erteilung')).body;
  const neuerVereinId = await neuerVerein(t.pool, baum.kreis);
  expect(await vereinswechselUebernehmen(systemCtx('test'), t.pool, { person_id: lena, nach_verein_id: neuerVereinId })).toBe(1);
  expect((await q('select verein_id from judopass_antraege where id = $1', [a.id]))[0].verein_id).toBe(neuerVereinId);
  await t.pool.query('update judopass_antraege set verein_id = $2 where id = $1', [a.id, jc]);
  // Verbandswechsel: der Verein zieht in einen anderen Landesverband, der Antrag erscheint dort
  const lv2 = (await q(`insert into verbaende (name, typ, uebergeordnet_id) values ('LV2', 'landesverband', $1) returning id`, [baum.djb]))[0].id;
  const bz = (await q(`insert into verbaende (name, typ, uebergeordnet_id) values ('B2', 'bezirk', $1) returning id`, [lv2]))[0].id;
  const kr = (await q(`insert into verbaende (name, typ, uebergeordnet_id) values ('K2', 'kreis', $1) returning id`, [bz]))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, kr]);
  expect((await api('GET', '/v2/judopass/eingang', null, lv)).body.antraege).toEqual([]);
  await gibRolle(t.pool, 'trainer1', 'landesvertreter', lv2);
  const lvNeu = await verbandsToken(t, 'trainer1', lv2);
  expect((await api('GET', '/v2/judopass/eingang', null, lvNeu)).body.antraege.map((x) => x.id)).toEqual([a.id]);
});

it('9.6: Zusammenführen: der ältere Pass bleibt, der andere verweist darauf, sein Code kommt auf die Sperrliste, der bleibende erhält einen neuen; Sichtmarken desselben Jahres nur einmal', async () => {
  await q(`update anwendungen set scopes = scopes || '{mitglieder:verwaltung}' where schluessel = $1`, [CLIENT]);
  const erst = (await erteile()).body; // Lena: Pass (jünger angelegt, siehe unten)
  const v2 = await neuerVerein(t.pool, baum.kreis);
  const [{ person_id: dub }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Lena', 'Dublette') returning person_id`, [v2]);
  await q(`update personen set erstellt_am = '2020-01-01' where id = $1`, [lena]);
  await q(`update personen set erstellt_am = '2021-01-01' where id = $1`, [dub]);
  const art = (await q(`select id from lizenzarten where schluessel = 'judopass'`))[0].id;
  // der Pass der Dublette ist älter
  const [{ id: dubPass }] = await q(`insert into lizenzen (lizenzart_id, person_id, nummer, gueltig_bis, erstellt_am) values ($1, $2, 'JP-ALT', $3, '2019-01-01') returning id`, [art, dub, `${heuer}-12-31`]);
  const kid = (await pruefdaten()).schluessel[0].kid;
  await q(`insert into judopass_codes (lizenz_id, kid, code) values ($1, $2, 'alter-code')`, [dubPass, kid]);
  await q(`insert into judopass_sichtmarken (lizenz_id, jahr) values ($1, $2)`, [dubPass, heuer]);
  const lenaPass = (await q(`select id from lizenzen where person_id = $1 and art = 'judopass'`, [lena]))[0].id;
  const r = await api('POST', '/v2/personen/zusammenfuehrung', { person_ids: [dub, lena], grund: 'Dublette' }, lv);
  expect(r.status).toBe(200);
  const paesse = await q(`select id, person_id, nummer, widerrufen_am is not null as widerrufen from lizenzen where art = 'judopass' order by nummer`);
  expect(paesse.find((p) => p.nummer === 'JP-ALT')).toMatchObject({ person_id: lena, widerrufen: false }); // der ältere Pass bleibt
  expect(paesse.find((p) => p.id === lenaPass).widerrufen).toBe(true);
  const sperre = (await pruefdaten()).sperrliste;
  expect(sperre.some((s) => s.lizenz_id === lenaPass && s.grund === 'widerrufen')).toBe(true);
  const aktuell = (await q(`select code from judopass_codes where lizenz_id = $1 and status = 'aktuell'`, [dubPass]));
  expect(aktuell).toHaveLength(1);
  expect(aktuell[0].code).not.toBe(erst.code);
  expect(codePruefen(aktuell[0].code, schluesselMap(await pruefdaten())).inhalt.n).toBe('JP-ALT');
  // Sichtmarke desselben Jahres: eine bleibt, die andere ist storniert (Gutschrift)
  expect((await q(`select status, count(*)::int n from judopass_sichtmarken where jahr = $1 group by status order by status`, [heuer])).map((x) => `${x.status}:${x.n}`)).toEqual(['gebucht:1', 'storniert:1']);
});
