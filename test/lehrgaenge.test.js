// Epic 11: Lehrgangstypen, Antrag und Freigabe, Anmeldung mit Warteliste, Änderung, Abschluss mit Nachweis und Lizenz, Pflichtlehrgänge
import { afterEach, beforeEach, expect, it } from 'vitest';
import { freigabeFristen, uebergangErlaubt } from '../src/module/lehrgaenge/dienst.js';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let djb; let trainer; let kreisT; let lena; let typ; let lizenzartC;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
const api = (method, url, body, token) => t.api(method, url, body, token);
const tage = (n) => new Date(Date.now() + n * 86400000).toISOString();
const mitglied = async (vorname, geburtsdatum = '1990-01-01', nr = Math.floor(Math.random() * 1e6)) => (await q(
  'insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, geburtsdatum) values ($1,$2,$3,$4,$5) returning person_id', [jc, nr, vorname, 'Teilnehmer', geburtsdatum]))[0].person_id;
const lehrgangBody = (extra = {}) => ({ lehrgangstyp_id: typ.id, verein_id: jc, titel: 'Trainerkurs', beginn: tage(30), ende: tage(31), ort: 'Halle', leitung: 'Leitung', max_teilnehmer: 2, anmeldeschluss: tage(20), gebuehr_cent: 2000, ...extra });
const freigegeben = async (extra) => {
  const l = (await api('POST', '/v2/lehrgaenge', lehrgangBody({ einreichen: true, ...extra }), trainer)).body;
  await api('POST', `/v2/lehrgaenge/${l.id}/freigabe`, {}, kreisT);
  return l;
};

beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{lehrgaenge:lesen,lehrgaenge:schreiben,forderungen:verein,mitglieder:lesen,graduierungen:lesen,graduierungen:schreiben,lizenzen:lesen,lizenzen:schreiben}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'admin1', 'djb_admin', baum.djb);
  await gibRolle(t.pool, 'pruefer1', 'kreis_dan_vorsitzender', baum.kreis);
  djb = await verbandsToken(t, 'admin1', baum.djb);
  kreisT = await verbandsToken(t, 'pruefer1', baum.kreis);
  trainer = await tok('trainer1', jc);
  lizenzartC = (await q(`select id from lizenzarten where schluessel = 'trainer_c'`))[0].id;
  lena = (await q(`select person_id from mitglieder where vorname = 'Lena'`))[0].person_id;
  typ = (await api('POST', '/v2/lehrgangstypen', {
    schluessel: 'kata_kurs', name: 'Kata-Kurs', mit_erfolgskontrolle: true, lerneinheiten: 8,
    voraussetzungen: [{ art: 'mindestalter', mindestalter_jahre: 16 }], ergebnis: { lizenzart_id: lizenzartC, laufzeit_monate: 36 }, befugnisse: [{ rolle: 'kreis_dan_vorsitzender' }],
  }, djb)).body;
});
afterEach(() => t.schliessen());

it('Typen: Voraussetzungen, Ergebnis und Befugnis; die Lizenzart muss zur Ebene passen; mit Lehrgängen wird nur deaktiviert', async () => {
  expect(typ).toMatchObject({ schluessel: 'kata_kurs', voraussetzungen: [{ art: 'mindestalter', mindestalter_jahre: 16 }], ergebnis: { laufzeit_monate: 36 }, befugnisse: [{ aktion: 'erteilen', rolle: 'kreis_dan_vorsitzender' }] });
  const wk = (await q(`select id from lizenzarten where schluessel = 'wettkampflizenz'`))[0].id;
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  const lvT = await verbandsToken(t, 'pruefer1', baum.lv);
  const falsch = await api('POST', '/v2/lehrgangstypen', { schluessel: 'x_typ', name: 'X', ergebnis: { lizenzart_id: wk }, befugnisse: [{ rolle: 'lv_admin' }] }, lvT);
  expect(falsch).toMatchObject({ status: 422, body: { code: 'aussteller_unzulaessig' } });
  expect((await api('POST', '/v2/lehrgangstypen', { schluessel: 'x_typ', name: 'X' }, kreisT)).status).toBe(404);
  await api('POST', '/v2/lehrgaenge', lehrgangBody(), trainer);
  expect((await api('DELETE', `/v2/lehrgangstypen/${typ.id}`, null, djb)).body).toEqual({ geloescht: false, aktiv: false });
  expect((await q('select aktiv from lehrgangstypen where id = $1', [typ.id]))[0].aktiv).toBe(false);
});

it('ein LV-Typ gilt nicht außerhalb des Teilbaums, ein DJB-Typ überall', async () => {
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  const lvT = await verbandsToken(t, 'pruefer1', baum.lv);
  const lvTyp = (await api('POST', '/v2/lehrgangstypen', { schluessel: 'lv_kurs', name: 'LV-Kurs' }, lvT)).body;
  expect((await api('POST', '/v2/lehrgaenge', lehrgangBody({ lehrgangstyp_id: lvTyp.id }), trainer)).status).toBe(201);
  const fremderKreis = (await q(`insert into verbaende (name, typ, uebergeordnet_id) select 'Fremd', 'landesverband', id from verbaende where typ = 'dachverband' returning id`))[0].id;
  const r = await api('POST', '/v2/lehrgaenge', lehrgangBody({ lehrgangstyp_id: lvTyp.id, verein_id: undefined, verband_id: fremderKreis }), trainer);
  expect(r).toMatchObject({ status: 422, body: { code: 'typ_ausserhalb' } });
  expect((await api('POST', '/v2/lehrgaenge', lehrgangBody({ verein_id: undefined, verband_id: fremderKreis }), trainer)).status).toBe(201);
});

it('die Statusmaschine erlaubt nur die vorgesehenen Übergänge', () => {
  for (const [von, nach] of [['entwurf', 'eingereicht'], ['eingereicht', 'freigegeben'], ['eingereicht', 'abgelehnt'], ['freigegeben', 'veroeffentlicht'], ['veroeffentlicht', 'durchgefuehrt'], ['durchgefuehrt', 'abgeschlossen'], ['veroeffentlicht', 'abgesagt']]) {
    expect(uebergangErlaubt(von, nach), `${von} → ${nach}`).toBe(true);
  }
  for (const [von, nach] of [['entwurf', 'veroeffentlicht'], ['eingereicht', 'veroeffentlicht'], ['abgelehnt', 'freigegeben'], ['abgeschlossen', 'abgesagt'], ['abgesagt', 'eingereicht'], ['veroeffentlicht', 'abgeschlossen']]) {
    expect(uebergangErlaubt(von, nach), `${von} → ${nach}`).toBe(false);
  }
});

it('Antrag und Freigabe: nur die zuständige Stelle; ohne Freigabe nie veröffentlicht; Ablehnung braucht einen Grund', async () => {
  const l = (await api('POST', '/v2/lehrgaenge', lehrgangBody({ einreichen: true }), trainer)).body;
  expect(l).toMatchObject({ status: 'eingereicht', zustaendiger_verband_id: baum.kreis });
  expect((await q(`select art from nachrichten where benutzer_id = (select id from benutzer where benutzername = 'pruefer1')`)).map((x) => x.art)).toContain('lehrgang_eingereicht');
  const fremd = await tok('schueler1', jc);
  expect((await api('GET', `/v2/lehrgaenge/${l.id}`, null, fremd)).status).toBe(404);
  expect((await api('GET', '/v2/lehrgaenge', null, fremd)).body.lehrgaenge).toEqual([]);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/freigabe`, {}, fremd)).status).toBe(404);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/ablehnung`, { grund: ' ' }, kreisT)).status).toBe(400);
  const frei = await api('POST', `/v2/lehrgaenge/${l.id}/freigabe`, { gebuehr_cent: 2500 }, kreisT);
  expect(frei).toMatchObject({ status: 200, body: { status: 'veroeffentlicht', gebuehr_cent: 2500 } });
  expect(frei.body.voraussetzungen_stand.voraussetzungen).toEqual([{ art: 'mindestalter', mindestalter_jahre: 16 }]);
  expect((await api('GET', `/v2/lehrgaenge/${l.id}`, null, fremd)).status).toBe(200);
  expect(await q('select entscheidung, art, gebuehr_alt_cent, gebuehr_neu_cent from lehrgang_freigaben')).toEqual([{ entscheidung: 'freigegeben', art: 'normal', gebuehr_alt_cent: 2000, gebuehr_neu_cent: 2500 }]);
  expect((await q(`select aktion, neu from audit_log where aktion = 'lehrgang_freigegeben'`))).toHaveLength(1);
  const abgelehnt = (await api('POST', '/v2/lehrgaenge', lehrgangBody({ einreichen: true }), trainer)).body;
  expect((await api('POST', `/v2/lehrgaenge/${abgelehnt.id}/ablehnung`, { grund: 'Termin kollidiert' }, kreisT)).body.status).toBe('abgelehnt');
  expect((await api('POST', `/v2/lehrgaenge/${abgelehnt.id}/freigabe`, {}, kreisT)).status).toBe(409);
});

it('Selbstfreigabe ist erlaubt und als solche protokolliert', async () => {
  await gibRolle(t.pool, 'trainer1', 'kreis_dan_vorsitzender', baum.kreis);
  const selbst = await verbandsToken(t, 'trainer1', baum.kreis);
  const l = (await api('POST', '/v2/lehrgaenge', lehrgangBody({ einreichen: true }), selbst)).body;
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/freigabe`, {}, selbst)).status).toBe(200);
  expect((await q('select art from lehrgang_freigaben'))[0].art).toBe('selbst');
  expect(await q(`select 1 from audit_log where aktion = 'lehrgang_selbst_freigegeben'`)).toHaveLength(1);
});

it('Fristjob: Erinnerung nach 7, Ersatzfreigabe der Stelle darüber nach 14 Tagen, beim DJB nur Erinnerung', async () => {
  await gibRolle(t.pool, 'trainer1', 'bezirks_dan_beauftragter', baum.bezirk);
  const bezirkT = await verbandsToken(t, 'trainer1', baum.bezirk);
  const l = (await api('POST', '/v2/lehrgaenge', lehrgangBody({ einreichen: true, verein_id: jc }), await tok('schueler1', jc))).body;
  const ctx = (tageNachher) => ({ benutzer: null, rechte: { super_admin: true, geraet: false }, jetzt: new Date(Date.now() + tageNachher * 86400000) });
  expect(await freigabeFristen(ctx(3), t.pool)).toEqual({ erinnert: 0, eskaliert: 0 });
  expect(await freigabeFristen(ctx(8), t.pool)).toEqual({ erinnert: 1, eskaliert: 0 });
  expect(await freigabeFristen(ctx(8), t.pool)).toEqual({ erinnert: 0, eskaliert: 0 }); // nur einmal
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/freigabe`, {}, bezirkT)).status).toBe(404); // zu früh für die Ersatzfreigabe
  expect(await freigabeFristen(ctx(15), t.pool)).toEqual({ erinnert: 0, eskaliert: 1 });
  await q(`update lehrgaenge set eingereicht_am = now() - interval '15 days' where id = $1`, [l.id]);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/freigabe`, {}, bezirkT)).status).toBe(200);
  expect((await q('select art from lehrgang_freigaben'))[0].art).toBe('ersatz');
  const djbL = (await api('POST', '/v2/lehrgaenge', lehrgangBody({ einreichen: true, verein_id: undefined, verband_id: baum.djb }), trainer)).body;
  expect(djbL.zustaendiger_verband_id).toBe(baum.djb);
  await q(`update lehrgaenge set eingereicht_am = now() - interval '20 days' where id = $1`, [djbL.id]);
  expect(await freigabeFristen(ctx(30), t.pool)).toEqual({ erinnert: 1, eskaliert: 0 });
});

it('Anmeldung: Voraussetzungen, Teilnehmerkreis, höchstens eine je Person, Warteliste und Nachrücken mit Gebühr', async () => {
  const l = await freigegeben();
  const [a, b, c] = [await mitglied('Anna'), await mitglied('Bernd'), await mitglied('Clara')];
  const kind = await mitglied('Kind', '2015-01-01');
  const r1 = await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: a }, trainer);
  expect(r1).toMatchObject({ status: 201, body: { status: 'angemeldet' } });
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: a }, trainer))).toMatchObject({ status: 409, body: { code: 'bereits_angemeldet' } });
  expect(await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: kind }, trainer)).toMatchObject({ status: 422, body: { code: 'voraussetzung_nicht_erfuellt', fehlend: [{ art: 'mindestalter', mindestalter_jahre: 16 }] } });
  await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: b }, trainer);
  const warte = await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: c }, trainer);
  expect(warte.body.status).toBe('warteliste');
  expect((await q(`select count(*)::int n from forderungen where art = 'lehrgangsgebuehr' and status <> 'storniert'`))[0].n).toBe(2); // Warteliste ohne Gebühr
  const ab = await api('DELETE', `/v2/lehrgaenge/${l.id}/anmeldungen/${a}`, null, trainer);
  expect(ab.body).toEqual({ status: 'abgemeldet', kostenfrei: true });
  expect((await q('select status from lehrgang_anmeldungen where person_id = $1', [c]))[0].status).toBe('angemeldet');
  expect(await q(`select betrag_cent, zahler_person_id, status from forderungen where art = 'lehrgangsgebuehr' and status <> 'storniert' order by erstellt_am`)).toHaveLength(2);
  expect((await q(`select status from forderungen f where f.bezug_id = (select id from lehrgang_anmeldungen where person_id = $1)`, [a]))[0].status).toBe('storniert');
  const liste = await api('GET', `/v2/lehrgaenge/${l.id}/anmeldungen`, null, trainer);
  expect(Object.keys(liste.body.anmeldungen[0].person).sort()).toEqual(['geburtsjahr', 'nachname', 'rang', 'vorname']);
  expect((await api('GET', `/v2/lehrgaenge/${l.id}/anmeldungen`, null, await tok('schueler1', jc))).status).toBe(404);
});

it('parallele Anmeldungen überbuchen nie', async () => {
  const l = await freigegeben({ max_teilnehmer: 3 });
  const personen = await Promise.all(Array.from({ length: 8 }, (_, i) => mitglied(`Par${i}`)));
  const r = await Promise.all(personen.map((p) => api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: p }, trainer)));
  expect(r.every((x) => x.status === 201)).toBe(true);
  expect((await q(`select count(*)::int n from lehrgang_anmeldungen where lehrgang_id = $1 and status = 'angemeldet'`, [l.id]))[0].n).toBe(3);
  await Promise.all(personen.slice(0, 3).map((p) => api('DELETE', `/v2/lehrgaenge/${l.id}/anmeldungen/${p}`, null, trainer)));
  expect((await q(`select count(*)::int n from lehrgang_anmeldungen where lehrgang_id = $1 and status = 'angemeldet'`, [l.id]))[0].n).toBe(3);
});

it('Abmeldung nach Anmeldeschluss bleibt kostenpflichtig, bis die Freigabestelle erlässt; nach einer Änderung 14 Tage kostenfrei', async () => {
  const l = await freigegeben();
  const a = await mitglied('Anna');
  await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: a }, trainer);
  await q(`update lehrgaenge set anmeldeschluss = now() - interval '1 day', beginn = now() + interval '5 days', ende = now() + interval '6 days' where id = $1`, [l.id]);
  const ab = await api('DELETE', `/v2/lehrgaenge/${l.id}/anmeldungen/${a}`, null, trainer);
  expect(ab.body).toEqual({ status: 'abgemeldet', kostenfrei: false });
  expect((await q(`select status from forderungen where art = 'lehrgangsgebuehr'`))[0].status).toBe('offen');
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen/${a}/erlass`, { grund: 'Krankheit' }, trainer)).status).toBe(404);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen/${a}/erlass`, { grund: 'Krankheit' }, kreisT)).body).toEqual({ erlassen: 1 });
  expect((await q(`select status from forderungen where art = 'lehrgangsgebuehr'`))[0].status).toBe('storniert');
  // nach einer Änderung kostenfrei
  const b = await mitglied('Bernd');
  await q(`update lehrgaenge set anmeldeschluss = now() + interval '1 day' where id = $1`, [l.id]);
  await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: b }, trainer);
  await api('PATCH', `/v2/lehrgaenge/${l.id}`, { ort: 'Andere Halle' }, trainer);
  await q(`update lehrgaenge set anmeldeschluss = now() - interval '1 day' where id = $1`, [l.id]);
  expect((await api('DELETE', `/v2/lehrgaenge/${l.id}/anmeldungen/${b}`, null, trainer)).body.kostenfrei).toBe(true);
});

it('Änderung nach Freigabe: ohne neue Freigabe, Mail an alle, alt/neu im Audit; die Gebühr ändert nur die Freigabestelle und passt die Forderungen an', async () => {
  const l = await freigegeben();
  const a = await mitglied('Anna');
  await q(`update personen set benutzer_id = (select id from benutzer where benutzername = 'schueler1') where id = $1`, [a]);
  await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: a }, trainer);
  const r = await api('PATCH', `/v2/lehrgaenge/${l.id}`, { titel: 'Trainerkurs II', ort: 'Neue Halle' }, trainer);
  expect(r).toMatchObject({ status: 200, body: { status: 'veroeffentlicht', titel: 'Trainerkurs II' } });
  expect((await q(`select art from nachrichten where art = 'lehrgang_geaendert'`))).toHaveLength(1);
  const audit = (await q(`select alt, neu from audit_log where aktion = 'lehrgang_geaendert'`))[0];
  expect(audit.alt).toMatchObject({ titel: 'Trainerkurs' });
  expect(audit.neu).toMatchObject({ titel: 'Trainerkurs II', ort: 'Neue Halle' });
  expect((await api('PATCH', `/v2/lehrgaenge/${l.id}`, { gebuehr_cent: 100 }, trainer)).status).toBe(404);
  expect((await api('PATCH', `/v2/lehrgaenge/${l.id}`, { gebuehr_cent: 3000 }, kreisT)).status).toBe(200);
  expect(await q(`select betrag_cent, status from forderungen where art = 'lehrgangsgebuehr' order by erstellt_am`)).toEqual([{ betrag_cent: 2000, status: 'storniert' }, { betrag_cent: 3000, status: 'offen' }]);
  // weniger Plätze als Anmeldungen: niemand fliegt raus, nur neue Anmeldungen warten
  await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: await mitglied('Bernd') }, trainer);
  await api('PATCH', `/v2/lehrgaenge/${l.id}`, { max_teilnehmer: 1 }, trainer);
  expect((await q(`select count(*)::int n from lehrgang_anmeldungen where status = 'angemeldet'`))[0].n).toBe(2);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: await mitglied('Carla') }, trainer)).body.status).toBe('warteliste');
});

it('Absage storniert die Forderungen und benachrichtigt; nach dem Beginn nicht mehr', async () => {
  const l = await freigegeben();
  const a = await mitglied('Anna');
  await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: a }, trainer);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/absage`, {}, await tok('schueler1', jc))).status).toBe(404);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/absage`, { grund: 'Hallenschaden' }, trainer)).body.status).toBe('abgesagt');
  expect((await q(`select status from forderungen where art = 'lehrgangsgebuehr'`))[0].status).toBe('storniert');
  expect(await q(`select 1 from audit_log where aktion = 'lehrgang_abgesagt'`)).toHaveLength(1);
  const l2 = await freigegeben();
  await q(`update lehrgaenge set beginn = now() - interval '1 day', ende = now(), anmeldeschluss = null where id = $1`, [l2.id]);
  expect((await api('POST', `/v2/lehrgaenge/${l2.id}/absage`, {}, trainer)).status).toBe(409);
});

it('Organisatoren verwalten Anmeldungen und Anwesenheit, geben aber nicht frei und schließen nicht ab', async () => {
  const l = await freigegeben();
  const orgBenutzer = (await q(`select id from benutzer where benutzername = 'schueler1'`))[0].id;
  const org = await tok('schueler1', jc);
  expect((await api('GET', `/v2/lehrgaenge/${l.id}/anmeldungen`, null, org)).status).toBe(404);
  expect((await api('PUT', `/v2/lehrgaenge/${l.id}/organisatoren/${orgBenutzer}`, null, trainer)).status).toBe(200);
  const a = await mitglied('Anna');
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: a }, org)).status).toBe(201);
  expect((await api('GET', `/v2/lehrgaenge/${l.id}/anmeldungen`, null, org)).status).toBe(200);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/abschluss`, null, org)).status).toBe(404);
  expect((await api('PATCH', `/v2/lehrgaenge/${l.id}`, { gebuehr_cent: 1 }, org)).status).toBe(404);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/benachrichtigung`, { titel: 'Hinweis', text: 'Bitte Gi mitbringen' }, org)).status).toBe(200);
});

it('Abschluss: Anwesenheit und Erfolg festschreiben, signierte Nachweise, Lizenz erteilt bzw. nie verkürzt; Nachweise sind unveränderlich, Widerruf nur mit Grund', async () => {
  const l = await freigegeben({ max_teilnehmer: 5 });
  const [ja, nein, fehlt, schon] = [await mitglied('Ja'), await mitglied('Nein'), await mitglied('Fehlt'), await mitglied('Schon')];
  for (const p of [ja, nein, fehlt, schon]) await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: p }, trainer);
  await q(`insert into lizenzen (lizenzart_id, person_id, gueltig_von, gueltig_bis, ausgestellt_von_verband_id) values ($1, $2, '2026-01-01', '2035-12-31', $3)`, [lizenzartC, schon, baum.djb]);
  await q(`update lehrgaenge set beginn = now() - interval '2 days', ende = now() - interval '1 day', anmeldeschluss = null where id = $1`, [l.id]);
  expect((await api('PUT', `/v2/lehrgaenge/${l.id}/anmeldungen/${ja}/ergebnis`, { anwesend: true, ergebnis: 'erfolgreich' }, trainer)).status).toBe(404); // Erteilen nur mit Befugnis
  expect((await api('PUT', `/v2/lehrgaenge/${l.id}/anmeldungen/${ja}/ergebnis`, { anwesend: true, ergebnis: 'erfolgreich' }, kreisT)).status).toBe(200);
  await api('PUT', `/v2/lehrgaenge/${l.id}/anmeldungen/${nein}/ergebnis`, { anwesend: true, ergebnis: 'nicht_erfolgreich' }, kreisT);
  await api('PUT', `/v2/lehrgaenge/${l.id}/anmeldungen/${schon}/ergebnis`, { anwesend: true, ergebnis: 'erfolgreich' }, kreisT);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/abschluss`, null, trainer)).status).toBe(404); // Lizenz erteilen: nur mit Befugnis
  const ab = await api('POST', `/v2/lehrgaenge/${l.id}/abschluss`, null, kreisT);
  expect(ab.body).toMatchObject({ status: 'abgeschlossen', nachweise: 3 });
  expect(ab.body.lizenzen.map((x) => x.ergebnis).sort()).toEqual(['erteilt', 'unveraendert']); // 2035 wird nicht auf 36 Monate verkürzt
  expect((await q(`select status from lehrgang_anmeldungen where person_id = $1`, [fehlt]))[0].status).toBe('nicht_erschienen');
  expect((await q(`select gueltig_bis::text from lizenzen where person_id = $1 and lizenzart_id = $2`, [schon, lizenzartC]))[0].gueltig_bis).toBe('2035-12-31');
  expect((await q(`select count(*)::int n from lizenzen where person_id = $1 and lizenzart_id = $2`, [ja, lizenzartC]))[0].n).toBe(1);
  expect(await q(`select ergebnis from lehrgang_nachweise where person_id = $1`, [nein])).toEqual([{ ergebnis: 'nicht_erfolgreich' }]);
  expect(await q(`select 1 from audit_log where aktion = 'lehrgang_abgeschlossen'`)).toHaveLength(1);
  const nachweis = (await q('select id, signatur, pruefcode from lehrgang_nachweise where person_id = $1', [ja]))[0];
  expect(nachweis.signatur).toMatch(/^JP1\./);
  await expect(t.pool.query(`update lehrgang_nachweise set titel = 'x' where id = $1`, [nachweis.id])).rejects.toMatchObject({ constraint: 'nachweis_unveraenderlich' });
  await expect(t.pool.query('delete from lehrgang_nachweise where id = $1', [nachweis.id])).rejects.toMatchObject({ constraint: 'nachweis_unveraenderlich' });
  const pruefung = await api('GET', `/v2/lehrgang-nachweise/pruefung/${nachweis.pruefcode}`, null, trainer);
  expect(pruefung.body).toMatchObject({ gueltig: true, titel: 'Trainerkurs', ergebnis: 'erfolgreich', person: { vorname: 'Ja' } });
  expect((await api('POST', `/v2/lehrgang-nachweise/${nachweis.id}/widerruf`, { grund: 'Irrtum' }, trainer)).status).toBe(404);
  expect((await api('POST', `/v2/lehrgang-nachweise/${nachweis.id}/widerruf`, { grund: ' ' }, kreisT)).status).toBe(400);
  expect((await api('POST', `/v2/lehrgang-nachweise/${nachweis.id}/widerruf`, { grund: 'Irrtum' }, kreisT)).status).toBe(200);
  expect((await api('GET', `/v2/lehrgang-nachweise/pruefung/${nachweis.pruefcode}`, null, trainer)).body.gueltig).toBe(false);
  expect(await q(`select 1 from audit_log where aktion = 'nachweis_widerrufen'`)).toHaveLength(1);
  // abrufen: die Person selbst und Berechtigte, sonst 404
  await q(`update personen set benutzer_id = null where benutzer_id = (select id from benutzer where benutzername = 'schueler1')`);
  await q(`update personen set benutzer_id = (select id from benutzer where benutzername = 'schueler1') where id = $1`, [ja]);
  const eigen = await tok('schueler1', jc);
  const eigene = await api('GET', `/v2/lehrgang-nachweise?person_id=${ja}`, null, eigen);
  expect(eigene).toMatchObject({ status: 200 });
  expect(eigene.body.nachweise).toHaveLength(1);
  expect((await api('GET', `/v2/lehrgang-nachweise?person_id=${nein}`, null, eigen)).status).toBe(404);
});

it('Pflichtlehrgang bei der Prüfungsanmeldung: ohne gültigen Nachweis abgewiesen, mit Nachweis erlaubt', async () => {
  await q(`update anwendungen set scopes = scopes || '{mitglieder:lesen}' where schluessel = $1`, [CLIENT]);
  await api('POST', '/v2/lehrgangstypen', { schluessel: 'pflicht_kyu', name: 'Pflicht' }, djb);
  const ordnung = (await api('POST', '/v2/pruefungsordnungen', { name: 'K', art: 'kyu', gueltig_ab: '2025-01-01', grade: [{ ziel_stufe: 8, lehrgaenge: [{ lehrgangstyp: 'pflicht_kyu', hoechstens_monate_alt: 24 }], module: [{ schluessel: 'G', name: 'G' }] }] }, djb)).body;
  expect(ordnung.id).toBeTruthy();
  const pflichtTyp = (await q(`select id from lehrgangstypen where schluessel = 'pflicht_kyu'`))[0].id;
  await q('delete from graduierung_quellen where graduierung_id in (select id from graduierungen where person_id = $1)', [lena]);
  await q('delete from graduierungen where person_id = $1', [lena]);
  const lenaM = (await q('select id from mitglieder where person_id = $1', [lena]))[0].id;
  await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, quelle) values ($1,$2,'kyu',9,'2025-01-01','automatisch')`, [jc, lenaM]);
  const p = (await api('POST', '/v2/pruefungen', { art: 'kyu', verein_id: jc, datum: '2026-06-01', ort: 'Dojo' }, trainer)).body;
  const ohne = await api('POST', `/v2/pruefungen/${p.id}/teilnehmer`, { person_id: lena, verein_id: jc }, trainer);
  expect(ohne).toMatchObject({ status: 422, body: { code: 'pflichtlehrgang_fehlt', fehlend: ['pflicht_kyu'] } });
  const l = await freigegeben({ lehrgangstyp_id: pflichtTyp, gebuehr_cent: 0 });
  await api('POST', `/v2/lehrgaenge/${l.id}/anmeldungen`, { person_id: lena }, trainer);
  await q(`update lehrgaenge set beginn = now() - interval '2 days', ende = now() - interval '1 day', anmeldeschluss = null where id = $1`, [l.id]);
  await api('PUT', `/v2/lehrgaenge/${l.id}/anmeldungen/${lena}/ergebnis`, { anwesend: true }, trainer);
  expect((await api('POST', `/v2/lehrgaenge/${l.id}/abschluss`, null, kreisT)).body.nachweise).toBe(1);
  expect((await api('POST', `/v2/pruefungen/${p.id}/teilnehmer`, { person_id: lena, verein_id: jc }, trainer)).status).toBe(201);
});
