// Stories 10.5 bis 10.7 (FR-48 bis FR-51): Monatsabrechnung, Rechnungslauf, Zahlungserinnerung, Mandats-Tageslauf, FinTS
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { camtLesen, pain008 } from '../src/module/finanzen/abrechnung.js';
import { sepaEinreichen, umsaetzeAbrufen } from '../src/module/finanzen/abrechnung.js';
import { fuehreAus } from '../src/worker.js';
import { gibRolle, verbandsbaum, verbandsToken } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let port = { holeUmsaetze: async () => [], einreichen: async () => {} };
let t; let baum; let jc; let kassierer; let adminJc; let trainerT; let trainerPerson; let schuelerPerson; let lvKonto;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
beforeEach(async () => {
  t = await neueApp({
    uhr: () => new Date('2026-06-15T10:00:00Z'),
    v2Routen: [(v2) => {
      v2({ method: 'POST', url: '/testfints/:id/abruf', handler: (ctx, db, { params }) => umsaetzeAbrufen(ctx, db, { verband_id: params.id, port }) });
      v2({ method: 'POST', url: '/testfints/lauf/:id', handler: (ctx, db, { params, body }) => sepaEinreichen(ctx, db, { lauf_id: params.id, port, tan: body?.tan }) });
    }],
  });
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{vereine:finanzen,zahlungen:mandate}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'pruefer1', 'verbandskassierer', baum.lv);
  kassierer = await verbandsToken(t, 'pruefer1', baum.lv);
  adminJc = await tok('admin1');
  trainerT = await tok('trainer1');
  [{ id: trainerPerson }] = await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'trainer1')`);
  [{ id: schuelerPerson }] = await q(`select id from personen where benutzer_id = (select id from benutzer where benutzername = 'schueler1')`);
  await q(`update personen set geburtsdatum = '1980-01-01', email = 'thomas@example.org' where id = $1`, [trainerPerson]);
  await q(`update personen set email = null where id = $1`, [schuelerPerson]);
  lvKonto = (await t.api('POST', '/v2/konten', { inhaber: 'verband', verband_id: baum.lv, kontoinhaber: 'Landesverband', iban: 'DE02120300000000202051' }, kassierer)).body;
  await t.api('PUT', `/v2/verbaende/${baum.lv}/glaeubiger`, { glaeubiger_id: 'DE98ZZZ09999999999', konto_id: lvKonto.id }, kassierer);
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const lauf = (name, jetzt) => fuehreAus(t.pool, name, {}, { jetzt: new Date(`${jetzt}T06:00:00Z`) });
const forderung = (extra = {}) => q(
  `insert into forderungen (art, bezug_art, bezug_id, zahler_verein_id, zahler_person_id, empfaenger_verband_id, bezugsverein_id, leistungsdatum, betrag_cent, status)
   values ($1, 'test', $2, $3, $4, $5, $6, $7::date, $8, 'offen') returning id, referenz`,
  [extra.art ?? 'judopass', randomUUID(), extra.verein ?? null, extra.person ?? null, baum.lv, extra.bezug ?? jc, extra.datum ?? '2026-06-10', extra.cent ?? 1000]).then((r) => r[0]);

it('10.5: Monatsabrechnung: eine Abrechnung je Verein mit älteren Positionen und Gutschrift, Beleg, Fälligkeit; ein zweiter Lauf erzeugt nichts', async () => {
  await forderung({ verein: jc, cent: 1000 });
  await forderung({ verein: jc, cent: 500, datum: '2026-05-02' }); // nachträglich entstanden, älter
  await forderung({ verein: jc, cent: -200, datum: '2026-06-20' }); // Gutschrift
  await forderung({ verein: jc, cent: 900, datum: '2026-07-01' }); // gehört in den nächsten Monat
  const r = await lauf('monatsabrechnung', '2026-07-01');
  expect(r).toMatchObject({ monat: '2026-07-01', erstellt: 1 });
  const a = (await q('select * from abrechnungen'))[0];
  expect(a).toMatchObject({ verein_id: jc, verband_id: baum.lv, betrag_cent: 1300, vortrag_cent: 0, status: 'erstellt', zahlungsweise: 'ueberweisung' });
  expect(a.faellig_am.toISOString?.().slice(0, 10) ?? String(a.faellig_am)).toContain('2026-07-15');
  expect(a.beleg_csv).toContain('Summe');
  expect(a.sepa_datei).toBeNull();
  expect(await q(`select count(*)::int n from forderungen where abrechnung_id = $1 and status = 'abgerechnet'`, [a.id])).toEqual([{ n: 3 }]);
  expect((await lauf('monatsabrechnung', '2026-07-01')).erstellt).toBe(0);
  expect((await q('select count(*)::int n from abrechnungen'))[0].n).toBe(1);
  const liste = await api('GET', `/v2/verbaende/${baum.lv}/abrechnungen`, null, kassierer);
  expect(liste.body.abrechnungen).toHaveLength(1);
  expect((await api('GET', `/v2/abrechnungen/${a.id}/beleg`, null, kassierer)).body.positionen).toHaveLength(3);
  expect((await api('GET', `/v2/verbaende/${baum.lv}/abrechnungen`, null, trainerT)).status).toBe(404);
});

it('10.5: negativer Saldo wird nicht eingezogen und als Vortrag übernommen; Statusweg, Storno nur aus „erstellt“, Rücklastschrift', async () => {
  await forderung({ verein: jc, cent: -300, datum: '2026-06-05' });
  await lauf('monatsabrechnung', '2026-07-01');
  expect((await q('select betrag_cent, status from abrechnungen'))[0]).toMatchObject({ betrag_cent: -300 });
  await forderung({ verein: jc, cent: 800, datum: '2026-07-20' });
  await lauf('monatsabrechnung', '2026-08-01');
  const aug = (await q(`select id, betrag_cent, vortrag_cent from abrechnungen where monat = '2026-08-01'`))[0];
  expect(aug).toMatchObject({ betrag_cent: 500, vortrag_cent: -300 });
  // Storno nur aus „erstellt“
  const x = await api('POST', `/v2/abrechnungen/${aug.id}/status`, { ziel: 'versendet' }, kassierer);
  expect(x.body.status).toBe('versendet');
  expect((await api('POST', `/v2/abrechnungen/${aug.id}/status`, { ziel: 'storniert' }, kassierer)).body.code).toBe('status_unzulaessig');
  expect((await api('POST', `/v2/abrechnungen/${aug.id}/status`, { ziel: 'eingezogen' }, kassierer)).status).toBe(200);
  const rl = await api('POST', `/v2/abrechnungen/${aug.id}/ruecklastschrift`, null, kassierer);
  expect(rl).toMatchObject({ status: 200, body: { status: 'versendet', zahlungsweise: 'ueberweisung' } });
  expect((await q(`select art, grund, geaendert_von from verein_zahlungsweise`))[0]).toMatchObject({ art: 'ueberweisung', grund: 'Rücklastschrift', geaendert_von: null });
  // Storno einer frisch erstellten Abrechnung gibt die Positionen frei
  await forderung({ verein: jc, cent: 100, datum: '2026-08-10' });
  await lauf('monatsabrechnung', '2026-09-01');
  const sep = (await q(`select id from abrechnungen where monat = '2026-09-01'`))[0].id;
  expect((await api('POST', `/v2/abrechnungen/${sep}/status`, { ziel: 'storniert' }, kassierer)).status).toBe(200);
  expect(await q(`select count(*)::int n from forderungen where status = 'offen' and abrechnung_id is null and betrag_cent = 100`)).toEqual([{ n: 1 }]);
});

it('10.5: Lastschrift-Abrechnung erzeugt eine pain.008-Datei mit CORE, Summe und Mandat', async () => {
  const vk = (await api('POST', '/v2/konten', { inhaber: 'verein', verein_id: jc, kontoinhaber: 'JC Demo e.V.', iban: 'DE44500105175407324931' }, adminJc)).body;
  await api('POST', '/v2/mandate', { konto_id: vk.id, glaeubiger_verband_id: baum.lv, haekchen: true }, adminJc);
  expect((await api('PUT', `/v2/vereine/${jc}/zahlungsweise`, { art: 'lastschrift' }, adminJc)).body.gueltig_ab).toBe('2026-07-01');
  await forderung({ verein: jc, cent: 1200 });
  await lauf('monatsabrechnung', '2026-07-01');
  const a = (await q('select zahlungsweise, sepa_datei from abrechnungen'))[0];
  expect(a.zahlungsweise).toBe('lastschrift');
  expect(a.sepa_datei).toContain('<LclInstrm><Cd>CORE</Cd></LclInstrm>');
  expect(a.sepa_datei).toContain('<InstdAmt Ccy="EUR">12.00</InstdAmt>');
  expect(a.sepa_datei).toContain('DE44500105175407324931');
  expect((a.sepa_datei.match(/<DrctDbtTxInf>/g) ?? []).length).toBe(Number(/<NbOfTxs>(\d+)<\/NbOfTxs>/.exec(a.sepa_datei)[1]));
  // die Klartext-IBAN steht nur in der SEPA-Datei, nicht im Beleg
  expect((await q('select beleg_csv from abrechnungen'))[0].beleg_csv).not.toContain('DE44');
});

it('10.6: Rechnungslauf: Lastschrift mit Mandat und E-Mail, sonst Überweisung, Fehlerliste, Frist, Sperre, Storno und Rücklastschrift', async () => {
  const tk = (await api('POST', '/v2/konten', { inhaber: 'person', kontoinhaber: 'Thomas Trainer', iban: 'DE89370400440532013000' }, trainerT)).body;
  const m = (await api('POST', '/v2/mandate', { konto_id: tk.id, glaeubiger_verband_id: baum.lv, haekchen: true }, trainerT)).body;
  const f1 = await forderung({ person: trainerPerson, cent: 2000, art: 'pruefungsgebuehr_kyu' });
  const f2 = await forderung({ person: schuelerPerson, cent: 1500, art: 'pruefungsgebuehr_kyu' });
  const tooEarly = await api('POST', `/v2/verbaende/${baum.lv}/rechnungslaeufe`, { einzug_am: '2026-06-20' }, kassierer);
  expect(tooEarly.body.code).toBe('vorabankuendigung_zu_spaet');
  expect((await api('POST', `/v2/verbaende/${baum.lv}/rechnungslaeufe`, { einzug_am: '2026-07-01' }, trainerT)).status).toBe(404);
  const r = await api('POST', `/v2/verbaende/${baum.lv}/rechnungslaeufe`, { einzug_am: '2026-07-01' }, kassierer);
  expect(r).toMatchObject({ status: 201, body: { forderungen: 2, lastschrift: 1 } });
  expect(r.body.dateien.core).toContain('<CtrlSum>20.00</CtrlSum>');
  expect(r.body.dateien.core).toContain(m.referenz);
  expect(r.body.dateien.b2b).toBeNull();
  expect(r.body.dateien.ueberweisung_csv).toContain(f2.referenz);
  expect((await q('select zahlungsweise, status from forderungen where id = $1', [f1.id]))[0]).toEqual({ zahlungsweise: 'lastschrift', status: 'abgerechnet' });
  expect((await q('select zahlungsweise from forderungen where id = $1', [f2.id]))[0].zahlungsweise).toBe('ueberweisung');
  // eine Forderung steht in höchstens einem Lauf: der nächste Lauf findet nichts mehr
  const nochmal = await api('POST', `/v2/verbaende/${baum.lv}/rechnungslaeufe`, { einzug_am: '2026-07-01' }, kassierer);
  expect(nochmal.body.forderungen).toBe(0);
  // Mandat inzwischen widerrufen: beim Einreichen geht die Forderung auf Überweisung, die Datei entsteht neu
  await api('POST', `/v2/mandate/${m.id}/widerruf`, null, trainerT);
  const ein = await api('POST', `/v2/rechnungslaeufe/${r.body.id}/einreichen`, null, kassierer);
  expect(ein.body).toMatchObject({ status: 'eingereicht', auf_ueberweisung_umgestellt: 1 });
  expect(ein.body.dateien.core).toBeNull();
  expect((await api('POST', `/v2/rechnungslaeufe/${r.body.id}/storno`, null, kassierer)).body.code).toBe('status_unzulaessig');
  const rl = await api('POST', `/v2/forderungen/${f1.id}/ruecklastschrift`, null, kassierer);
  expect(rl.body.status).toBe('offen');
  expect((await q('select rechnungslauf_id from forderungen where id = $1', [f1.id]))[0].rechnungslauf_id).toBeNull();
  // Storno eines noch nicht eingereichten Laufs gibt die Forderungen frei
  const zwei = await api('POST', `/v2/verbaende/${baum.lv}/rechnungslaeufe`, { einzug_am: '2026-07-01' }, kassierer);
  expect(zwei.body.forderungen).toBe(1);
  expect((await api('POST', `/v2/rechnungslaeufe/${zwei.body.id}/storno`, null, kassierer)).body.status).toBe('storniert');
  expect((await q('select status from forderungen where id = $1', [f1.id]))[0].status).toBe('offen');
});

it('10.6: Kontoinhaber ohne E-Mail stehen auf der Fehlerliste; gleichzeitige Starts: jede Forderung höchstens in einem Lauf', async () => {
  const sk = (await api('POST', '/v2/konten', { inhaber: 'person', kontoinhaber: 'Lena', iban: 'DE02120300000000202051' }, await tok('schueler1'))).body;
  await q(`update personen set geburtsdatum = '2000-01-01' where id = $1`, [schuelerPerson]);
  await api('POST', '/v2/mandate', { konto_id: sk.id, glaeubiger_verband_id: baum.lv, haekchen: true }, await tok('schueler1'));
  await forderung({ person: schuelerPerson, cent: 700, art: 'pruefungsgebuehr_kyu' });
  const [a, b] = await Promise.all([1, 2].map(() => api('POST', `/v2/verbaende/${baum.lv}/rechnungslaeufe`, { einzug_am: '2026-07-01' }, kassierer)));
  expect([a.status, b.status].filter((s) => s === 201).length).toBeGreaterThanOrEqual(1);
  const mitForderung = await q('select rechnungslauf_id, count(*)::int n from forderungen where rechnungslauf_id is not null group by rechnungslauf_id');
  expect(mitForderung).toHaveLength(1);
  const gewinner = [a, b].find((x) => x.status === 201 && x.body.forderungen === 1);
  expect(gewinner.body.fehlerliste).toMatchObject([{ grund: 'Keine E-Mail-Adresse für die Vorabankündigung' }]);
  expect(gewinner.body.lastschrift).toBe(0);
});

it('10.6: genau eine automatische Zahlungserinnerung, danach Mahnkennung und Export', async () => {
  const f = await forderung({ person: trainerPerson, cent: 900, datum: '2026-05-01' });
  await forderung({ person: trainerPerson, cent: 400, datum: '2026-06-10' }); // noch nicht überfällig
  expect(await lauf('zahlungserinnerung', '2026-06-20')).toMatchObject({ gesendet: 1 });
  expect((await q('select mahnstufe, gemahnt_am::text from forderungen where id = $1', [f.id]))[0]).toEqual({ mahnstufe: 1, gemahnt_am: '2026-06-20' });
  expect((await lauf('zahlungserinnerung', '2026-06-25')).gesendet).toBe(0);
  expect((await q(`select count(*)::int n from nachrichten where art = 'zahlungserinnerung'`))[0].n).toBe(1);
  const ex = await api('GET', `/v2/verbaende/${baum.lv}/mahnungen`, null, kassierer);
  expect(ex.body.mahnungen.map((x) => x.id)).toEqual([f.id]);
  expect(ex.body.csv).toContain(f.referenz);
});

it('10.2: Mandate verfallen nach 36 Monaten ohne Nutzung mit Vorwarnung; abgelaufene Aufbewahrung löscht endgültig', async () => {
  const tk = (await api('POST', '/v2/konten', { inhaber: 'person', kontoinhaber: 'Thomas Trainer', iban: 'DE89370400440532013000' }, trainerT)).body;
  const m = (await api('POST', '/v2/mandate', { konto_id: tk.id, glaeubiger_verband_id: baum.lv, haekchen: true }, trainerT)).body;
  await q(`update mandate set erteilt_am = '2023-02-01' where id = $1`, [m.id]); // 36 Monate: 2026-02-01
  expect(await lauf('mandate', '2026-01-10')).toMatchObject({ gewarnt: 1, verfallen: 0 }); // Vorwarnung 30 Tage vorher
  expect((await lauf('mandate', '2026-01-20')).gewarnt).toBe(0);
  expect((await q(`select count(*)::int n from nachrichten where art = 'mandat_laeuft_ab'`))[0].n).toBe(1);
  expect(await lauf('mandate', '2026-02-02')).toMatchObject({ verfallen: 1 });
  expect((await q('select status from mandate where id = $1', [m.id]))[0].status).toBe('verfallen');
  expect(await lauf('mandate', '2027-03-01')).toMatchObject({ geloescht: 0 }); // 14 Monate Aufbewahrung ab Verfall (bis 2027-04-02)
  expect(await lauf('mandate', '2027-06-01')).toMatchObject({ geloescht: 1 });
  expect(await q('select count(*)::int n from mandate where id = $1', [m.id])).toEqual([{ n: 0 }]);
});

it('10.7: FinTS: Umsätze wiederholbar ohne Dubletten, Zuordnung über die Forderungsreferenz, Rücklastschrift, Klärliste, TAN-Freigabe', async () => {
  const f = await forderung({ person: trainerPerson, cent: 2000 });
  const g = await forderung({ person: schuelerPerson, cent: 1000 });
  await q(`update forderungen set status = 'abgerechnet' where id = any($1::uuid[])`, [[f.id, g.id]]);
  const umsaetze = [
    { bank_referenz: 'B1', betrag_cent: 2000, datum: '2026-06-20', zweck: `Zahlung ${f.referenz} danke` },
    { bank_referenz: 'B2', betrag_cent: 1000, datum: '2026-06-21', zweck: `RETOURE ${g.referenz}`, ruecklast: true },
    { bank_referenz: 'B3', betrag_cent: 500, datum: '2026-06-22', zweck: 'Spende ohne Referenz' },
  ];
  port = { holeUmsaetze: async () => umsaetze, einreichen: async (d, o) => { port.eingereicht = { d, o }; } };
  const r = await api('POST', `/v2/testfints/${baum.lv}/abruf`, null, kassierer);
  expect(r.body).toEqual({ neu: 3, zugeordnet: 1, ruecklastschriften: 1, klaerung: 1, doppelt: 0 });
  expect((await q('select status from forderungen where id = $1', [f.id]))[0].status).toBe('bezahlt');
  expect((await q('select status from forderungen where id = $1', [g.id]))[0].status).toBe('zurueckgebucht');
  const nochmal = await api('POST', `/v2/testfints/${baum.lv}/abruf`, null, kassierer);
  expect(nochmal.body).toEqual({ neu: 0, zugeordnet: 0, ruecklastschriften: 0, klaerung: 0, doppelt: 3 });
  expect((await q('select count(*)::int n from bank_umsaetze'))[0].n).toBe(3);
  expect((await api('GET', `/v2/verbaende/${baum.lv}/klaerliste`, null, kassierer)).body.umsaetze.map((x) => x.bank_referenz)).toEqual(['B3']);
  expect((await api('POST', `/v2/testfints/${baum.lv}/abruf`, null, trainerT)).status).toBe(404);
  // TAN-pflichtige Einreichung: ohne TAN abgewiesen, mit TAN gibt der Port sie nur weiter
  const tk = (await api('POST', '/v2/konten', { inhaber: 'person', kontoinhaber: 'Thomas Trainer', iban: 'DE89370400440532013000' }, trainerT)).body;
  await api('POST', '/v2/mandate', { konto_id: tk.id, glaeubiger_verband_id: baum.lv, haekchen: true }, trainerT);
  await forderung({ person: trainerPerson, cent: 300 });
  const lauf1 = await api('POST', `/v2/verbaende/${baum.lv}/rechnungslaeufe`, { einzug_am: '2026-07-01' }, kassierer);
  expect((await api('POST', `/v2/testfints/lauf/${lauf1.body.id}`, {}, kassierer)).body.code).toBe('tan_fehlt');
  const ok = await api('POST', `/v2/testfints/lauf/${lauf1.body.id}`, { tan: '123456' }, kassierer);
  expect(ok.body.status).toBe('eingereicht');
  expect(port.eingereicht.o).toEqual({ tan: '123456' });
  expect(JSON.stringify(await q('select * from rechnungslaeufe'))).not.toContain('123456');
});

it('10.7: CAMT-Lesen erkennt Buchung, Betrag, Referenz und Storno; pain.008 hat konsistente Summen', () => {
  const camt = `<Ntry><NtryRef>X1</NtryRef><Amt Ccy="EUR">20.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-06-20</Dt></BookgDt><NtryDtls><TxDtls><RmtInf><Ustrd>FD1234567890ABCD</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`
    + `<Ntry><AcctSvcrRef>X2</AcctSvcrRef><Amt Ccy="EUR">10.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><RvslInd>true</RvslInd><BookgDt><Dt>2026-06-21</Dt></BookgDt></Ntry>`;
  expect(camtLesen(camt)).toMatchObject([{ bank_referenz: 'X1', betrag_cent: 2000, datum: '2026-06-20', zweck: 'FD1234567890ABCD', ruecklast: false }, { bank_referenz: 'X2', betrag_cent: -1000, ruecklast: true }]);
  const x = pain008({ msgId: 'M1', jetzt: new Date('2026-06-01T00:00:00Z'), glaeubigerName: 'LV & Co', glaeubigerId: 'DE98ZZZ09999999999', glaeubigerIban: 'DE02120300000000202051', einzugAm: '2026-07-01', art: 'b2b',
    posten: [{ endToEnd: 'E1', betragCent: 1050, mandatId: 'M1', unterschriebenAm: '2026-01-01', name: 'A', iban: 'DE89370400440532013000', zweck: 'x' }, { endToEnd: 'E2', betragCent: 250, mandatId: 'M2', unterschriebenAm: '2026-01-01', name: 'B', iban: 'DE89370400440532013000', zweck: 'y' }] });
  expect(x).toContain('<CtrlSum>13.00</CtrlSum>');
  expect(x).toContain('<LclInstrm><Cd>B2B</Cd></LclInstrm>');
  expect(x).toContain('LV &amp; Co');
  expect((x.match(/<DrctDbtTxInf>/g) ?? []).length).toBe(2);
});

it('10.2: Ein Elternteil zahlt für das Kind mit eigenem Konto; endet der Zugriff, geht die Forderung auf Überweisung und beide erfahren es', async () => {
  const eltern = (await q(`select id from benutzer where benutzername = 'eltern1'`))[0].id;
  const elternPerson = (await q(`insert into personen (vorname, nachname, geburtsdatum, heimatverein_id, benutzer_id) select 'Elke', 'Eltern', '1975-05-05', $1, $2 returning id`, [jc, eltern]).catch(async () => {
    const [{ person_id }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 77, 'Elke', 'Eltern') returning person_id`, [jc]);
    await q(`update personen set geburtsdatum = '1975-05-05', benutzer_id = $2 where id = $1`, [person_id, eltern]);
    return [{ id: person_id }];
  }))[0].id;
  await q(`insert into personen_zugriffe (person_id, benutzer_id, art, umfang, erteilt_am) values ($1, $2, 'erziehungsberechtigt', 'lesen', now()) on conflict do nothing`, [schuelerPerson, eltern]).catch(() => {});
  const f = await forderung({ person: schuelerPerson, cent: 800, art: 'pruefungsgebuehr_kyu' });
  const elternT = await tok('eltern1');
  const r = await api('POST', `/v2/personen/${schuelerPerson}/forderungen/zahlung-uebernehmen`, null, elternT);
  expect(r.body.forderungen).toBe(1);
  expect((await q('select zahlungspflichtiger_person_id from forderungen where id = $1', [f.id]))[0].zahlungspflichtiger_person_id).toBe(elternPerson);
  expect((await api('POST', `/v2/personen/${schuelerPerson}/forderungen/zahlung-uebernehmen`, null, trainerT)).status).toBe(404); // ohne Zugriff
  // das Kind wird 18: der Zugriff ruht
  await q(`update personen_zugriffe set ruht_seit = now() where person_id = $1 and benutzer_id = $2`, [schuelerPerson, eltern]);
  expect(await lauf('elternzahlung', '2026-06-20')).toEqual({ beendet: 1 });
  expect((await q('select zahlungspflichtiger_person_id, zahlungsweise from forderungen where id = $1', [f.id]))[0]).toEqual({ zahlungspflichtiger_person_id: null, zahlungsweise: 'ueberweisung' });
  expect((await q(`select count(*)::int n from nachrichten where art = 'eltern_zahlung_beendet'`))[0].n).toBeGreaterThanOrEqual(1);
  expect(await lauf('elternzahlung', '2026-06-21')).toEqual({ beendet: 0 });
});
