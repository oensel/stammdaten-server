// Lücken aus Epic 6: Kerndaten der Prüflinge, Hinweis bei eigenen Kindern, Dan-Prüfer bis zum eigenen Grad, Personenliste des Bezirks-Dan-Beauftragten
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let djb; let lena; let lenaM; let ordnung; let prueferPerson;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
const api = (method, url, body, token) => t.api(method, url, body, token);
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{graduierungen:lesen,graduierungen:schreiben,lizenzen:lesen,lizenzen:schreiben,mitglieder:verwaltung,mitglieder:lesen}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  djb = await verbandsToken(t, 'admin1', baum.djb);
  ordnung = (await api('POST', '/v2/pruefungsordnungen', { name: 'O', art: 'dan', gueltig_ab: '2025-01-01', grade: [{ ziel_stufe: 2, module: [{ schluessel: 'K', name: 'Kata' }] }, { ziel_stufe: 3, module: [{ schluessel: 'K', name: 'Kata' }] }] }, djb)).body;
  [{ id: lenaM, person_id: lena }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  prueferPerson = (await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'pruefer1')`))[0].id;
  await q(`update personen set email = 'lena@example.org', telefon = '0151 1' where id = $1`, [lena]);
});
afterEach(() => t.schliessen());

it('Prüfer sehen Kerndaten ihrer Prüflinge, nie Kontaktdaten', async () => {
  await q(`insert into lizenzen (lizenzart_id, person_id, gilt_in_verband_id) select id, $1, $2 from lizenzarten where schluessel = 'dan_pruefer'`, [prueferPerson, baum.lv]);
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  const lvT = await verbandsToken(t, 'pruefer1', baum.lv);
  const [{ id: pid }] = await q(`insert into pruefungen (verband_id, art, datum, status, pruefungsordnung_id) values ($1, 'dan', '2026-06-01', 'durchgefuehrt', $2) returning id`, [baum.lv, ordnung.id]);
  const [{ id: tid }] = await q(`insert into pruefung_teilnehmer (pruefung_id, person_id, verein_id, angestrebt_art, angestrebt_stufe) values ($1, $2, $3, 'dan', 2) returning id`, [pid, lena, jc]);
  await q(`insert into pruefung_teilnehmer_module (teilnehmer_id, modul_id) select $1, id from module where pruefungsordnung_id = $2 and ziel_stufe = 2`, [tid, ordnung.id]);
  const r = await api('GET', `/v2/pruefungen/${pid}`, null, lvT);
  expect(r.status).toBe(200);
  expect(r.body.teilnehmer[0].person).toMatchObject({ id: lena, vorname: 'Lena' });
  expect(JSON.stringify(r.body)).not.toContain('lena@example.org');
  expect(JSON.stringify(r.body)).not.toContain('0151');
});

it('Dan-Prüfer nehmen nur bis einschließlich ihres eigenen Dan-Grades ab', async () => {
  await q(`insert into lizenzen (lizenzart_id, person_id, gilt_in_verband_id) select id, $1, $2 from lizenzarten where schluessel = 'dan_pruefer'`, [prueferPerson, baum.lv]);
  const [{ id: pm }] = await q(`select id from mitglieder where person_id = $1 limit 1`, [prueferPerson]).then((r) => (r.length ? r : q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 90, 'P', 'P') returning id`, [jc])));
  await q(`insert into graduierungen (verein_id, mitglied_id, person_id, art, stufe, datum, quelle) select verein_id, id, person_id, 'dan', 2, '2020-01-01', 'import' from mitglieder where id = $1`, [pm]);
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  const lvT = await verbandsToken(t, 'pruefer1', baum.lv);
  const zweite = (await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 91, 'Zweiter', 'Prüfling') returning person_id`, [jc]))[0].person_id;
  const [{ id: pid }] = await q(`insert into pruefungen (verband_id, art, datum, status, pruefungsordnung_id) values ($1, 'dan', '2026-06-01', 'durchgefuehrt', $2) returning id`, [baum.lv, ordnung.id]);
  const modul = async (person, stufe) => {
    const [{ id: tid }] = await q(`insert into pruefung_teilnehmer (pruefung_id, person_id, verein_id, angestrebt_art, angestrebt_stufe) values ($1, $2, $3, 'dan', $4) returning id`, [pid, person, jc, stufe]);
    return (await q(`insert into pruefung_teilnehmer_module (teilnehmer_id, modul_id) select $1, id from module where pruefungsordnung_id = $2 and ziel_stufe = $3 returning modul_id`, [tid, ordnung.id, stufe]))[0].modul_id;
  };
  const m2 = await modul(lena, 2); const m3 = await modul(zweite, 3);
  expect((await api('PUT', `/v2/pruefungen/${pid}/teilnehmer/${lena}/module/${m2}`, { ergebnis: 'bestanden' }, lvT)).status).toBe(200); // bis einschließlich des eigenen Grades
  expect((await api('PUT', `/v2/pruefungen/${pid}/teilnehmer/${zweite}/module/${m3}`, { ergebnis: 'bestanden' }, lvT)).status).toBe(404); // darüber nicht
});

it('Hinweis, wenn der Handelnde auf die angemeldete Person Zugriff hat (eigenes Kind); das Anmelden bleibt möglich', async () => {
  await api('POST', '/v2/pruefungsordnungen', { name: 'K', art: 'kyu', gueltig_ab: '2025-01-01', grade: [{ ziel_stufe: 8, module: [{ schluessel: 'G', name: 'G' }] }] }, djb);
  await q('delete from graduierung_quellen where graduierung_id in (select id from graduierungen where person_id = $1)', [lena]);
  await q('delete from graduierungen where person_id = $1', [lena]);
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, quelle) values ($1,$2,'kyu',9,'2025-01-01','automatisch')`, [jc, lenaM]);
  const trainer = await tok('trainer1', jc);
  const p = (await api('POST', '/v2/pruefungen', { art: 'kyu', verein_id: jc, datum: '2026-06-01', ort: 'Dojo' }, trainer)).body;
  const ohne = await api('POST', `/v2/pruefungen/${p.id}/teilnehmer`, { person_id: lena, verein_id: jc }, trainer);
  expect(ohne.body.hinweis).toBeNull();
  await api('DELETE', `/v2/pruefungen/${p.id}/teilnehmer/${lena}`, null, trainer);
  await q(`insert into personen_zugriffe (person_id, benutzer_id, art, umfang, erteilt_am) select $1, id, 'bevollmaechtigt', 'lesen', now() from benutzer where benutzername = 'trainer1'`, [lena]);
  const mit = await api('POST', `/v2/pruefungen/${p.id}/teilnehmer`, { person_id: lena, verein_id: jc }, trainer);
  expect(mit).toMatchObject({ status: 201, body: { hinweis: 'eigenes_kind' } });
});

it('Der Bezirks-Dan-Beauftragte sieht Kerndaten aktiver Personen ab 1. Kyu im Bezirk, ohne Kontaktdaten', async () => {
  await q('delete from graduierung_quellen where graduierung_id in (select id from graduierungen where person_id = $1)', [lena]);
  await q('delete from graduierungen where person_id = $1', [lena]);
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, quelle) values ($1,$2,'kyu',1,'2025-01-01','import')`, [jc, lenaM]);
  await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, geburtsdatum) values ($1, 95, 'Niedrig', 'Gurt', '2010-01-01')`, [jc]);
  await gibRolle(t.pool, 'trainer1', 'bezirks_dan_beauftragter', baum.bezirk);
  await q(`insert into benutzer_vereine (benutzer_id, verein_id, status) select id, $1, 'freigegeben' from benutzer where benutzername = 'trainer1' on conflict do nothing`, [jc]);
  const bz = await verbandsToken(t, 'trainer1', baum.bezirk);
  const r = await api('GET', `/v2/verbaende/${baum.bezirk}/personen`, null, bz);
  expect(r.status).toBe(200);
  expect(r.body.personen.map((x) => x.vorname)).toEqual(['Lena']);
  expect(JSON.stringify(r.body)).not.toContain('lena@example.org');
  expect(Object.keys(r.body.personen[0]).sort()).toEqual(['geburtsdatum', 'id', 'nachname', 'vorname']);
  expect((await api('GET', `/v2/verbaende/${baum.lv}/personen`, null, bz)).status).toBe(404);
  expect((await api('GET', `/v2/verbaende/${baum.bezirk}/personen`, null, await tok('schueler1'))).status).toBe(404);
});
