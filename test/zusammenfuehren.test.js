// Story 3.11 (FR-11, E37, E79, E100): Dubletten zusammenführen (Kern: ältere Person führt, ohne Konten-Zusammenführung und Meldeweg)
import { afterEach, beforeEach, expect, it } from 'vitest';
import { gibRolle, verbandsbaum, verbandsToken, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let v2; let lv; let admin; let id; let lena; let lenaP; let dub; let dubM;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n) => (await t.login(n)).body.access_token;
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{mitglieder:verwaltung,mitglieder:schreiben}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  v2 = await neuerVerein(t.pool, baum.kreis);
  id = Object.fromEntries((await q('select benutzername, id from benutzer')).map((x) => [x.benutzername, x.id]));
  await gibRolle(t.pool, 'trainer1', 'landesvertreter', baum.lv);
  lv = await verbandsToken(t, 'trainer1', baum.lv);
  admin = await tok('admin1');
  [{ id: lena, person_id: lenaP }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  await q(`update personen set geburtsdatum = '2012-03-04', benutzer_id = null, erstellt_am = '2020-01-01' where id = $1`, [lenaP]);
  [{ id: dubM, person_id: dub }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Lena', 'Schmid') returning id, person_id`, [v2]);
  await q(`update personen set geburtsdatum = '2012-03-04', erstellt_am = '2021-01-01' where id = $1`, [dub]);
});
afterEach(() => t.schliessen());

const ruf = async (method, url, payload, token = lv) => {
  const r = await t.app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
  return { status: r.statusCode, body: r.json() };
};
const vorschau = (ids = [dub, lenaP], token) => ruf('POST', '/v2/personen/zusammenfuehrung/vorschau', { person_ids: ids }, token);
const fuehre = (extra = {}, ids = [dub, lenaP], token) => ruf('POST', '/v2/personen/zusammenfuehrung', { person_ids: ids, grund: 'Dublette', ...extra }, token);
const person = async (p) => (await q('select * from personen where id = $1', [p]))[0];

it('Vorschau zeigt Konflikte mit Standardregel, ändert nichts und nennt nie Kontaktdaten', async () => {
  await q(`update personen set email = 'geheim@example.org' where id = $1`, [dub]);
  const r = await vorschau();
  expect(r.status).toBe(200);
  expect(r.body.fuehrend.id).toBe(lenaP); // die ältere führt, auch bei umgekehrter Reihenfolge
  expect((await vorschau([lenaP, dub])).body.fuehrend.id).toBe(lenaP);
  expect(r.body.dublette).toMatchObject({ id: dub, hat_konto: false, mitgliedschaften: [{ verein_id: v2, status: 'aktiv' }] });
  expect(r.body.konflikte).toEqual([{ art: 'stammdaten', feld: 'nachname', fuehrend: 'Schmidt', dublette: 'Schmid', standard: 'fuehrend' }]);
  expect(r.body.blockiert).toEqual([]);
  expect(JSON.stringify(r.body)).not.toContain('example.org');
  expect((await person(dub)).zusammengefuehrt_in).toBeNull();
});

it('Vollzug: Mitgliedschaften, Zugriffe und Dokumente wandern, die Dublette verweist, Audit und Hinweis an die Vereine', async () => {
  await q(`update personen set strasse = null where id = $1`, [lenaP]);
  await q(`update personen set strasse = 'Weg 2' where id = $1`, [dub]);
  await q(`insert into personen_zugriffe (person_id, benutzer_id, art, umfang, erteilt_am) values ($1,$3,'bevollmaechtigt','lesen',now()), ($2,$3,'bevollmaechtigt','lesen',now()), ($1,$4,'bevollmaechtigt','lesen',now())`,
    [dub, lenaP, id.pruefer1, id.admin1]);
  await q(`insert into dokumente (person_id, verein_id, art, dateiname, mime_typ, groesse, inhalt) values ($1,$3,'passfoto','a.png','image/png',1,'\\x00'), ($2,$4,'passfoto','b.png','image/png',1,'\\x00'), ($1,$3,'scan','s.pdf','application/pdf',1,'\\x00')`,
    [dub, lenaP, v2, jc]);
  const { body: vor } = await vorschau();
  expect(vor.konflikte.map((k) => k.art)).toEqual(['stammdaten', 'passfoto']);
  const r = await fuehre({ entscheidungen: { stammdaten: { nachname: 'dublette' } } });
  expect(r).toMatchObject({ status: 200, body: { fuehrende_person_id: lenaP, dublette_id: dub, mitgliedschaften: 1, zugriffe: 1 } });
  const f = await person(lenaP); const d = await person(dub);
  expect(f).toMatchObject({ nachname: 'Schmid', strasse: 'Weg 2', heimatverein_id: jc }); // Entscheidung, leeres Feld gefüllt, aktiver Heimatverein bleibt
  expect(d).toMatchObject({ zusammengefuehrt_in: lenaP, heimatverein_id: null });
  expect(await q('select verein_id from mitglieder where person_id = $1 order by verein_id', [lenaP])).toHaveLength(2);
  expect(await q('select 1 from mitglieder where person_id = $1', [dub])).toEqual([]);
  expect((await q('select person_id from mitglieder where id = $1', [dubM]))[0].person_id).toBe(lenaP);
  // Zugriffe: pruefer1 doppelt (der der Dublette endet), admin1 wandert
  const aktiv = (await q('select benutzer_id from personen_zugriffe where person_id = $1 and widerrufen_am is null', [lenaP])).map((x) => x.benutzer_id);
  expect(aktiv.filter((b) => b === id.pruefer1)).toHaveLength(1);
  expect(aktiv).toContain(id.admin1);
  expect(await q('select 1 from personen_zugriffe where person_id = $1 and widerrufen_am is null', [dub])).toEqual([]);
  // Passfoto: der Standard behält das der führenden Person; das der Dublette ist gelöscht, der Scan wandert
  expect((await q(`select dateiname from dokumente where person_id = $1 and geloescht_am is null order by dateiname`, [lenaP])).map((x) => x.dateiname)).toEqual(['b.png', 's.pdf']);
  expect(await q('select 1 from dokumente where person_id = $1', [lenaP])).toHaveLength(3); // nichts geht verloren: das Passfoto der Dublette liegt gelöscht bei der führenden Person
  const a = await q(`select benutzer_id, objekt_id, grund, neu from protokoll where aktion = 'person_zusammengefuehrt'`);
  expect(a).toHaveLength(1);
  expect(a[0]).toMatchObject({ benutzer_id: id.trainer1, objekt_id: dub, grund: 'Dublette' });
  expect((await q(`select benutzer_id from nachrichten where art = 'person_zusammengefuehrt'`)).map((x) => x.benutzer_id)).toContain(id.admin1);
  // Verweis für den Abgleich, lesbar für den, der die führende Person lesen darf
  expect((await ruf('GET', `/v2/personen/${dub}`, null, admin)).body).toEqual({ id: dub, zusammengefuehrt_in: lenaP });
  expect((await ruf('GET', `/v2/personen/${dub}`, null, await tok('pruefer1'))).body).toEqual({ id: dub, zusammengefuehrt_in: lenaP }); // pruefer1 hat Zugriff auf die führende Person
  expect((await vorschau()).body.code).toBe('schon_zusammengefuehrt');
});

it('Heimatverein: ohne aktive Mitgliedschaft der führenden Person übernimmt der anlegende Verein, der LV kann abweichen', async () => {
  await q(`update mitglieder set status = 'ausgetreten' where id = $1`, [lena]);
  const { body: vor } = await vorschau();
  expect(vor.konflikte).toContainEqual({ art: 'heimatverein', fuehrend: jc, dublette: v2, standard: 'dublette' });
  expect((await fuehre({ entscheidungen: { stammdaten: { nachname: 'fuehrend' } } })).status).toBe(200);
  expect((await person(lenaP)).heimatverein_id).toBe(v2);
  expect((await q('select status from mitglieder where id = $1', [lena]))[0].status).toBe('ausgetreten'); // nichts verloren
});

it('der LV weicht beim Heimatverein ab', async () => {
  await q(`update mitglieder set status = 'ausgetreten' where id = $1`, [lena]);
  expect((await fuehre({ entscheidungen: { heimatverein: 'fuehrend' } })).status).toBe(200);
  expect((await person(lenaP)).heimatverein_id).toBe(jc);
});

it('Das Konto der Dublette wandert zur führenden Person; zwei verschiedene Konten werden abgewiesen', async () => {
  await q('update personen set benutzer_id = $2 where id = $1', [dub, id.pruefer1]);
  await q('update personen set benutzer_id = $2 where id = $1', [lenaP, id.schueler1]);
  expect(((await vorschau()).body.blockiert)[0].code).toBe('konto_konflikt');
  const abgewiesen = await fuehre();
  expect(abgewiesen).toMatchObject({ status: 409, body: { code: 'konto_konflikt' } });
  expect((await person(dub)).zusammengefuehrt_in).toBeNull(); // nichts geändert
  await q('update personen set benutzer_id = null where id = $1', [lenaP]);
  expect((await fuehre()).status).toBe(200);
  expect(await person(lenaP)).toMatchObject({ benutzer_id: id.pruefer1 });
  expect((await person(dub)).benutzer_id).toBeNull();
});

it('Abweisungen: offener Vereinswechsel, Doppelmitgliedschaft, fremder Landesverband, ohne Recht, unbekannte Entscheidung', async () => {
  // offener Vereinswechsel
  await q(`update anwendungen set scopes = scopes || '{mitglieder:schreiben}' where schluessel = $1`, [CLIENT]);
  await q(`insert into vereinswechsel (person_id, von_verein_id, von_mitgliedschaft, nach_verein_id, art, wirksam_ab, gesendet_von, gesendet_im_kontext, erstellt_am)
    values ($1,$2,$3,$4,'vereinswechsel','2031-01-01',$5,'abgebender_verein',now())`, [dub, v2, dubM, jc, id.admin1]);
  expect(await fuehre()).toMatchObject({ status: 409, body: { code: 'vereinswechsel_offen' } });
  await q(`update vereinswechsel set status = 'abgelehnt'`);
  // beide im selben Verein
  await q(`insert into mitglieder (person_id, verein_id, mitgliedsnr, vorname, nachname) values ($1,$2,9,'x','x')`, [dub, jc]);
  expect(await fuehre()).toMatchObject({ status: 422, body: { code: 'doppelte_mitgliedschaft' } });
  expect((await vorschau()).body.blockiert[0].vereine).toEqual([jc]);
  await q('delete from mitglieder where person_id = $1 and verein_id = $2', [dub, jc]);
  // unbekannte Entscheidung und fehlender Grund
  expect((await fuehre({ entscheidungen: { passfoto: 'dublette' } })).body.code).toBe('entscheidung_unbekannt');
  expect((await ruf('POST', '/v2/personen/zusammenfuehrung', { person_ids: [dub, lenaP] })).status).toBe(400);
  expect((await vorschau([dub, dub])).status).toBe(400);
  // fremder Landesverband: die Dublette gehört zu einem anderen Landesverband
  const fremd = await verbandsbaum(t.pool);
  const [{ person_id: fernP }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1,1,'Lena','Fern') returning person_id`, [fremd.verein]);
  expect(await fuehre({}, [fernP, lenaP])).toMatchObject({ status: 422, body: { code: 'fremder_landesverband' } });
  // ohne Recht: Verein, Trainer im Verein, Landesvertreter eines Fremden
  expect((await fuehre({}, [dub, lenaP], admin)).status).toBe(404);
  expect((await fuehre({}, [dub, lenaP], await tok('trainer1'))).status).toBe(404);
  await gibRolle(t.pool, 'pruefer1', 'landesvertreter', fremd.lv);
  expect((await fuehre({}, [dub, lenaP], await verbandsToken(t, 'pruefer1', fremd.lv))).status).toBe(404);
  expect((await person(dub)).zusammengefuehrt_in).toBeNull();
});

it('erledigt die Aufgabe „Person zusammenführen“ und schreibt Verweisketten auf das Endziel um', async () => {
  await q(`insert into aufgaben (art, verband_id, person_id, erstellt_am) values ('person_zusammenfuehren', $1, $2, now())`, [baum.lv, dub]);
  const v3 = await neuerVerein(t.pool, baum.kreis);
  const [{ person_id: aelter }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1,1,'Lena','Schmidt') returning person_id`, [v3]);
  await q(`update personen set geburtsdatum = '2012-03-04', erstellt_am = '2010-01-01' where id = $1`, [aelter]);
  expect((await fuehre()).status).toBe(200);
  expect((await q('select status, erledigt_von from aufgaben'))[0]).toMatchObject({ status: 'erledigt', erledigt_von: id.trainer1 });
  // Lena (jetzt führend mit zwei Mitgliedschaften) geht in die noch ältere Person; die Verweise zeigen aufs Endziel
  expect((await fuehre({}, [lenaP, aelter])).status).toBe(200);
  expect((await person(dub)).zusammengefuehrt_in).toBe(aelter);
  expect((await person(lenaP)).zusammengefuehrt_in).toBe(aelter);
  expect(await q('select 1 from mitglieder where person_id = $1', [aelter])).toHaveLength(3);
});
