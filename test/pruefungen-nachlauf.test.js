// Stories 6.8 bis 6.10 (FR-36, FR-37, FR-39): Wartezeit, Mindestalter, Fortschritt, Korrektur, Filter nach Gradart
import { afterEach, expect, it } from 'vitest';
import { fuehreAus } from '../src/worker.js';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let djb; let ordnung; let lena; let lenaM; let prueferT; let trainerT; let modul;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
const api = (method, url, body, token) => t.api(method, url, body, token);

async function aufbau({ wartezeit = null, mindestalter = 0 } = {}) {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{graduierungen:lesen,graduierungen:schreiben,lizenzen:lesen,lizenzen:schreiben,vereine:finanzen,mitglieder:verwaltung,mitglieder:lesen}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  djb = await verbandsToken(t, 'admin1', baum.djb);
  ordnung = (await api('POST', '/v2/pruefungsordnungen', {
    name: 'Kyu 2025', art: 'kyu', gueltig_ab: '2025-01-01',
    grade: [{ ziel_stufe: 8, module: [{ schluessel: 'G', name: 'G' }] }, { ziel_stufe: 7, wartezeit_monate: wartezeit, mindestalter_jahre: mindestalter, module: [{ schluessel: 'S', name: 'Stand' }] }],
  }, djb)).body;
  modul = ordnung.module.find((m) => m.ziel_stufe === 7).id;
  for (const [art, preis] of [['pruefungsgebuehr_kyu', 500], ['modulgebuehr_kyu', 100], ['graduierungsgebuehr_kyu', 300]]) {
    await q(`insert into gebuehrenregeln (art, setzer_verband_id, ebene, preis_cent, zahler, empfaenger, gueltig_ab) select $1, $2, 1, $3, standard_zahler, standard_empfaenger, '2025-01-01' from gebuehrenarten where schluessel = $1`, [art, baum.djb, preis]);
  }
  [{ id: lenaM, person_id: lena }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  await q('delete from graduierung_quellen where graduierung_id in (select id from graduierungen where person_id = $1)', [lena]);
  await q('delete from graduierungen where person_id = $1', [lena]);
  await q(`update personen set geburtsdatum = '2014-03-04' where id = $1`, [lena]);
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, quelle) values ($1,$2,'kyu',8,'2025-06-01','import')`, [jc, lenaM]);
  const art = (await q(`select id from lizenzarten where schluessel = 'kyu_pruefer'`))[0].id;
  const prueferPerson = (await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'pruefer1')`))[0]?.id;
  await q('insert into lizenzen (lizenzart_id, person_id, gilt_in_verband_id) values ($1,$2,$3)', [art, prueferPerson, baum.lv]);
  prueferT = await tok('pruefer1', jc);
  trainerT = await tok('trainer1', jc);
}
afterEach(() => t.schliessen());

async function pruefeUndSchliesse(datum, ergebnis = 'bestanden') {
  const p = (await api('POST', '/v2/pruefungen', { art: 'kyu', verein_id: jc, datum, ort: 'Dojo' }, trainerT)).body;
  await api('POST', `/v2/pruefungen/${p.id}/teilnehmer`, { person_id: lena, verein_id: jc }, trainerT);
  await api('POST', `/v2/pruefungen/${p.id}/durchfuehrung`, null, trainerT);
  await api('PUT', `/v2/pruefungen/${p.id}/teilnehmer/${lena}/module/${modul}`, { ergebnis }, prueferT);
  const r = await api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT);
  return { p, r };
}
const lauf = (jetzt) => fuehreAus(t.pool, 'graduierungen', {}, { jetzt: new Date(`${jetzt}T06:00:00Z`) });
const grad7 = async () => q(`select datum::text, urkunden_nr, pruefung_id from graduierungen where person_id = $1 and stufe = 7 and geloescht_am is null and zurueckgenommen_am is null`, [lena]);

it('6.8: vor Ende der Wartezeit bestanden: der Tageslauf erzeugt die Graduierung am Tag des Wartezeitendes genau einmal, mit Urkunden-Nr. und Gebühr', async () => {
  await aufbau({ wartezeit: 6 });
  const { p, r } = await pruefeUndSchliesse('2025-10-01');
  expect(r.status).toBe(200);
  expect(await grad7()).toEqual([]); // Wartezeit läuft bis 2025-12-01
  const f = await api('GET', `/v2/personen/${lena}/modulfortschritt`, null, trainerT);
  expect(f.status).toBe(200);
  expect(f.body.fortschritt).toMatchObject({ ziel: { art: 'kyu', stufe: 7 }, wartezeit_endet_am: '2025-12-01', module: [{ schluessel: 'S', bestanden: true }] });
  await lauf('2025-11-30');
  expect(await grad7()).toEqual([]);
  await lauf('2025-12-01'); await lauf('2025-12-01'); await lauf('2025-12-05');
  const g = await grad7();
  expect(g).toHaveLength(1);
  expect(g[0]).toMatchObject({ datum: '2025-12-01', pruefung_id: p.id });
  expect(g[0].urkunden_nr).toMatch(/^KYU-\d+$/);
  const marke = await q(`select betrag_cent, leistungsdatum::text from forderungen where art = 'graduierungsgebuehr_kyu'`);
  expect(marke).toEqual([{ betrag_cent: 300, leistungsdatum: '2025-10-01' }]); // Leistungsdatum: Tag des letzten Moduls
});

it('6.8: fehlt das Geburtsdatum bei Mindestalter, entsteht keine Graduierung und der Heimatverein wird einmal benachrichtigt', async () => {
  await aufbau({ mindestalter: 8 });
  await q('update personen set geburtsdatum = null where id = $1', [lena]);
  await pruefeUndSchliesse('2025-10-01');
  await lauf('2026-01-01'); await lauf('2026-01-02');
  expect(await grad7()).toEqual([]);
  expect((await q(`select count(*)::int n from nachrichten where art = 'graduierung_geburtsdatum_fehlt'`))[0].n).toBeGreaterThan(0);
  const n1 = (await q(`select count(*)::int n from nachrichten where art = 'graduierung_geburtsdatum_fehlt'`))[0].n;
  await lauf('2026-01-03');
  expect((await q(`select count(*)::int n from nachrichten where art = 'graduierung_geburtsdatum_fehlt'`))[0].n).toBe(n1);
  // Geburtsdatum nachgetragen: Mindestalter 8 erreicht mit 2022-03-04 (2014 + 8)
  await q(`update personen set geburtsdatum = '2014-03-04' where id = $1`, [lena]);
  await lauf('2026-01-04');
  expect(await grad7()).toHaveLength(1);
});

it('6.8: Mindestalter noch nicht erreicht: die Graduierung entsteht am späteren der beiden Tage', async () => {
  await aufbau({ mindestalter: 12 });
  await pruefeUndSchliesse('2025-10-01');
  expect(await grad7()).toEqual([]);
  await lauf('2026-03-03');
  expect(await grad7()).toEqual([]); // 12. Geburtstag am 2026-03-04
  await lauf('2026-03-04');
  expect((await grad7())[0].datum).toBe('2026-03-04');
});

it('6.9: die Korrektur nimmt Graduierung und Ergebnisse zurück, storniert Forderungen, ist auditiert und erlaubt die Neuerfassung', async () => {
  await aufbau();
  const { p } = await pruefeUndSchliesse('2025-10-01');
  expect(await grad7()).toHaveLength(1);
  expect((await api('POST', `/v2/pruefungen/${p.id}/korrektur`, { grund: 'Falsches Ergebnis' }, trainerT)).status).toBe(404);
  const k = await api('POST', `/v2/pruefungen/${p.id}/korrektur`, { grund: 'Falsches Ergebnis' }, prueferT);
  expect(k).toMatchObject({ status: 200, body: { status: 'korrigiert', graduierungen_zurueckgenommen: 1, module_zurueckgenommen: 1 } });
  expect(k.body.forderungen.storniert).toBe(3);
  expect(await grad7()).toEqual([]);
  expect((await q(`select zurueckgenommen_grund from graduierungen where stufe = 7 and person_id = $1`, [lena]))[0].zurueckgenommen_grund).toBe('Falsches Ergebnis');
  expect((await q(`select count(*)::int n from forderungen where status = 'storniert'`))[0].n).toBe(3);
  const a = await q(`select objekt_id, grund from protokoll where aktion = 'pruefung_korrigiert'`);
  expect(a).toEqual([{ objekt_id: p.id, grund: 'Falsches Ergebnis' }]);
  await lauf('2026-01-01'); // der Tageslauf erzeugt aus einer korrigierten Prüfung nichts
  expect(await grad7()).toEqual([]);
  // Neuerfassung: erneut durchführen, Ergebnis, Abschluss
  expect((await api('POST', `/v2/pruefungen/${p.id}/durchfuehrung`, null, trainerT)).status).toBe(200);
  await api('PUT', `/v2/pruefungen/${p.id}/teilnehmer/${lena}/module/${modul}`, { ergebnis: 'bestanden' }, prueferT);
  expect((await api('POST', `/v2/pruefungen/${p.id}/abschluss`, null, prueferT)).status).toBe(200);
  expect(await grad7()).toHaveLength(1);
  expect((await q(`select count(*)::int n from forderungen where status = 'offen' and art = 'graduierungsgebuehr_kyu'`))[0].n).toBe(1);
});

it('6.9: bezahlte Forderungen werden per Gutschrift korrigiert', async () => {
  await aufbau();
  const { p } = await pruefeUndSchliesse('2025-10-01');
  await q(`update forderungen set status = 'bezahlt' where art = 'pruefungsgebuehr_kyu'`);
  const k = await api('POST', `/v2/pruefungen/${p.id}/korrektur`, { grund: 'Irrtum' }, prueferT);
  expect(k.body.forderungen).toEqual({ storniert: 2, erstattet: 1 });
  expect(await q(`select betrag_cent from forderungen where gutschrift_fuer_id is not null`)).toEqual([{ betrag_cent: -500 }]);
});

it('6.10: Filter nach Gradart für Prüfungen, Graduierungen, Fortschritt und Prüferlizenzen', async () => {
  await aufbau();
  await pruefeUndSchliesse('2025-10-01');
  expect((await api('GET', `/v2/personen/${lena}/graduierungen?art=dan`, null, trainerT)).body.graduierungen).toEqual([]);
  expect((await api('GET', `/v2/personen/${lena}/graduierungen?art=kyu`, null, trainerT)).body.graduierungen.length).toBeGreaterThan(0);
  expect((await api('GET', `/v2/personen/${lena}/modulfortschritt?art=dan`, null, trainerT)).body).toEqual({ fortschritt: null });
  expect((await api('GET', `/v2/pruefungen?verein_id=${jc}&art=dan`, null, trainerT)).body.pruefungen).toEqual([]);
  expect((await api('GET', `/v2/pruefungen?verein_id=${jc}&art=kyu`, null, trainerT)).body.pruefungen).toHaveLength(1);
  const prueferPerson = (await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'pruefer1')`))[0].id;
  await q(`update personen set heimatverein_id = heimatverein_id where id = $1`, [prueferPerson]);
  const l = await api('GET', `/v2/personen/${prueferPerson}/lizenzen?gradart=dan`, null, prueferT);
  expect(l.body?.lizenzen ?? []).toEqual([]);
});
