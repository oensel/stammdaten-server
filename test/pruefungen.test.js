// Stories 6.5 bis 6.7 (FR-36, FR-38, FR-39, FR-46): Prüfungen nach Zuständigkeit, Anmeldung, Ergebnisse, Abschluss in einem Vorgang
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let djb; let ordnung; let lena; let lenaM; let prueferT; let trainerT; let module5;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{graduierungen:lesen,graduierungen:schreiben,lizenzen:lesen,lizenzen:schreiben,vereine:finanzen,mitglieder:verwaltung}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  djb = await verbandsToken(t, 'admin1', baum.djb);
  // Prüfungsordnung mit zwei Modulen für den 7. Kyu (Mindestalter 0, Wartezeit 0) und Preise
  const o = await t.api('POST', '/v2/pruefungsordnungen', {
    name: 'Kyu 2025', art: 'kyu', gueltig_ab: '2025-01-01',
    grade: [{ ziel_stufe: 8, mindestalter_jahre: 0, module: [{ schluessel: 'G', name: 'Grundlagen' }] }, { ziel_stufe: 7, mindestalter_jahre: 0, module: [{ schluessel: 'S', name: 'Stand' }, { schluessel: 'B', name: 'Boden' }] }],
  }, djb);
  ordnung = o.body;
  module5 = Object.fromEntries(ordnung.module.filter((m) => m.ziel_stufe === 7).map((m) => [m.schluessel, m.id]));
  for (const [art, preis] of [['pruefungsgebuehr_kyu', 500], ['modulgebuehr_kyu', 100], ['graduierungsgebuehr_kyu', 300]]) {
    await q(`insert into gebuehrenregeln (art, setzer_verband_id, ebene, preis_cent, zahler, empfaenger, gueltig_ab) select $1, $2, 1, $3, standard_zahler, standard_empfaenger, '2025-01-01' from gebuehrenarten where schluessel = $1`, [art, baum.djb, preis]);
  }
  // Kyu-Prüfer: Lizenz für den Landesverband, Prüfer-Benutzer pruefer1
  await t.api('POST', '/v2/personen/' + (await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'pruefer1')`))[0].id + '/lizenzen', {}, djb).catch(() => {});
  [{ id: lenaM, person_id: lena }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  await q('delete from graduierung_quellen where graduierung_id in (select id from graduierungen where person_id = $1)', [lena]);
  await q('delete from graduierungen where person_id = $1', [lena]);
  await q(`update personen set geburtsdatum = '2014-03-04' where id = $1`, [lena]);
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, quelle) values ($1,$2,'kyu',8,'2025-06-01','import')`, [jc, lenaM]);
  const art = (await q(`select id from lizenzarten where schluessel = 'kyu_pruefer'`))[0].id;
  const prueferPerson = (await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'pruefer1')`))[0]?.id;
  if (prueferPerson) await q('insert into lizenzen (lizenzart_id, person_id, gilt_in_verband_id) values ($1,$2,$3)', [art, prueferPerson, baum.lv]);
  prueferT = await tok('pruefer1', jc);
  trainerT = await tok('trainer1', jc);
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const neuePruefung = async (extra = {}, token = trainerT) => (await api('POST', '/v2/pruefungen', { art: 'kyu', verein_id: jc, datum: '2026-06-01', ort: 'Dojo', ...extra }, token));
const meldeAn = (id, extra = {}, token = trainerT) => api('POST', `/v2/pruefungen/${id}/teilnehmer`, { person_id: lena, verein_id: jc, ...extra }, token);

it('6.5: Trainer legen Kyu-Prüfungen an, ohne abnehmen zu dürfen; die 1.-Kyu- und Dan-Prüfung gehören zu Kreis und Verband', async () => {
  const p = await neuePruefung();
  expect(p).toMatchObject({ status: 201, body: { verein_id: jc, art: 'kyu', status: 'geplant', pruefungsordnung_id: ordnung.id } });
  expect((await neuePruefung({}, await tok('schueler1', jc))).status).toBe(404);
  expect((await neuePruefung({ ist_1_kyu_pruefung: true })).body.code).toBe('traeger_ungueltig');
  expect((await api('POST', '/v2/pruefungen', { art: 'kyu', verband_id: baum.kreis, ist_1_kyu_pruefung: true }, trainerT)).status).toBe(404); // Trainer sind kein Kreis-Dan-Vorsitzender
  expect((await api('POST', '/v2/pruefungen', { art: 'dan', verband_id: baum.lv }, trainerT)).status).toBe(404);
  expect((await api('POST', '/v2/pruefungen', { art: 'dan', verein_id: jc }, trainerT)).body.code).toBe('traeger_ungueltig');
});

it('6.6: Anmeldung nur im Status geplant mit fehlenden Modulen; niemand prüft sich selbst; Statusfolge', async () => {
  const p = (await neuePruefung()).body;
  const a = await meldeAn(p.id);
  expect(a).toMatchObject({ status: 201, body: { angestrebt: { art: 'kyu', stufe: 7 } } });
  expect(a.body.module.map((m) => m.schluessel).sort()).toEqual(['B', 'S']);
  expect((await meldeAn(p.id)).body.code).toBe('schon_angemeldet');
  expect((await api('DELETE', `/v2/pruefungen/${p.id}/teilnehmer/${lena}`, null, trainerT)).status).toBe(200);
  expect((await meldeAn(p.id, { module: [module5.S] })).body.module).toHaveLength(1);
  expect((await api('DELETE', `/v2/pruefungen/${p.id}/teilnehmer/${lena}`, null, trainerT)).status).toBe(200);
  const fremdesModul = ordnung.module.find((m) => m.ziel_stufe === 8).id;
  expect((await meldeAn(p.id, { module: [fremdesModul] })).body.code).toBe('modul_nicht_waehlbar');
  // Selbstprüfung: trainer1 ist selbst Person
  const eigene = (await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'trainer1')`))[0];
  if (eigene) expect((await meldeAn(p.id, { person_id: eigene.id })).status).toBeGreaterThanOrEqual(400);
  // Statusfolge
  expect((await api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT)).body.code).toBe('status_unzulaessig');
  expect((await api('POST', `/v2/pruefungen/${p.id}/durchfuehrung`, null, trainerT)).status).toBe(200);
  expect((await meldeAn(p.id)).body.code).toBe('status_unzulaessig'); // nur geplant
  expect((await api('POST', `/v2/pruefungen/${p.id}/durchfuehrung`, null, trainerT)).body.code).toBe('status_unzulaessig');
});

it('6.7: der Abschluss erzeugt Modulergebnisse, Graduierung und alle Forderungen in einem Vorgang, idempotent', async () => {
  const p = (await neuePruefung()).body;
  await meldeAn(p.id);
  await api('POST', `/v2/pruefungen/${p.id}/durchfuehrung`, null, trainerT);
  const ergebnis = (modul, e, token = prueferT) => api('PUT', `/v2/pruefungen/${p.id}/teilnehmer/${lena}/module/${modul}`, { ergebnis: e }, token);
  expect((await ergebnis(module5.S, 'bestanden', trainerT)).status).toBe(404); // Trainer nehmen nicht ab
  expect((await ergebnis(module5.S, 'bestanden')).status).toBe(200);
  expect((await api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT)).body.code).toBe('ergebnisse_fehlen');
  expect((await ergebnis(module5.B, 'nicht_bestanden')).status).toBe(200);
  // Boden nicht bestanden: Modulergebnis nur für Stand, keine Graduierung
  let r = await api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT);
  expect(r.status).toBe(200);
  expect(r.body.status).toBe('abgeschlossen');
  expect(await q('select count(*)::int n from modul_ergebnisse where person_id = $1', [lena])).toEqual([{ n: 1 }]);
  expect((await q('select count(*)::int n from graduierungen where person_id = $1 and stufe = 7', [lena]))[0].n).toBe(0);
  const f1 = await q(`select art, betrag_cent, status from forderungen where person_id = $1 order by art, modul`, [lena]);
  expect(f1.map((x) => `${x.art}:${x.betrag_cent}`)).toEqual(['modulgebuehr_kyu:100', 'modulgebuehr_kyu:100', 'pruefungsgebuehr_kyu:500']); // auch das nicht bestandene Modul kostet
  // zweiter Abschluss: nichts doppelt
  r = await api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT);
  expect(r.body.bereits_abgeschlossen).toBe(true);
  expect(await q('select count(*)::int n from forderungen where person_id = $1', [lena])).toEqual([{ n: 3 }]);
});

it('6.7: Pflichtmodule über mehrere Prüfungen verteilt ergeben die Graduierung samt Urkunde und Gebühr; Wiederholungen kosten erneut', async () => {
  const lauf = async (module, ergebnisse) => {
    const p = (await neuePruefung()).body;
    await meldeAn(p.id, { module });
    await api('POST', `/v2/pruefungen/${p.id}/durchfuehrung`, null, trainerT);
    for (const [m, e] of ergebnisse) await api('PUT', `/v2/pruefungen/${p.id}/teilnehmer/${lena}/module/${m}`, { ergebnis: e }, prueferT);
    return api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT);
  };
  await lauf([module5.S], [[module5.S, 'bestanden']]);
  expect((await q('select count(*)::int n from graduierungen where person_id = $1 and stufe = 7', [lena]))[0].n).toBe(0);
  const r = await lauf([module5.B], [[module5.B, 'bestanden']]);
  expect(r.status).toBe(200);
  const g = await q(`select urkunden_nr, quelle, datum::text, pruefung_id from graduierungen where person_id = $1 and stufe = 7`, [lena]);
  expect(g).toHaveLength(1);
  expect(g[0]).toMatchObject({ quelle: 'pruefung', datum: '2026-06-01' });
  expect(g[0].urkunden_nr).toMatch(/^KYU-\d+$/);
  const marke = await q(`select betrag_cent, zahler_verein_id, empfaenger_verband_id from forderungen where art = 'graduierungsgebuehr_kyu'`);
  expect(marke).toEqual([{ betrag_cent: 300, zahler_verein_id: jc, empfaenger_verband_id: baum.lv }]); // Prüfungsmarke: Verein an Landesverband
  expect((await q(`select count(*)::int n from forderungen where art = 'pruefungsgebuehr_kyu'`))[0].n).toBe(2); // je Prüfung einmal
});

it('6.7: scheitert eine Forderung, wird der gesamte Abschluss zurückgerollt (SYS-INT-008)', async () => {
  const p = (await neuePruefung()).body;
  await meldeAn(p.id);
  await api('POST', `/v2/pruefungen/${p.id}/durchfuehrung`, null, trainerT);
  for (const m of Object.values(module5)) await api('PUT', `/v2/pruefungen/${p.id}/teilnehmer/${lena}/module/${m}`, { ergebnis: 'bestanden' }, prueferT);
  await q(`alter table forderungen add constraint test_ausfall check (art <> 'graduierungsgebuehr_kyu')`);
  const r = await api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT);
  expect(r.status).toBeGreaterThanOrEqual(500);
  expect((await q('select status from pruefungen where id = $1', [p.id]))[0].status).toBe('durchgefuehrt');
  expect(await q('select count(*)::int n from modul_ergebnisse')).toEqual([{ n: 0 }]);
  expect(await q('select count(*)::int n from forderungen')).toEqual([{ n: 0 }]);
  expect((await q('select count(*)::int n from graduierungen where person_id = $1 and stufe = 7', [lena]))[0].n).toBe(0);
  await q('alter table forderungen drop constraint test_ausfall');
  expect((await api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT)).status).toBe(200);
  expect((await q('select count(*)::int n from graduierungen where person_id = $1 and stufe = 7', [lena]))[0].n).toBe(1);
});
