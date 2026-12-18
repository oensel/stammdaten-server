// Turniere & Events: Kosten je Turnier. Preise je Stufe in der Konsole (mit Audit), Abrechnung durch die App am Turniertag
// (Client-Credentials, Scope turniere:abrechnen): Preisdeckel, Rabatt ab dem 3. Turnier, Jahresdeckel, idempotent je Turnier.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { geheimnisHashen } from '../src/passwords.js';
import { turnierBetrag } from '../src/module/finanzen/dienst.js';
import { verbandsbaum } from './fabrik.js';
import { neueApp } from './helper.js';

let t; let sa; let jc; let app;
const q = (sql, p) => t.pool.query(sql, p).then((r) => r.rows);
const A = (m, u, b, tok = sa) => t.api(m, `/v2/admin${u}`, b, tok);
const melde = (body, tok = app) => t.api('POST', '/v2/turniere/abrechnung', body, tok);
const GEHEIM = 'test-geheimnis-hajime';

beforeAll(async () => {
  t = await neueApp();
  await verbandsbaum(t.pool);
  await q(`update benutzer set ist_super_admin = true where benutzername = 'eltern1'`);
  sa = (await t.login('eltern1')).body.access_token;
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q(`update anwendungen set client_geheimnis_hash = $1 where schluessel = 'hajime-pro'`, [await geheimnisHashen(GEHEIM)]);
  app = (await t.api('POST', '/oauth/token', { grant_type: 'client_credentials', client_id: 'hajime-pro', client_secret: GEHEIM })).body.access_token;
});
afterAll(() => t.schliessen());

describe('Betrag', () => {
  const shiai = { grund_cent: 1000, je_teilnehmer_cent: 50, deckel_turnier_cent: 8900, rabatt_ab_turnier: 3, rabatt_prozent: 50, deckel_jahr_cent: 25000 };
  it('Pauschale plus Teilnehmer, Preisdeckel, Rabatt ab dem 3. Turnier, Jahresdeckel', () => {
    expect(turnierBetrag(shiai, { teilnehmer: 100 })).toEqual({ roh_cent: 6000, betrag_cent: 6000 });
    expect(turnierBetrag(shiai, { teilnehmer: 500 })).toEqual({ roh_cent: 8900, betrag_cent: 8900 });
    expect(turnierBetrag(shiai, { teilnehmer: 100, kostenpflichtigBisher: 1 }).betrag_cent).toBe(6000);
    expect(turnierBetrag(shiai, { teilnehmer: 100, kostenpflichtigBisher: 2 }).betrag_cent).toBe(3000);
    expect(turnierBetrag(shiai, { teilnehmer: 500, kostenpflichtigBisher: 5, summeBisherCent: 24000 }).betrag_cent).toBe(1000);
    expect(turnierBetrag(shiai, { teilnehmer: 500, kostenpflichtigBisher: 5, summeBisherCent: 25000 }).betrag_cent).toBe(0);
    expect(turnierBetrag({ grund_cent: 0, je_teilnehmer_cent: 0, rabatt_prozent: 0 }, { teilnehmer: 40 })).toEqual({ roh_cent: 0, betrag_cent: 0 });
  });
});

describe('Konsole', () => {
  it('liest die Startpreise, setzt und löscht Preise mit Begründung und Audit; andere bekommen 404', async () => {
    const r = await A('GET', '/turnierpreise');
    expect(r.status).toBe(200);
    expect(r.body.stufen).toEqual(['randori', 'dojo', 'shiai', 'arena']);
    expect(r.body.eintraege.find((p) => p.stufe === 'arena')).toMatchObject({ gueltig_ab: '2026-01-01', grund_cent: 2500, je_teilnehmer_cent: 60, deckel_turnier_cent: 11900, rabatt_ab_turnier: 3, rabatt_prozent: 50, deckel_jahr_cent: 40000 });
    expect(r.body.eintraege.find((p) => p.stufe === 'randori')).toMatchObject({ max_teilnehmer: 50, grund_cent: 0, je_teilnehmer_cent: 0 });

    const preis = { stufe: 'dojo', gueltig_ab: '2028-01-01', grund_cent: 500, je_teilnehmer_cent: 40, max_teilnehmer: null, deckel_turnier_cent: 4900, rabatt_ab_turnier: 3, rabatt_prozent: 50, deckel_jahr_cent: 18000 };
    expect((await A('PUT', '/turnierpreise', preis)).status).toBe(400);
    expect((await A('PUT', '/turnierpreise', { ...preis, gueltig_ab: '2028-01-15', grund: 'x' })).status).toBe(400);
    const neu = await A('PUT', '/turnierpreise', { ...preis, grund: 'Preisanpassung 2028' });
    expect(neu.status).toBe(200);
    expect(neu.body).toMatchObject({ stufe: 'dojo', gueltig_ab: '2028-01-01', grund_cent: 500, deckel_jahr_cent: 18000 });
    expect(await q('select aktion, grund from protokoll where objekt_id = $1', [neu.body.id])).toEqual([{ aktion: 'turnierpreis_gesetzt', grund: 'Preisanpassung 2028' }]);

    const admin = (await t.login('admin1')).body.access_token;
    expect((await A('GET', '/turnierpreise', undefined, admin)).status).toBe(404);
    expect((await A('PUT', '/turnierpreise', { ...preis, grund: 'x' }, admin)).status).toBe(404);

    expect((await A('DELETE', `/turnierpreise/${neu.body.id}`, { grund: 'Irrtum' })).status).toBe(200);
    expect((await A('DELETE', `/turnierpreise/${neu.body.id}`, { grund: 'Irrtum' })).status).toBe(404);
    expect((await q('select aktion from protokoll where objekt_id = $1 order by id', [neu.body.id])).map((x) => x.aktion)).toEqual(['turnierpreis_gesetzt', 'turnierpreis_geloescht']);
  });
});

describe('Abrechnung am Turniertag', () => {
  const turnier = (nr, teilnehmer, stufe = 'shiai') => ({ turnier_ref: `t-${nr}`, bezeichnung: `Turnier ${nr}`, verein_id: jc, turniertag: `2027-0${nr}-10`, stufe, teilnehmer });
  const forderungen = () => q(`select betrag_cent, zahler_verein_id, status, modul from forderungen where art = 'turniernutzung' order by leistungsdatum`);

  it('nur mit Client-Token und Scope; Benutzer-Tokens bekommen 403', async () => {
    expect((await melde(turnier(1, 10), null)).status).toBe(401);
    expect((await melde(turnier(1, 10), sa)).body.code).toBe('nur_anwendung');
  });

  it('erzeugt je Turnier eine Forderung des Dachverbands, idempotent; Rabatt ab dem 3. Turnier, Randori kostenlos', async () => {
    const r1 = await melde(turnier(1, 100));
    expect(r1.status).toBe(201);
    expect(r1.body).toMatchObject({ turnier_ref: 't-1', stufe: 'shiai', teilnehmer: 100, roh_cent: 6000, betrag_cent: 6000, forderung_id: expect.any(String) });
    const nochmal = await melde({ ...turnier(1, 300) });
    expect(nochmal.status).toBe(200);
    expect(nochmal.body).toMatchObject({ id: r1.body.id, teilnehmer: 100, betrag_cent: 6000 });

    expect((await melde(turnier(2, 20, 'randori'))).body).toMatchObject({ betrag_cent: 0, forderung_id: null });
    expect((await melde(turnier(3, 51, 'randori'))).body.code).toBe('stufe_zu_klein');
    expect((await melde(turnier(4, 500))).body.betrag_cent).toBe(8900);
    // 3. kostenpflichtiges Turnier im Jahr: halber Preis (Randori zählt nicht mit)
    expect((await melde(turnier(5, 100))).body.betrag_cent).toBe(3000);

    expect(await forderungen()).toEqual([
      { betrag_cent: 6000, zahler_verein_id: jc, status: 'offen', modul: 'hajime-pro' },
      { betrag_cent: 8900, zahler_verein_id: jc, status: 'offen', modul: 'hajime-pro' },
      { betrag_cent: 3000, zahler_verein_id: jc, status: 'offen', modul: 'hajime-pro' },
    ]);
    expect((await q(`select aktion from protokoll where objekt_art = 'turnier_abrechnung'`)).length).toBe(4);
  });

  it('Jahresdeckel begrenzt die Summe; unbekannter Verein 404, Stufe ohne Preis 409', async () => {
    // bisher 17.900 €-Cent; Deckel Shiai 25.000: das nächste Turnier (halber Deckelpreis 4.450) passt, danach bleibt der Rest
    expect((await melde(turnier(6, 500))).body.betrag_cent).toBe(4450);
    expect((await melde(turnier(7, 500))).body.betrag_cent).toBe(2650);
    expect((await melde(turnier(8, 500))).body).toMatchObject({ roh_cent: 8900, betrag_cent: 0, forderung_id: null });
    expect((await melde({ ...turnier(9, 10), verein_id: '00000000-0000-4000-a000-000000000000' })).status).toBe(404);
    expect((await melde({ ...turnier(9, 10), turniertag: '2025-06-01' })).body.code).toBe('kein_turnierpreis');
  });
});
