// Super-Admin-Konsole (/v2/admin): 404 für andere, Rechte mit Audit, Super-Admins, Plattformabrechnung, Stammdaten, Ansicht als Benutzer
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { neueApp } from './helper.js';

let t; let sa; let jc; let schueler; let trainer; let admin1; let eltern;
const q = (sql, p) => t.pool.query(sql, p).then((r) => r.rows);
const A = (m, u, b, tok = sa) => t.api(m, `/v2/admin${u}`, b, tok);
const id = async (name) => (await q('select id from benutzer where benutzername = $1', [name]))[0].id;

beforeAll(async () => {
  t = await neueApp();
  await q(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  sa = (await t.login('eltern1')).body.access_token;
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  [schueler, trainer, admin1, eltern] = await Promise.all(['schueler1', 'trainer1', 'admin1', 'eltern1'].map(id));
});
afterAll(() => t.schliessen());

describe('Zugriff', () => {
  it('Anmeldung an der Konsole nur für Super-Admins, keine Registrierung darüber', async () => {
    const code = (tok) => t.api('POST', '/v2/anmeldung/code', { client: 'stammdaten-konsole', redirect_uri: 'http://localhost:4000/admin', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' }, tok);
    const normal = await code((await t.login('admin1', { client_typ: 'web' })).body.access_token);
    expect(normal.status).toBe(403);
    expect(normal.body.code).toBe('nur_super_admin');
    expect((await code((await t.login('eltern1', { client_typ: 'web' })).body.access_token)).status).toBe(201);
    expect((await t.api('POST', '/v2/registrierung/start', { anwendung: 'stammdaten-konsole', benutzername: 'neu@example.org', passwort: 'Ein-langes-Passwort-1' })).status).toBe(404);
  });


  it('Nicht-Super-Admins bekommen überall 404, Unangemeldete 401', async () => {
    const tok = (await t.login('admin1')).body.access_token;
    for (const [m, u] of [['GET', '/uebersicht'], ['GET', '/vereine'], ['GET', '/benutzer'], ['GET', '/rechte-katalog'], ['GET', '/super-admins'], ['GET', '/stammdaten/tabellen'], ['GET', '/audit'], ['GET', '/abrechnung/vorschau?monat=2026-12'], ['GET', '/preise'], ['GET', '/system-status']]) {
      expect((await A(m, u, undefined, tok)).status, `${m} ${u}`).toBe(404);
    }
    expect((await A('POST', '/ansicht-als', { benutzer_id: schueler, anwendung: 'hajime-pro', grund: 'x' }, tok)).status).toBe(404);
    expect((await A('GET', '/uebersicht', undefined, null)).status).toBe(401);
  });

  it('Übersicht, Vereine und Benutzer', async () => {
    const u = await A('GET', '/uebersicht');
    expect(u.status).toBe(200);
    expect(u.body.vereine).toBeGreaterThan(0);
    expect(u.body.offeneForderungen).toMatchObject({ anzahl: expect.any(Number), summe_cent: expect.any(Number) });
    expect(u.body.anwendungen.map((a) => a.schluessel)).toContain('hajime-pro');
    expect(u.body.aufgaben).toMatchObject({ abgleich_fehler_24h: null });
    const v = await A('GET', '/vereine?suche=JC');
    expect(v.body.eintraege.find((e) => e.id === jc)).toMatchObject({ name: 'JC Demo', admins: expect.any(Number), anwendungen: expect.any(Array) });
    const b = await A('GET', `/benutzer/${trainer}`);
    expect(b.body).toMatchObject({ id: trainer, super_admin: false });
    expect(b.body.kontexte.find((k) => k.id === jc)).toMatchObject({ art: 'verein', rolle: 'mitglied', rechte: ['trainer'] });
  });
});

describe('Rechte', () => {
  it('Katalog, Vergabe und Entzug brauchen einen Grund und stehen im Audit', async () => {
    const k = await A('GET', '/rechte-katalog');
    expect(k.body.eintraege.map((e) => e.schluessel)).toContain('kassierer');
    const ziel = { kontext: { art: 'verein', id: jc } };
    expect((await A('PUT', `/benutzer/${schueler}/rechte/kassierer`, ziel)).status).toBe(400);
    const r = await A('PUT', `/benutzer/${schueler}/rechte/kassierer`, { ...ziel, grund: 'Kassenführung übernommen' });
    expect(r.status).toBe(200);
    expect(r.body.kontexte.find((x) => x.id === jc).rechte).toContain('kassierer');
    expect((await A('PUT', `/benutzer/${schueler}/rechte/gibtsnicht`, { ...ziel, grund: 'x' })).status).toBe(404);
    const e = await A('DELETE', `/benutzer/${schueler}/rechte/kassierer`, { ...ziel, grund: 'Amt beendet' });
    expect(e.status).toBe(200);
    expect(e.body.kontexte.find((x) => x.id === jc).rechte).not.toContain('kassierer');
    const a = await q(`select aktion, grund, akteur from protokoll where objekt_id = $1 and aktion in ('recht_vergeben', 'recht_entzogen') order by id`, [schueler]);
    expect(a).toEqual([{ aktion: 'recht_vergeben', grund: 'Kassenführung übernommen', akteur: eltern }, { aktion: 'recht_entzogen', grund: 'Amt beendet', akteur: eltern }]);
    const log = await A('GET', '/audit?aktion=recht_vergeben');
    expect(log.body.eintraege[0]).toMatchObject({ aktion: 'recht_vergeben', grund: 'Kassenführung übernommen' });
  });

  it('Verbandsrolle im Verbandskontext', async () => {
    const [{ id: lv }] = await q(`select id from verbaende where typ = 'landesverband' limit 1`);
    if (!lv) return;
    const ziel = { kontext: { art: 'verband', id: lv } };
    expect((await A('PUT', `/benutzer/${trainer}/rechte/lv_admin`, { ...ziel, grund: 'Wahl' })).status).toBe(200);
    expect((await A('GET', `/benutzer/${trainer}`)).body.kontexte.find((k) => k.art === 'verband')).toMatchObject({ id: lv, rolle: 'lv_admin' });
    expect((await A('DELETE', `/benutzer/${trainer}/rechte/lv_admin`, { ...ziel, grund: 'Amtszeit zu Ende' })).status).toBe(200);
  });
});

describe('Super-Admins', () => {
  it('ernennen, entziehen; der letzte bleibt', async () => {
    expect((await A('GET', '/super-admins')).body.eintraege.map((e) => e.benutzer_id)).toEqual([eltern]);
    expect((await A('DELETE', `/super-admins/${eltern}`, { grund: 'Test' })).status).toBe(409);
    expect((await A('POST', '/super-admins', { benutzer_id: trainer })).status).toBe(400);
    expect((await A('POST', '/super-admins', { benutzer_id: trainer, grund: 'Vertretung' })).status).toBe(201);
    expect((await A('POST', '/super-admins', { benutzer_id: trainer, grund: 'Vertretung' })).status).toBe(409);
    expect((await A('GET', '/super-admins')).body.gesamt).toBe(2);
    const selbst = await A('DELETE', `/super-admins/${eltern}`, { grund: 'Rückzug' }); // auch wenn ein weiterer existiert: nie sich selbst
    expect([selbst.status, selbst.body.code]).toEqual([409, 'selbst_entziehen']);
    const tt = (await t.login('trainer1')).body.access_token;
    expect((await A('DELETE', `/super-admins/${eltern}`, { grund: 'Rückzug' }, tt)).status).toBe(200);
    expect((await A('GET', '/uebersicht')).status).toBe(404);
    expect((await A('DELETE', `/super-admins/${trainer}`, { grund: 'Test' }, tt)).status).toBe(409);
    expect((await A('POST', '/super-admins', { benutzer_id: eltern, grund: 'Zurück' }, tt)).status).toBe(201);
    sa = (await t.login('eltern1')).body.access_token;
    expect((await A('DELETE', `/super-admins/${trainer}`, { grund: 'Vertretung vorbei' })).status).toBe(200);
    expect((await q(`select aktion from protokoll where aktion like 'super_admin_%' order by id`)).map((r) => r.aktion)).toEqual(['super_admin_ernannt', 'super_admin_entzogen', 'super_admin_ernannt', 'super_admin_entzogen']);
  });

  it('verlangt den zweiten Faktor in der Sitzung, wenn das Konto ihn eingerichtet hat', async () => {
    const u = await neueApp();
    try {
      await u.pool.query(`update benutzer set ist_super_admin = true, totp_aktiv_am = now() where benutzername = 'eltern1'`);
      const tok = (await u.login('eltern1')).body.access_token; // Anmeldung ohne zweiten Faktor (nicht Pflicht)
      const ziel = (await u.pool.query(`select id from benutzer where benutzername = 'trainer1'`)).rows[0].id;
      const r = await u.api('POST', '/v2/admin/super-admins', { benutzer_id: ziel, grund: 'x' }, tok);
      expect(r).toMatchObject({ status: 403, body: { code: 'zweiter_faktor_noetig' } });
      await u.pool.query(`update erneuerungs_tokens set mfa = true`);
      expect((await u.api('POST', '/v2/admin/super-admins', { benutzer_id: ziel, grund: 'x' }, tok)).status).toBe(201);
    } finally { await u.schliessen(); }
  });
});

describe('Abrechnung', () => {
  it('Vorschau 5 € je Anwendung; der Lauf ist idempotent und erzeugt Forderungen über finanzen', async () => {
    for (const a of ['dojo-master-pro', 'kyu-manager-pro']) expect((await A('PUT', '/preise', { anwendung: a, preis_cent: 500, gueltig_ab: '2026-01-01', grund: 'Startpreis' })).status).toBe(200);
    for (const a of ['dojo-master-pro', 'kyu-manager-pro']) expect((await A('PUT', `/vereine/${jc}/anwendungen/${a}`)).status).toBe(200);
    expect((await A('GET', `/vereine/${jc}`)).body.anwendungen.sort()).toEqual(['dojo-master-pro', 'kyu-manager-pro']);
    const v = await A('GET', '/abrechnung/vorschau?monat=2026-12');
    expect(v.status).toBe(200);
    expect(v.body.eintraege.find((e) => e.verein_id === jc)).toMatchObject({ name: 'JC Demo', summe_cent: 1000, positionen: [{ anwendung: 'dojo-master-pro', betrag_cent: 500 }, { anwendung: 'kyu-manager-pro', betrag_cent: 500 }] });
    // Turniere & Events (fuer_alle) kostet je Turnier: auch registriert keine Monatsposition, kein Monatspreis setzbar
    expect((await A('PUT', `/vereine/${jc}/anwendungen/hajime-pro`)).status).toBe(200);
    expect((await A('GET', '/abrechnung/vorschau?monat=2026-12')).body.eintraege.find((e) => e.verein_id === jc).summe_cent).toBe(1000);
    expect((await A('DELETE', `/vereine/${jc}/anwendungen/hajime-pro`)).status).toBe(200);
    expect((await A('GET', '/abrechnung/vorschau?monat=2026-13')).status).toBe(400);
    expect((await A('POST', '/abrechnung/lauf', { monat: '2026-12' })).status).toBe(400);
    const l1 = await A('POST', '/abrechnung/lauf', { monat: '2026-12', grund: 'Dezember' });
    expect(l1.body).toMatchObject({ erzeugt: 2, summe_cent: 1000 });
    const l2 = await A('POST', '/abrechnung/lauf', { monat: '2026-12', grund: 'Dezember nochmal' });
    expect(l2.body).toMatchObject({ erzeugt: 0, vorhanden: 2 });
    expect(await q(`select betrag_cent, zahler_verein_id, status from forderungen where art = 'plattformnutzung'`)).toEqual([{ betrag_cent: 500, zahler_verein_id: jc, status: 'offen' }, { betrag_cent: 500, zahler_verein_id: jc, status: 'offen' }]);
    expect((await A('POST', '/abrechnung/lauf', { monat: '2027-01', grund: 'Januar' })).body.erzeugt).toBe(2);
    expect((await A('DELETE', `/vereine/${jc}/anwendungen/kyu-manager-pro`)).body).toMatchObject({ registriert: false });
    expect((await A('GET', '/abrechnung/vorschau?monat=2027-02')).body.eintraege.find((e) => e.verein_id === jc).summe_cent).toBe(500);
    expect((await A('GET', '/uebersicht')).body.offeneForderungen).toMatchObject({ anzahl: 4, summe_cent: 2000 });
  });
});

describe('Stammdaten', () => {
  it('Arten, Lesen, Ändern mit If-Match (412), Historie', async () => {
    const tab = await A('GET', '/stammdaten/tabellen');
    expect(tab.body.eintraege.map((e) => e.art)).toEqual(expect.arrayContaining(['personen', 'vereine', 'verbaende', 'gruppen', 'graduierungen', 'lizenzen']));
    expect(tab.body.eintraege.find((e) => e.art === 'vereine').felder).toContainEqual({ name: 'name', typ: 'text', pflicht: true, nur_lesen: false });
    const liste = await A('GET', '/stammdaten/vereine?suche=JC');
    expect(liste.body.gesamt).toBeGreaterThan(0);
    const o = await A('GET', `/stammdaten/vereine/${jc}`);
    expect(o.status).toBe(200);
    expect(o.headers.etag).toBe(`"${o.body.aenderungs_nr}"`);
    const patch = (nr, body) => t.app.inject({ method: 'PATCH', url: `/v2/admin/stammdaten/vereine/${jc}`, payload: body, headers: { authorization: `Bearer ${sa}`, ...(nr ? { 'if-match': nr } : {}) } }).then((r) => ({ status: r.statusCode, body: JSON.parse(r.body) }));
    expect((await patch(null, { felder: { ort: 'Köln' }, grund: 'Umzug' })).status).toBe(428);
    expect((await patch(`"${Number(o.body.aenderungs_nr) + 99}"`, { felder: { ort: 'Köln' }, grund: 'Umzug' })).status).toBe(412);
    expect((await patch(`"${o.body.aenderungs_nr}"`, { felder: { aenderungs_nr: '1' }, grund: 'x' })).status).toBe(400);
    expect((await patch(`"${o.body.aenderungs_nr}"`, { felder: { ort: 'Köln' } })).status).toBe(400);
    const ok = await patch(`"${o.body.aenderungs_nr}"`, { felder: { ort: 'Köln' }, grund: 'Umzug' });
    expect(ok.status).toBe(200);
    expect(ok.body.ort).toBe('Köln');
    const h = await A('GET', `/stammdaten/vereine/${jc}/historie`);
    // ein Eintrag je Änderung: der des Fachmoduls, mit dem Grund aus stammdaten_geaendert (kein Audit-Eintrag geht verloren, siehe protokoll)
    const umzug = h.body.eintraege.filter((e) => e.grund === 'Umzug');
    expect(umzug).toHaveLength(1);
    expect(umzug[0]).toMatchObject({ akteur: 'Monika Schmidt', grund: 'Umzug' });
    expect(umzug[0].alt).toBeTruthy();
    expect((await q(`select aktion from protokoll where objekt_id = $1 and zeitpunkt = (select zeitpunkt from protokoll where objekt_id = $1 and aktion = 'stammdaten_geaendert' order by id desc limit 1)`, [jc])).length).toBeGreaterThanOrEqual(2);
  });

  it('Person, Gruppe, Graduierung und Lizenz laufen über die Fachmodule', async () => {
    const p = (await A('GET', '/stammdaten/personen?suche=Lena')).body.eintraege[0];
    const r = await t.app.inject({ method: 'PATCH', url: `/v2/admin/stammdaten/personen/${p.id}`, payload: { felder: { telefon: '0221 123' }, grund: 'Korrektur' }, headers: { authorization: `Bearer ${sa}`, 'if-match': `"${p.aenderungs_nr}"` } });
    expect(r.statusCode).toBe(200);
    expect(JSON.parse(r.body).telefon).toBe('0221 123');
    for (const art of ['gruppen', 'graduierungen', 'lizenzen', 'verbaende']) expect((await A('GET', `/stammdaten/${art}`)).status, art).toBe(200);
    // Graduierungen und Lizenzen nennen das Mitglied beim Namen
    const [m] = await q(`select id from mitglieder where vorname = 'Lena'`);
    await q(`insert into graduierungen (verein_id, mitglied_id, art, stufe, datum) values ($1,$2,'kyu',6,'2024-05-01')`, [jc, m.id]);
    expect((await A('GET', '/stammdaten/graduierungen')).body.eintraege.some((e) => e.mitglied?.startsWith('Lena'))).toBe(true);
    // Filter nach Verein: nur Mitglieder des gewählten Vereins
    expect((await A('GET', `/stammdaten/graduierungen?verein_id=${jc}`)).body.eintraege.some((e) => e.mitglied?.startsWith('Lena'))).toBe(true);
    const [anderer] = await q(`select id from vereine where id <> $1 and not exists (select 1 from mitglieder where verein_id = vereine.id) limit 1`, [jc]);
    if (anderer) for (const art of ['graduierungen', 'lizenzen']) expect((await A('GET', `/stammdaten/${art}?verein_id=${anderer.id}`)).body.gesamt, art).toBe(0);
    expect((await A('GET', '/stammdaten/lizenzen?verein_id=kein-uuid')).status).toBe(400);
    for (const art of ['graduierungen', 'lizenzen']) {
      for (const e of (await A('GET', `/stammdaten/${art}`)).body.eintraege) {
        const [n] = await q('select vorname, nachname from personen where id = $1', [e.person_id]);
        expect(e.mitglied, art).toBe(`${n.vorname} ${n.nachname}`);
      }
    }
    expect((await A('GET', '/stammdaten/unbekannt')).status).toBe(404);
  });

  it('Graduierungen und Lizenzen sind schreibgeschützt (Quelle: DokuMe)', async () => {
    const tab = (await A('GET', '/stammdaten/tabellen')).body.eintraege;
    for (const art of ['graduierungen', 'lizenzen']) {
      const e = tab.find((x) => x.art === art);
      expect(e.schreibgeschuetzt).toBe(true);
      expect(e.hinweis).toMatch(/DokuMe/);
      expect(e.felder.every((f) => f.nur_lesen)).toBe(true);
      const eintrag = (await A('GET', `/stammdaten/${art}`)).body.eintraege[0];
      if (!eintrag) continue;
      const r = await t.app.inject({ method: 'PATCH', url: `/v2/admin/stammdaten/${art}/${eintrag.id}`, payload: { felder: { ort: 'X', nummer: 'X' }, grund: 'Test' }, headers: { authorization: `Bearer ${sa}`, 'if-match': `"${eintrag.aenderungs_nr}"` } });
      expect(r.statusCode).toBe(409);
      expect(JSON.parse(r.body).code ?? JSON.parse(r.body).type).toMatch(/quelle_dokume/);
    }
  });
});

describe('Ansicht als Benutzer', () => {
  it('kurzlebiges Token mit act-Claim, nur für Nicht-Super-Admins, mit Audit der Handlungen', async () => {
    expect((await A('POST', '/ansicht-als', { benutzer_id: schueler, anwendung: 'hajime-pro' })).status).toBe(400);
    expect((await A('POST', '/ansicht-als', { benutzer_id: eltern, anwendung: 'hajime-pro', grund: 'x' })).status).toBe(403);
    const r = await A('POST', '/ansicht-als', { benutzer_id: admin1, anwendung: 'hajime-pro', grund: 'Support-Anfrage 4711' });
    expect(r.status).toBe(200);
    expect(r.body.start_url).toBeTypeOf('string');
    expect(r.body).not.toHaveProperty('refresh_token');
    const { payload } = await t.pruefe(r.body.zugangs_token, 'hajime-pro');
    expect(payload).toMatchObject({ sub: admin1, act: { sub: eltern }, azp: 'hajime-pro' });
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(1800);
    expect(new Date(r.body.gueltig_bis).getTime()).toBe(payload.exp * 1000);
    expect((await q(`select grund, akteur from protokoll where aktion = 'ansicht_als_gestartet'`))).toEqual([{ grund: 'Support-Anfrage 4711', akteur: eltern }]);
    // Der Admin des Vereins handelt im Namen des Benutzers: das Protokoll nennt beide
    const rolle = await t.api('POST', `/v2/vereine/${jc}/rollen`, { name: 'Sichtbar', berechtigungen: ['mitglieder:LESEN'] }, r.body.zugangs_token);
    expect(rolle.status).toBe(201);
    const z = await t.api('POST', `/v2/vereine/${jc}/rollen/${rolle.body.id}/benutzer`, { benutzer_id: schueler }, r.body.zugangs_token);
    expect(z.status).toBe(201);
    expect(await q(`select benutzer_id, vertreten_durch from protokoll where aktion = 'recht_vergeben' and objekt_art = 'vereinsrolle'`)).toEqual([{ benutzer_id: admin1, vertreten_durch: eltern }]);
    expect((await A('GET', '/uebersicht', undefined, r.body.zugangs_token)).status).toBe(403);
  });

  it('gesperrt: Konto-, Sicherheits- und Tokenrouten, /v2/admin und Anmeldecode; lesendes /ich und Fachliches bleiben', async () => {
    const tok = (await A('POST', '/ansicht-als', { benutzer_id: admin1, anwendung: 'hajime-pro', grund: 'Sperrtest' })).body.zugangs_token;
    const sperre = (r, n) => { expect(r.status, n).toBe(403); expect(r.status).toBe(403); expect(r.body.code ?? r.body.type).toMatch(/ansicht_als_nicht_erlaubt/); };
    for (const [m, u, b] of [
      ['POST', '/auth/logout', { alle_geraete: true }], ['POST', '/auth/2fa/ersatz-codes', { code: '123456' }], ['POST', '/auth/verein-wechseln', { verein_id: jc }],
      ['POST', '/v2/auth/kontext-wechseln', { art: 'verein', id: jc }], ['PATCH', '/ich', { vorname: 'X' }], ['DELETE', '/ich', { passwort: 'egal' }],
      ['GET', '/geraete'], ['POST', '/benutzer/' + schueler + '/passwort-zuruecksetzen', {}], ['POST', '/einladungen', { email: 'x@example.org' }],
      ['GET', '/v2/admin/uebersicht'], ['POST', '/v2/admin/ansicht-als', { benutzer_id: schueler, anwendung: 'hajime-pro', grund: 'x' }],
      ['POST', '/v2/anmeldung/code', { client: 'hajime-pro', redirect_uri: 'https://x.example/cb', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' }],
      ['PUT', '/v2/pruefer-pin', { pin: '1234', passwort: 'x' }],
    ]) sperre(await t.api(m, u, b, tok), m + ' ' + u);
    const rt = await t.app.inject({ method: 'POST', url: '/oauth/token', payload: { grant_type: 'refresh_token', refresh_token: tok } });
    expect(rt.statusCode).toBeGreaterThanOrEqual(400);
    expect((await t.api('GET', '/ich', undefined, tok)).status).toBe(200);
    expect((await t.api('GET', '/v2/ich', undefined, tok)).status).toBe(200);
  });
});

describe('Bepreisung je Anwendung', () => {
  it('Preise gelten ab dem Monatsersten, werden auditiert; Dan-Manager und Konsole sind nicht bepreisbar', async () => {
    const setze = (body) => A('PUT', '/preise', { grund: 'Preisanpassung', ...body });
    expect((await setze({ anwendung: 'dojo-master-pro', preis_cent: 500, gueltig_ab: '2026-01-01' })).status).toBe(200);
    const neu = await setze({ anwendung: 'dojo-master-pro', preis_cent: 700, gueltig_ab: '2027-03-01' });
    expect(neu.status).toBe(200);
    expect(neu.body).toMatchObject({ anwendung: 'dojo-master-pro', preis_cent: 700, gueltig_ab: '2027-03-01' });
    expect((await A('PUT', `/vereine/${jc}/anwendungen/dojo-master-pro`)).status).toBe(200);
    const betrag = async (monat) => (await A('GET', `/abrechnung/vorschau?monat=${monat}`)).body.eintraege.find((e) => e.verein_id === jc)?.positionen.find((p) => p.anwendung === 'dojo-master-pro')?.betrag_cent;
    expect(await betrag('2027-02')).toBe(500);
    expect(await betrag('2027-03')).toBe(700);
    expect((await setze({ anwendung: 'dojo-master-pro', preis_cent: 700, gueltig_ab: '2027-03-15' })).status).toBe(400);
    expect((await A('PUT', '/preise', { anwendung: 'dojo-master-pro', preis_cent: 700, gueltig_ab: '2027-03-01' })).status).toBe(400);
    for (const a of ['hajime-portal', 'stammdaten-konsole', 'hajime-pro']) expect((await setze({ anwendung: a, preis_cent: 100, gueltig_ab: '2027-01-01' })).body.code).toBe('nicht_bepreisbar');
    const liste = (await A('GET', '/preise')).body;
    expect(liste.anwendungen.map((x) => x.schluessel)).not.toContain('dan-manager-pro');
    expect(liste.anwendungen.map((x) => x.schluessel)).not.toContain('stammdaten-konsole');
    expect(liste.anwendungen.map((x) => x.schluessel)).not.toContain('hajime-pro');
    expect(liste.eintraege.filter((p) => p.anwendung === 'dojo-master-pro').map((p) => p.gueltig_ab).slice(0, 2)).toEqual(['2027-03-01', '2026-01-01']);
    expect(await q(`select aktion, grund from protokoll where objekt_id = $1`, [neu.body.id])).toEqual([{ aktion: 'anwendungspreis_gesetzt', grund: 'Preisanpassung' }]);
    expect((await A('DELETE', `/preise/${neu.body.id}`, { grund: 'Irrtum' })).status).toBe(200);
    expect(await betrag('2027-03')).toBe(500);
    expect((await A('DELETE', `/preise/${neu.body.id}`, { grund: 'Irrtum' })).status).toBe(404);
    expect((await q(`select aktion from protokoll where objekt_id = $1 order by id`, [neu.body.id])).map((r) => r.aktion)).toEqual(['anwendungspreis_gesetzt', 'anwendungspreis_geloescht']);
  });
});

describe('Systemstatus', () => {
  it('meldet Datenbank, API und Worker; der Worker gilt nach drei verpassten Takten als gestört', async () => {
    const { lebenszeichenSetzen } = await import('../src/module/admin/dienst.js');
    const { systemCtx } = await import('../src/pipeline/ctx.js');
    await q('delete from dienst_lebenszeichen');
    let s = (await A('GET', '/system-status')).body;
    expect(s.datenbank).toMatchObject({ status: 'ok' });
    expect(s.datenbank.migration).toMatch(/^\d{3}_/);
    expect(s.datenbank.groesse_bytes).toBeGreaterThan(0);
    expect(s.api).toMatchObject({ status: 'ok' });
    expect(s.worker.status).toBe('unbekannt');
    expect(s.anwendungen.map((a) => a.schluessel)).not.toContain('stammdaten-konsole');
    expect(s.anwendungen.map((a) => a.schluessel)).not.toContain('dan-manager-pro');
    await lebenszeichenSetzen(systemCtx('worker'), t.pool, { dienst: 'worker', details: { jobs: 14, fehler: 0 } });
    s = (await A('GET', '/system-status')).body;
    expect(s.worker).toMatchObject({ status: 'ok', jobs: 14, fehler: 0 });
    await q(`update dienst_lebenszeichen set zuletzt = now() - interval '1 hour'`);
    expect((await A('GET', '/system-status')).body.worker.status).toBe('gestoert');
  });
});
