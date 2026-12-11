// Monatsabrechnung, Rechnungslauf, SEPA-Dateien, Zahlungserinnerung, FinTS (Epic 10, Stories 10.5 bis 10.7)
import { inTransaktion } from '../../db.js';
import { konfliktFehler, fehler, nichtGefundenFehler } from '../../errors.js';
import { kekEntschluesseln } from '../../passwords.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import { fristFuer } from '../organisation/dienst.js';
import { darf, ladeZiel } from '../rechte/dienst.js';
import * as daten from './daten.js';
import { zahlungsweiseFuer } from './zahlung.js';

const tagVon = (d) => d.toISOString().slice(0, 10);
const plusTage = (tag, n) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return tagVon(d); };
const plusMonate = (tag, n) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return tagVon(d); };
const monatsersterVon = (jetzt) => `${tagVon(jetzt).slice(0, 8)}01`;
const euro = (cent) => (cent / 100).toFixed(2);
const frist = async (ctx, db, art, verband) => { const f = await fristFuer(ctx, db, { art, verband_id: verband }); return f.einheit === 'monate' ? { monate: f.wert } : { tage: f.wert }; };
const xml = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

// ---- SEPA-Lastschrift pain.008.001.02 ----
/**
 * Erzeugt die Sammel-Lastschrift eines Gläubigers (CORE oder B2B). Die IBANs stehen nur hier im Klartext (NFR-13).
 * Posten: [{ endToEnd, betragCent, mandatId, unterschriebenAm, name, iban, zweck }].
 */
export function pain008({ msgId, jetzt, glaeubigerName, glaeubigerId, glaeubigerIban, einzugAm, art, posten }) {
  const summe = posten.reduce((s, p) => s + p.betragCent, 0);
  const tx = posten.map((p) => `<DrctDbtTxInf><PmtId><EndToEndId>${xml(p.endToEnd)}</EndToEndId></PmtId><InstdAmt Ccy="EUR">${euro(p.betragCent)}</InstdAmt>`
    + `<DrctDbtTx><MndtRltdInf><MndtId>${xml(p.mandatId)}</MndtId><DtOfSgntr>${xml(p.unterschriebenAm)}</DtOfSgntr></MndtRltdInf></DrctDbtTx>`
    + `<DbtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></DbtrAgt><Dbtr><Nm>${xml(p.name)}</Nm></Dbtr><DbtrAcct><Id><IBAN>${xml(p.iban)}</IBAN></Id></DbtrAcct>`
    + `<RmtInf><Ustrd>${xml(p.zweck)}</Ustrd></RmtInf></DrctDbtTxInf>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:pain.008.001.02"><CstmrDrctDbtInitn>`
    + `<GrpHdr><MsgId>${xml(msgId)}</MsgId><CreDtTm>${jetzt.toISOString().slice(0, 19)}</CreDtTm><NbOfTxs>${posten.length}</NbOfTxs><CtrlSum>${euro(summe)}</CtrlSum><InitgPty><Nm>${xml(glaeubigerName)}</Nm></InitgPty></GrpHdr>`
    + `<PmtInf><PmtInfId>${xml(msgId)}-1</PmtInfId><PmtMtd>DD</PmtMtd><NbOfTxs>${posten.length}</NbOfTxs><CtrlSum>${euro(summe)}</CtrlSum>`
    + `<PmtTpInf><SvcLvl><Cd>SEPA</Cd></SvcLvl><LclInstrm><Cd>${art === 'b2b' ? 'B2B' : 'CORE'}</Cd></LclInstrm><SeqTp>RCUR</SeqTp></PmtTpInf><ReqdColltnDt>${xml(einzugAm)}</ReqdColltnDt>`
    + `<Cdtr><Nm>${xml(glaeubigerName)}</Nm></Cdtr><CdtrAcct><Id><IBAN>${xml(glaeubigerIban)}</IBAN></Id></CdtrAcct><CdtrAgt><FinInstnId><Othr><Id>NOTPROVIDED</Id></Othr></FinInstnId></CdtrAgt><ChrgBr>SLEV</ChrgBr>`
    + `<CdtrSchmeId><Id><PrvtId><Othr><Id>${xml(glaeubigerId)}</Id><SchmeNm><Prtry>SEPA</Prtry></SchmeNm></Othr></PrvtId></Id></CdtrSchmeId>${tx}</PmtInf></CstmrDrctDbtInitn></Document>`;
}

const csv = (zeilen) => zeilen.map((z) => z.map((x) => `"${String(x ?? '').replaceAll('"', '""')}"`).join(';')).join('\r\n');

async function recht(ctx, db, verband_id, rechtName = 'rechnungslauf:ANLEGEN') {
  if (ctx.rechte.geraet || ctx.kontext?.art !== 'verband' || ctx.kontext.id !== verband_id || !darf(ctx, rechtName, await ladeZiel(ctx, db, { verbaende: [verband_id] }))) throw nichtGefundenFehler();
}

// ---- Monatsabrechnung (FR-48, NFR-10, NFR-12) ----
/**
 * Job am Monatsersten (idempotent): je Verein und Empfänger-Verband genau eine Abrechnung aller offenen Positionen mit Leistungsdatum vor dem Monat,
 * auch nachträglich entstandener älterer, samt Vortrag eines negativen Saldos. Gutschriften (negative Beträge) erscheinen automatisch in der nächsten.
 */
export async function monatsabrechnung(ctx, db, { kek }) {
  const monat = monatsersterVon(ctx.jetzt);
  const gruppen = new Map();
  for (const p of await daten.positionenFuerAbrechnung(db, { vor: monat })) {
    const k = `${p.zahler_verein_id}|${p.empfaenger_verband_id}`;
    (gruppen.get(k) ?? gruppen.set(k, []).get(k)).push(p);
  }
  let erstellt = 0;
  for (const [k, pos] of gruppen) {
    const [vereinId, verbandId] = k.split('|');
    await inTransaktion(db, async (c) => {
      if (await daten.abrechnungLesen(c, { vereinId, verbandId, monat })) return; // schon abgerechnet
      const vortrag = await daten.vortragVon(c, { vereinId, verbandId, monat });
      const summe = pos.reduce((s, p) => s + p.betrag_cent, 0) + vortrag;
      const zw = summe > 0 ? await zahlungsweiseFuer(c, { vereinId, verbandId, monat }) : { art: 'ueberweisung', mandat_id: null };
      const vorlauf = await frist(ctx, c, 'vorabankuendigung', verbandId);
      const faellig = plusTage(monat, 14);
      let sepa = null;
      if (zw.art === 'lastschrift' && summe > 0) {
        const gl = await daten.verbandKonto(c, verbandId);
        const m = await daten.mandatMitKonto(c, zw.mandat_id);
        if (gl && m) {
          sepa = pain008({
            msgId: `ABR-${monat}-${vereinId.slice(0, 8)}`, jetzt: ctx.jetzt, glaeubigerName: gl.kontoinhaber, glaeubigerId: gl.glaeubiger_id, glaeubigerIban: kekEntschluesseln(gl.iban_verschluesselt, kek),
            einzugAm: plusTage(monat, vorlauf.tage ?? 14), art: 'core', posten: [{ endToEnd: `ABR${monat.replaceAll('-', '')}${vereinId.slice(0, 8)}`, betragCent: summe, mandatId: m.referenz, unterschriebenAm: m.unterschrieben, name: m.kontoinhaber, iban: kekEntschluesseln(m.iban_verschluesselt, kek), zweck: `Abrechnung ${monat.slice(0, 7)}` }],
          });
        }
      }
      const art = sepa ? 'lastschrift' : 'ueberweisung';
      const beleg = csv([['Referenz', 'Gebühr', 'Leistungsdatum', 'Betrag EUR'], ...pos.map((p) => [p.referenz, p.art, p.leistungsdatum, euro(p.betrag_cent)]), ['', 'Vortrag', '', euro(vortrag)], ['', 'Summe', '', euro(summe)]]);
      const { id } = await daten.abrechnungAnlegen(c, {
        vereinId, verbandId, monat, betragCent: summe, vortragCent: vortrag, zahlungsweise: art, faelligAm: art === 'ueberweisung' ? faellig : plusTage(monat, vorlauf.tage ?? 14),
        belegCsv: beleg, sepaDatei: sepa, aufbewahrenBis: plusMonate(monat, (await frist(ctx, c, 'beleg_aufbewahrung', verbandId)).monate ?? 120),
      });
      await daten.positionenZuordnen(c, { ids: pos.map((p) => p.id), abrechnungId: id, zahlungsweise: art });
      erstellt++;
    });
  }
  return { monat, erstellt };
}

export async function abrechnungenLesen(ctx, db, { verband_id, status = null }) {
  await recht(ctx, db, verband_id, 'rechnungslauf:LESEN');
  return { abrechnungen: await daten.abrechnungenLesen(db, { verbandId: verband_id, status }) };
}
export async function abrechnungBeleg(ctx, db, { id }) {
  const b = await daten.abrechnungBeleg(db, id);
  if (!b) throw nichtGefundenFehler();
  await recht(ctx, db, b.verband_id, 'rechnungslauf:LESEN');
  return { beleg_csv: b.beleg_csv, sepa_datei: b.sepa_datei, positionen: await daten.positionenDerAbrechnung(db, id) };
}

const WEG = { versendet: ['erstellt'], eingezogen: ['versendet'], bezahlt: ['versendet', 'eingezogen'] };
/** Statusweg einer Abrechnung: erstellt → versendet → eingezogen bzw. bezahlt; Storno nur aus „erstellt“ (die Positionen werden wieder offen). */
export const abrechnungWeiter = (ctx, db, { id, ziel }) => inTransaktion(db, async (c) => {
  const a = await daten.abrechnungSperren(c, id);
  if (!a) throw nichtGefundenFehler();
  await recht(ctx, c, a.verband_id);
  if (ziel === 'storniert') {
    if (a.status !== 'erstellt') throw konfliktFehler('Nur eine Abrechnung im Status „erstellt“ lässt sich stornieren', 'status_unzulaessig');
    await daten.abrechnungPositionenFrei(c, id);
  } else if (!WEG[ziel]?.includes(a.status)) throw konfliktFehler(`Aus dem Status ${a.status} geht es nicht nach ${ziel}`, 'status_unzulaessig');
  await daten.abrechnungStatus(c, { id, status: ziel });
  return { id, status: ziel };
});

/**
 * Rücklastschrift: die Abrechnung geht erneut als Überweisung hinaus (neue Fälligkeit), und der Verein steht ab dem nächsten Monatsersten auf Überweisung
 * (Systemeintrag, hat Vorrang vor einem eigenen Wechsel; das Mandat bleibt bestehen).
 */
export const abrechnungRuecklastschrift = (ctx, db, { id }) => inTransaktion(db, async (c) => {
  const a = await daten.abrechnungSperren(c, id);
  if (!a) throw nichtGefundenFehler();
  await recht(ctx, c, a.verband_id);
  if (a.status !== 'eingezogen') throw konfliktFehler('Nur eine eingezogene Abrechnung lässt sich zurückbuchen', 'status_unzulaessig');
  await daten.abrechnungStatus(c, { id, status: 'zurueckgebucht' });
  const faellig = plusTage(tagVon(ctx.jetzt), 14);
  await daten.abrechnungStatus(c, { id, status: 'versendet', faelligAm: faellig, zahlungsweise: 'ueberweisung' });
  const naechster = tagVon(new Date(Date.UTC(ctx.jetzt.getUTCFullYear(), ctx.jetzt.getUTCMonth() + 1, 1)));
  await daten.zahlungsweiseSystem(c, { vereinId: a.verein_id, verbandId: a.verband_id, gueltigAb: naechster });
  return { id, status: 'versendet', zahlungsweise: 'ueberweisung', faellig_am: faellig, verein_auf_ueberweisung_ab: naechster };
});

// ---- Rechnungslauf (FR-50, NFR-8, NFR-9) ----
async function dateienBauen(ctx, c, { verbandId, einzugAm, forderungen, kek, msg }) {
  const gl = await daten.verbandKonto(c, verbandId);
  const lastschrift = []; const ueberweisung = []; const fehler = []; const gewaehlt = [];
  for (const f of forderungen) {
    const zahlt = f.zahlungspflichtiger_person_id ?? f.zahler_person_id; // der Elternteil zahlt mit seinem eigenen Konto
    const m = await daten.mandatDesPayers(c, { personId: zahlt, vereinId: null, verbandId });
    const b = await daten.personBuergerlich(c, zahlt);
    if (m && m.art === 'core' && b.email) {
      const md = await daten.mandatMitKonto(c, m.id);
      lastschrift.push({ f, m, md }); gewaehlt.push({ id: f.id, zahlungsweise: 'lastschrift', mandatId: m.id });
    } else {
      if (m && !b.email) fehler.push({ forderung: f.referenz, person_id: f.zahler_person_id, grund: 'Keine E-Mail-Adresse für die Vorabankündigung' });
      ueberweisung.push(f); gewaehlt.push({ id: f.id, zahlungsweise: 'ueberweisung', mandatId: null });
    }
  }
  const core = lastschrift.length ? pain008({
    msgId: msg, jetzt: ctx.jetzt, glaeubigerName: gl.kontoinhaber, glaeubigerId: gl.glaeubiger_id, glaeubigerIban: kekEntschluesseln(gl.iban_verschluesselt, kek), einzugAm, art: 'core',
    posten: lastschrift.map(({ f, md }) => ({ endToEnd: f.referenz, betragCent: f.betrag_cent, mandatId: md.referenz, unterschriebenAm: md.unterschrieben, name: md.kontoinhaber, iban: kekEntschluesseln(md.iban_verschluesselt, kek), zweck: f.referenz })),
  }) : null;
  const liste = csv([['Referenz', 'Betrag EUR', 'Fällig'], ...ueberweisung.map((f) => [f.referenz, euro(f.betrag_cent), einzugAm])]);
  return { dateien: { core, b2b: null, ueberweisung_csv: liste }, fehlerliste: fehler, gewaehlt };
}

/**
 * Startet einen Rechnungslauf für alle offenen Personenforderungen des Verbands: CORE-Datei (B2B nur mit bestätigten Mandaten), Überweisungsliste, Fehlerliste.
 * Zwei gleichzeitige Starts: genau einer gewinnt. Die Vorabankündigung muss fristgerecht möglich sein (Frist aus fristFuer).
 */
export const rechnungslaufStarten = (ctx, db, { verband_id, einzug_am, kek }) => inTransaktion(db, async (c) => {
  await recht(ctx, c, verband_id);
  if (!await daten.laufSperre(c, verband_id)) throw konfliktFehler('Für diesen Verband läuft schon ein Rechnungslauf', 'lauf_laeuft');
  const gl = await daten.verbandKonto(c, verband_id);
  if (!gl?.glaeubiger_id) throw fehler(422, 'Gläubiger-ID und Konto des Verbands fehlen', 'glaeubiger_unvollstaendig');
  const vorlauf = await frist(ctx, c, 'vorabankuendigung', verband_id);
  if (einzug_am < plusTage(tagVon(ctx.jetzt), vorlauf.tage ?? 14)) throw fehler(422, `Die Vorabankündigung ist nicht fristgerecht möglich (mindestens ${vorlauf.tage ?? 14} Tage vorher)`, 'vorabankuendigung_zu_spaet');
  const forderungen = await daten.personenforderungenOffen(c, verband_id);
  const { id } = await daten.laufAnlegen(c, { verbandId: verband_id, von: ctx.benutzer.id, einzugAm: einzug_am });
  const r = await dateienBauen(ctx, c, { verbandId: verband_id, einzugAm: einzug_am, forderungen, kek, msg: `RL-${id.slice(0, 8)}` });
  for (const art of ['lastschrift', 'ueberweisung']) {
    const ids = r.gewaehlt.filter((g) => g.zahlungsweise === art);
    for (const g of ids) await daten.forderungenInLauf(c, { ids: [g.id], laufId: id, zahlungsweise: art, mandatId: g.mandatId, faelligAm: einzug_am });
  }
  await daten.laufDateien(c, { id, dateien: r.dateien, fehlerliste: r.fehlerliste });
  return { id, forderungen: forderungen.length, lastschrift: r.gewaehlt.filter((g) => g.zahlungsweise === 'lastschrift').length, fehlerliste: r.fehlerliste, dateien: r.dateien };
});

/** Vor dem Einreichen: Mandate, die inzwischen ungültig sind, schicken ihre Forderungen auf Überweisung; die Datei entsteht neu. */
export const rechnungslaufEinreichen = (ctx, db, { id, kek }) => inTransaktion(db, async (c) => {
  const l = await daten.laufSperren(c, id);
  if (!l) throw nichtGefundenFehler();
  await recht(ctx, c, l.verband_id);
  if (l.status !== 'erstellt') throw konfliktFehler('Der Lauf ist schon eingereicht oder storniert', 'status_unzulaessig');
  let umgestellt = 0;
  for (const f of await daten.laufForderungen(c, id)) {
    if (f.zahlungsweise === 'lastschrift' && !await daten.mandatGueltig(c, f.mandat_id)) { await daten.forderungAufUeberweisung(c, f.id); umgestellt++; }
  }
  let dateien = l.dateien;
  if (umgestellt) {
    const fs = (await daten.laufForderungen(c, id)).map((f) => ({ ...f, referenz: f.referenz, zahler_person_id: f.zahler_person_id, betrag_cent: f.betrag_cent }));
    dateien = (await dateienBauen(ctx, c, { verbandId: l.verband_id, einzugAm: l.einzug_am, forderungen: fs, kek, msg: `RL-${id.slice(0, 8)}-2` })).dateien;
    await daten.laufDateien(c, { id, dateien, fehlerliste: l.fehlerliste });
  }
  await daten.laufStatus(c, { id, status: 'eingereicht', jetzt: ctx.jetzt });
  return { id, status: 'eingereicht', auf_ueberweisung_umgestellt: umgestellt, dateien };
});

/** Ein eingereichter Lauf lässt sich nicht mehr stornieren. */
export const rechnungslaufStornieren = (ctx, db, { id }) => inTransaktion(db, async (c) => {
  const l = await daten.laufSperren(c, id);
  if (!l) throw nichtGefundenFehler();
  await recht(ctx, c, l.verband_id);
  if (l.status !== 'erstellt') throw konfliktFehler('Ein eingereichter Lauf lässt sich nicht stornieren', 'status_unzulaessig');
  await daten.laufFreigeben(c, id);
  await daten.laufStatus(c, { id, status: 'storniert', jetzt: ctx.jetzt });
  return { id, status: 'storniert' };
});

export async function rechnungslaufLesen(ctx, db, { id }) {
  const l = await daten.laufLesen(db, id);
  if (!l) throw nichtGefundenFehler();
  await recht(ctx, db, l.verband_id, 'rechnungslauf:LESEN');
  return l;
}

/** Der Kassierer markiert eine Rücklastschrift einzeln; die Forderung wird wieder offen und geht auf Überweisung. */
export const forderungRuecklastschrift = (ctx, db, { id }) => inTransaktion(db, async (c) => {
  const f = await daten.forderungMitLauf(c, id);
  if (!f?.rechnungslauf_id) throw nichtGefundenFehler();
  await recht(ctx, c, f.empfaenger_verband_id);
  if (f.lauf_status !== 'eingereicht') throw konfliktFehler('Die Forderung gehört nicht zu einem eingereichten Lauf', 'status_unzulaessig');
  await daten.forderungRuecklastschrift(c, id);
  return { id, status: 'offen' };
});

// ---- Zahlungserinnerung (genau eine) und Mahnexport ----
export async function zahlungserinnerungen(ctx, db) {
  let gesendet = 0;
  const fristen = new Map();
  const heute = tagVon(ctx.jetzt);
  for (const f of await daten.zuMahnen(db, { vor: heute })) {
    if (!fristen.has(f.empfaenger_verband_id)) fristen.set(f.empfaenger_verband_id, await frist(ctx, db, 'zahlungserinnerung', f.empfaenger_verband_id));
    const f2 = fristen.get(f.empfaenger_verband_id);
    const grenze = f2.monate ? plusMonate(heute, -f2.monate) : plusTage(heute, -(f2.tage ?? 30));
    if (f.faellig > grenze) continue;
    await inTransaktion(db, async (c) => {
      await daten.gemahnt(c, { id: f.id, tag: heute });
      const b = await daten.personBenutzer(c, f.zahler_person_id);
      if (b) await benachrichtigung.senden(ctx, c, { empfaenger: [{ benutzer_id: b }], art: 'zahlungserinnerung', daten: { referenz: f.referenz, betrag: euro(f.betrag_cent) } });
      gesendet++;
    });
  }
  return { gesendet };
}
export async function mahnungenExportieren(ctx, db, { verband_id }) {
  await recht(ctx, db, verband_id, 'rechnungslauf:LESEN');
  const z = await daten.gemahnteForderungen(db, verband_id);
  return { mahnungen: z, csv: csv([['Referenz', 'Betrag EUR', 'Leistungsdatum', 'Mahnstufe', 'Gemahnt am'], ...z.map((x) => [x.referenz, euro(x.betrag_cent), x.leistungsdatum, x.mahnstufe, x.gemahnt_am])]) };
}

// ---- Mandate: Verfall und Aufbewahrung (Tageslauf) ----
/** 36 Monate ungenutzt: Vorwarnung (mandat_vorwarnung), danach Verfall; die Forderungen gehen auf Überweisung. Abgelaufene Aufbewahrung löscht das Mandat endgültig. */
export async function mandateTageslauf(ctx, db) {
  const heute = tagVon(ctx.jetzt);
  const verfall = await fristFuer(ctx, db, { art: 'mandat_verfall', verband_id: null });
  const warn = await fristFuer(ctx, db, { art: 'mandat_vorwarnung', verband_id: null });
  const r = { gewarnt: 0, verfallen: 0, geloescht: 0 };
  for (const m of await daten.mandateZumVerfall(db)) {
    const seit = tagVon(new Date(m.seit));
    const ende = verfall.einheit === 'monate' ? plusMonate(seit, verfall.wert) : plusTage(seit, verfall.wert);
    const vorwarnTag = warn.einheit === 'monate' ? plusMonate(ende, -warn.wert) : plusTage(ende, -warn.wert);
    await inTransaktion(db, async (c) => {
      if (heute >= ende && m.vorwarnung_am) {
        await daten.mandatWiderrufen(c, { id: m.id, status: 'verfallen', jetzt: ctx.jetzt, bis: plusMonate(heute, 14) });
        await daten.forderungenAufUeberweisung(c, m.id);
        r.verfallen++;
      } else if (heute >= vorwarnTag && !m.vorwarnung_am) {
        await daten.mandatVorwarnung(c, { id: m.id, jetzt: ctx.jetzt });
        const b = m.person_id ? await daten.personBenutzer(c, m.person_id) : null;
        if (b) await benachrichtigung.senden(ctx, c, { empfaenger: [{ benutzer_id: b }], art: 'mandat_laeuft_ab', daten: { bis: ende } });
        r.gewarnt++;
      }
    });
  }
  for (const m of await daten.mandateAbgelaufen(db, heute)) { await daten.mandatLoeschen(db, m.id); r.geloescht++; }
  return r;
}

// ---- FinTS-Anbindung (FR-51, NFR-14): Port mit Test-Double, die PIN wird nie gespeichert ----
const REFERENZ = /FD[0-9A-F]{14}/;
/** Liest Umsätze aus CAMT.053 (Kern): Buchung, Betrag, Verwendungszweck, Bankreferenz, Storno-Kennzeichen. */
export function camtLesen(text) {
  return [...String(text).matchAll(/<Ntry>([\s\S]*?)<\/Ntry>/g)].map(([, n]) => {
    const get = (re) => re.exec(n)?.[1] ?? null;
    const betrag = Math.round(Number(get(/<Amt[^>]*>([\d.]+)<\/Amt>/)) * 100);
    const haben = get(/<CdtDbtInd>(\w+)<\/CdtDbtInd>/) === 'CRDT';
    const rueck = get(/<RvslInd>(\w+)<\/RvslInd>/) === 'true';
    return { bank_referenz: get(/<AcctSvcrRef>([^<]+)<\/AcctSvcrRef>/) ?? get(/<NtryRef>([^<]+)<\/NtryRef>/), betrag_cent: haben ? betrag : -betrag, datum: get(/<BookgDt>\s*<Dt>([^<]+)<\/Dt>/), zweck: get(/<Ustrd>([^<]*)<\/Ustrd>/), ruecklast: rueck };
  });
}

/**
 * Ruft Umsätze über den Port ab (wiederholbar ohne Dubletten über die Bankreferenz), ordnet Eingänge über die Forderungsreferenz zu, erkennt Rücklastschriften;
 * Unzuordenbares kommt in die Klärliste. Recht: fints:ANLEGEN im Verbandskontext.
 */
export const umsaetzeAbrufen = (ctx, db, { verband_id, port, seit = null }) => inTransaktion(db, async (c) => {
  await recht(ctx, c, verband_id, 'fints:ANLEGEN');
  const r = { neu: 0, zugeordnet: 0, ruecklastschriften: 0, klaerung: 0, doppelt: 0 };
  for (const u of await port.holeUmsaetze({ verband_id, seit })) {
    const ref = REFERENZ.exec(String(u.zweck ?? '').toUpperCase())?.[0] ?? null;
    const f = ref ? await daten.forderungZuReferenz(c, ref) : null;
    const ziel = f && f.empfaenger_verband_id === verband_id ? f : null;
    const status = u.ruecklast && ziel ? 'ruecklastschrift' : ziel && u.betrag_cent > 0 ? 'zugeordnet' : 'klaerung';
    const neu = await daten.umsatzAnlegen(c, { verbandId: verband_id, bankReferenz: u.bank_referenz, betragCent: u.betrag_cent, datum: u.datum, zweck: u.zweck, status, forderungId: ziel?.id ?? null });
    if (!neu) { r.doppelt++; continue; }
    r.neu++;
    if (status === 'zugeordnet') { await daten.forderungBezahlt(c, ziel.id); r.zugeordnet++; }
    else if (status === 'ruecklastschrift') { await daten.forderungZurueckgebucht(c, ziel.id); r.ruecklastschriften++; } else r.klaerung++;
  }
  return r;
});
export async function klaerlisteLesen(ctx, db, { verband_id }) {
  await recht(ctx, db, verband_id, 'fints:LESEN');
  return { umsaetze: await daten.klaerliste(db, verband_id) };
}

/** TAN-pflichtige Einreichung: ein Benutzer mit fints:ANLEGEN gibt sie frei; die TAN geht nur an den Port, die PIN speichert niemand. */
export const sepaEinreichen = (ctx, db, { lauf_id, port, tan }) => inTransaktion(db, async (c) => {
  const l = await daten.laufSperren(c, lauf_id);
  if (!l) throw nichtGefundenFehler();
  await recht(ctx, c, l.verband_id, 'fints:ANLEGEN');
  if (!tan) throw fehler(422, 'Die Freigabe braucht eine TAN', 'tan_fehlt');
  if (l.status !== 'erstellt') throw konfliktFehler('Der Lauf ist schon eingereicht oder storniert', 'status_unzulaessig');
  if (l.dateien?.core) await port.einreichen({ datei: l.dateien.core, art: 'core' }, { tan });
  await daten.laufStatus(c, { id: lauf_id, status: 'eingereicht', jetzt: ctx.jetzt });
  return { id: lauf_id, status: 'eingereicht' };
});

// ---- Eltern zahlen für ihr Kind (Story 10.2) ----
/** Ein Elternteil mit wirksamem Zugriff übernimmt die offenen Forderungen seines Kindes: sie werden mit seinem Konto eingezogen. */
export const elternZahlungUebernehmen = (ctx, db, { person_id }) => inTransaktion(db, async (c) => {
  if (ctx.rechte.geraet || !ctx.benutzer?.person_id) throw nichtGefundenFehler();
  if (!await daten.benutzerHatZugriff(c, { benutzerId: ctx.benutzer.id, personId: person_id })) throw nichtGefundenFehler();
  return { forderungen: await daten.zahlungspflichtigeSetzen(c, { zahlerPersonId: person_id, zahlungspflichtigerId: ctx.benutzer.person_id }) };
});

/**
 * Tageslauf: Endet der Zugriff des zahlenden Elternteils (das Kind wird 18 und der Zugriff ruht), gehen die offenen Forderungen auf Überweisung,
 * und Elternteil und Kind werden benachrichtigt.
 */
export async function elternZahlungenPruefen(ctx, db) {
  let beendet = 0;
  for (const f of await daten.elternForderungen(db)) {
    await inTransaktion(db, async (c) => {
      const elternBenutzer = await daten.personBenutzer(c, f.zahlungspflichtiger_person_id);
      if (elternBenutzer && await daten.benutzerHatZugriff(c, { benutzerId: elternBenutzer, personId: f.zahler_person_id })) return;
      await daten.elternZahlungEnde(c, f.id);
      const kind = await daten.personBenutzer(c, f.zahler_person_id);
      const empf = [elternBenutzer, kind].filter(Boolean).map((benutzer_id) => ({ benutzer_id }));
      if (empf.length) await benachrichtigung.senden(ctx, c, { empfaenger: empf, art: 'eltern_zahlung_beendet', daten: {} });
      beendet++;
    });
  }
  return { beendet };
}
