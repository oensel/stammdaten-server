// Konten, Mandate und Zahlungsweise (Epic 10, Stories 10.1 bis 10.4). Bankdaten verlassen das Modul nie im Klartext außer in der SEPA-Datei.
import { inTransaktion } from '../../db.js';
import { ungueltigFehler, konfliktFehler, fehler, nichtGefundenFehler } from '../../errors.js';
import { hmacHex, kekEntschluesseln, kekVerschluesseln, neuesToken, sha256 } from '../../passwords.js';
import * as audit from '../audit/dienst.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import { darf, ladeZiel, rollentraeger } from '../rechte/dienst.js';
import * as daten from './daten.js';

const VERSTOSS = {
  konten_je_inhaber_uq: [409, 'Dieses Konto ist für den Inhaber schon hinterlegt', 'konto_vorhanden'],
  mandat_aktiv_uq: [409, 'Für dieses Konto und diesen Gläubiger gibt es schon ein aktives Mandat', 'mandat_vorhanden'],
  mandat_glaeubiger_unbekannt: [422, 'Der Gläubiger hat keine Gläubiger-ID hinterlegt', 'glaeubiger_unvollstaendig'],
};
async function schreibe(db, fn) {
  try {
    return await inTransaktion(db, fn);
  } catch (e) {
    const v = Object.hasOwn(VERSTOSS, e.constraint ?? '') && VERSTOSS[e.constraint];
    throw v ? fehler(...v) : e;
  }
}
const tagVon = (d) => d.toISOString().slice(0, 10);
export const MANDATSTEXT = { version: 'v1', text: 'Ich ermächtige den Zahlungsempfänger, Zahlungen von meinem Konto mittels Lastschrift einzuziehen, und weise mein Kreditinstitut an, die gezogenen Lastschriften einzulösen. Hinweis: Ich kann innerhalb von acht Wochen, beginnend mit dem Belastungsdatum, die Erstattung des belasteten Betrages verlangen.' };

// ---- Konten (FR-52, NFR-13) ----
/** IBAN normalisiert und nach ISO 7064 (mod 97) geprüft. */
export function ibanNormalisieren(iban) {
  const s = String(iban ?? '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) throw fehler(422, 'Die IBAN ist ungültig', 'iban_ungueltig');
  const zahlen = `${s.slice(4)}${s.slice(0, 4)}`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0; for (const z of zahlen) rest = (rest * 10 + Number(z)) % 97;
  if (rest !== 1) throw fehler(422, 'Die IBAN ist ungültig', 'iban_ungueltig');
  return s;
}
export const ibanMaske = (iban) => `${iban.slice(0, 4)} **** **** **** ${iban.slice(-4)}`;

/** Wer darf über ein Konto verfügen? Die Person über ihr eigenes, der Verein mit zahlungsweise:AENDERN, der Verband mit rechnungslauf:ANLEGEN. */
async function inhaberPruefen(ctx, db, k) {
  if (ctx.rechte.geraet) throw nichtGefundenFehler();
  if (k.person_id) { if (!ctx.benutzer.person_id || ctx.benutzer.person_id !== k.person_id) throw nichtGefundenFehler(); return; }
  if (k.verein_id) { if (!darf(ctx, 'zahlungsweise:AENDERN', await ladeZiel(ctx, db, { vereine: [k.verein_id] }))) throw nichtGefundenFehler(); return; }
  if (ctx.kontext?.art !== 'verband' || !darf(ctx, 'rechnungslauf:ANLEGEN', await ladeZiel(ctx, db, { verbaende: [k.verband_id] }))) throw nichtGefundenFehler();
}

export const kontoAnlegen = (ctx, db, { inhaber, verein_id = null, verband_id = null, kontoinhaber, iban, bic = null, kek }) => schreibe(db, async (c) => {
  const k = inhaber === 'person' ? { person_id: ctx.benutzer.person_id } : inhaber === 'verein' ? { verein_id } : { verband_id };
  if (inhaber === 'person' && !k.person_id) throw fehler(422, 'Zum Benutzer gehört keine Person', 'keine_person');
  await inhaberPruefen(ctx, c, k);
  const norm = ibanNormalisieren(iban);
  const { id } = await daten.kontoAnlegen(c, {
    personId: k.person_id ?? null, vereinId: k.verein_id ?? null, verbandId: k.verband_id ?? null, kontoinhaber, ibanEnc: kekVerschluesseln(norm, kek), ibanHash: hmacHex(norm, kek), maske: ibanMaske(norm), bic,
  });
  return daten.kontoLesen(c, id);
});

export async function kontenLesen(ctx, db) {
  if (ctx.rechte.geraet) throw nichtGefundenFehler();
  const verein = ctx.kontext?.art === 'verein' && darf(ctx, 'zahlungsweise:AENDERN', await ladeZiel(ctx, db, { vereine: [ctx.kontext.id] })) ? ctx.kontext.id : null;
  const verband = ctx.kontext?.art === 'verband' && darf(ctx, 'rechnungslauf:ANLEGEN', await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] })) ? ctx.kontext.id : null;
  return { konten: await daten.kontenVon(db, { personId: ctx.benutzer?.person_id ?? null, vereinId: verein, verbandId: verband }) };
}

/** Ein Konto mit aktivem Mandat lässt sich nicht löschen. */
export const kontoLoeschen = (ctx, db, { id }) => schreibe(db, async (c) => {
  const k = await daten.kontoSperren(c, id);
  if (!k) throw nichtGefundenFehler();
  await inhaberPruefen(ctx, c, k);
  if (await daten.aktiveMandateZuKonto(c, id)) throw konfliktFehler('Das Konto hat ein aktives Mandat', 'konto_mit_mandat');
  await daten.kontoLoeschen(c, { id, jetzt: ctx.jetzt });
  return { id, geloescht: true };
});

/** Notfallzugriff: nur der Super-Admin, mit Grund und Audit; der einzige Weg zur Klartext-IBAN außer der SEPA-Datei. */
export const notfallzugriff = (ctx, db, { id, grund, kek }) => schreibe(db, async (c) => {
  if (!ctx.rechte.super_admin || ctx.rechte.geraet) throw nichtGefundenFehler();
  const k = await daten.kontoIban(c, id);
  if (!k) throw nichtGefundenFehler();
  await audit.schreiben(ctx, c, { aktion: 'bankdaten_notfallzugriff', objekt_art: 'konto', objekt_id: id, grund });
  return { kontoinhaber: k.kontoinhaber, iban: kekEntschluesseln(k.iban_verschluesselt, kek), bic: k.bic };
});

// ---- Mandate (FR-53) ----
const referenz = () => `M${sha256(neuesToken()).slice(0, 18).toUpperCase()}`;
const volljaehrig = (geb, tag) => !!geb && `${Number(geb.slice(0, 4)) + 18}${geb.slice(4)}` <= tag;

/**
 * Online-Mandat für einen Gläubiger (Verband oder Verein): ausdrücklich gesetztes Häkchen, Textversion und Zeitpunkt; nur Volljährige für das eigene Konto.
 * B2B nur für Vereinskonten, bis zur Bankbestätigung gehen die Forderungen auf Überweisung. Höchstens ein aktives Mandat je Konto und Gläubiger.
 */
export const mandatErteilen = (ctx, db, { konto_id, glaeubiger_verband_id = null, glaeubiger_verein_id = null, art = 'core', haekchen, quelle = 'online' }) => schreibe(db, async (c) => {
  if (!glaeubiger_verband_id === !glaeubiger_verein_id) throw ungueltigFehler('Genau einen Gläubiger angeben: Verband oder Verein');
  const k = await daten.kontoSperren(c, konto_id);
  if (!k) throw nichtGefundenFehler();
  await inhaberPruefen(ctx, c, k);
  if (quelle === 'online' && haekchen !== true) throw fehler(422, 'Die Zustimmung muss ausdrücklich erteilt werden', 'zustimmung_fehlt');
  if (k.person_id && !volljaehrig((await daten.personBuergerlich(c, k.person_id)).g, tagVon(ctx.jetzt))) throw fehler(422, 'Nur Volljährige erteilen Mandate für ihr eigenes Konto', 'minderjaehrig');
  if (art === 'b2b' && !k.verein_id) throw fehler(422, 'B2B-Mandate gibt es nur für Vereinskonten', 'b2b_nur_vereine');
  const status = art === 'b2b' ? 'bankbestaetigung_ausstehend' : 'aktiv';
  const { id } = await daten.mandatAnlegen(c, {
    kontoId: konto_id, verbandId: glaeubiger_verband_id, vereinId: glaeubiger_verein_id, referenz: referenz(), art, status, quelle, textVersion: MANDATSTEXT.version, textVolltext: MANDATSTEXT.text,
    haekchen: quelle === 'online' ? true : null, von: ctx.benutzer.id, jetzt: ctx.jetzt,
  });
  // Bestätigung mit vollem Text; bei B2B zusätzlich der Hinweis für die Bank (das PDF erzeugt der Versand aus diesem Text)
  await benachrichtigung.senden(ctx, c, { empfaenger: [{ benutzer_id: ctx.benutzer.id }], art: art === 'b2b' ? 'mandat_b2b' : 'mandat_erteilt', daten: { referenz: (await daten.mandatLesen(c, id)).referenz } });
  return sicht(await daten.mandatLesen(c, id));
});

const sicht = (m) => ({ id: m.id, referenz: m.referenz, art: m.art, status: m.status, quelle: m.quelle, glaeubiger_verband_id: m.glaeubiger_verband_id, glaeubiger_verein_id: m.glaeubiger_verein_id,
  erteilt_am: m.erteilt_am, widerrufen_am: m.widerrufen_am, text_version: m.text_version, konto: { id: m.konto_id, iban: m.iban_maske, kontoinhaber: m.kontoinhaber } });

const monate = (d, n) => { const x = new Date(d); x.setUTCMonth(x.getUTCMonth() + n); return tagVon(x); };

/** Widerruf: Forderungen außerhalb eingereichter Läufe gehen auf Überweisung; das Mandat wird 14 Monate aufbewahrt (NFR-11). */
export const mandatWiderrufen = (ctx, db, { id }) => schreibe(db, async (c) => {
  const m = await daten.mandatSperren(c, id);
  if (!m) throw nichtGefundenFehler();
  await inhaberPruefen(ctx, c, { person_id: m.konto_person_id, verein_id: m.konto_verein_id, verband_id: m.konto_verband_id });
  if (!['aktiv', 'bankbestaetigung_ausstehend'].includes(m.status)) throw konfliktFehler('Das Mandat ist nicht mehr aktiv', 'status_unzulaessig');
  await daten.mandatWiderrufen(c, { id, status: 'widerrufen', jetzt: ctx.jetzt, bis: monate(ctx.jetzt, 14) });
  const umgestellt = await daten.forderungenAufUeberweisung(c, id);
  return { ...sicht(await daten.mandatLesen(c, id)), forderungen_auf_ueberweisung: umgestellt };
});

/** Bankbestätigung eines B2B-Mandats (durch den Gläubiger-Kassierer). */
export const bankBestaetigen = (ctx, db, { id }) => schreibe(db, async (c) => {
  const m = await daten.mandatSperren(c, id);
  if (!m?.glaeubiger_verband_id || ctx.kontext?.art !== 'verband' || ctx.kontext.id !== m.glaeubiger_verband_id) throw nichtGefundenFehler();
  if (!darf(ctx, 'rechnungslauf:ANLEGEN', await ladeZiel(ctx, c, { verbaende: [m.glaeubiger_verband_id] }))) throw nichtGefundenFehler();
  if (m.status !== 'bankbestaetigung_ausstehend') throw konfliktFehler('Es wartet keine Bankbestätigung', 'status_unzulaessig');
  await daten.mandatBankbestaetigt(c, id);
  return sicht(await daten.mandatLesen(c, id));
});

// ---- Sichtbarkeit (FR-54, FR-55) ----
/** Kontoinhaber sehen eigene Konten und Mandate, Kassierer eines Gläubigers nur Mandate mit ihrem Gläubiger samt Konto (maskiert); alle anderen erhalten 404. */
export async function mandateLesen(ctx, db) {
  if (ctx.rechte.geraet) throw nichtGefundenFehler();
  let verband = null; let verein = null;
  if (ctx.kontext?.art === 'verband' && darf(ctx, 'mandate:LESEN', await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] }))) verband = ctx.kontext.id;
  if (ctx.kontext?.art === 'verein' && darf(ctx, 'mandate:LESEN', await ladeZiel(ctx, db, { vereine: [ctx.kontext.id] }))) verein = ctx.kontext.id;
  return { mandate: (await daten.mandateSichtbar(db, { personId: ctx.benutzer?.person_id ?? null, glaeubigerVerbandId: verband, glaeubigerVereinId: verein })).map(sicht) };
}
export async function mandatLesen(ctx, db, { id }) {
  const m = await daten.mandatLesen(db, id);
  const sichtbar = (await mandateLesen(ctx, db)).mandate.some((x) => x.id === id);
  if (!m || !sichtbar) throw nichtGefundenFehler();
  return sicht(m);
}

/** Dojo Master Pro (Scope zahlungen:mandate): nur Mandate mit dem eigenen Verein als Gläubiger; Rückmeldung der Nutzung. */
export async function vereinsmandate(ctx, db, { verein_id }) {
  if (!ctx.rechte.app_scopes.includes('zahlungen:mandate') || ctx.rechte.geraet) throw nichtGefundenFehler();
  if (!darf(ctx, 'mandate:LESEN', await ladeZiel(ctx, db, { vereine: [verein_id] }))) throw nichtGefundenFehler();
  return { mandate: (await daten.mandateSichtbar(db, { personId: null, glaeubigerVerbandId: null, glaeubigerVereinId: verein_id })).map(sicht) };
}
export const mandatNutzungMelden = (ctx, db, { id }) => schreibe(db, async (c) => {
  const m = await daten.mandatSperren(c, id);
  if (!ctx.rechte.app_scopes.includes('zahlungen:mandate') || !m?.glaeubiger_verein_id) throw nichtGefundenFehler();
  if (!darf(ctx, 'mandate:LESEN', await ladeZiel(ctx, c, { vereine: [m.glaeubiger_verein_id] }))) throw nichtGefundenFehler();
  await daten.mandatGenutzt(c, { id, jetzt: ctx.jetzt });
  return { id, zuletzt_genutzt_am: ctx.jetzt };
});

// ---- Zahlungsweise (FR-47, Story 10.4) ----
const naechsterMonatserster = (jetzt) => { const d = new Date(Date.UTC(jetzt.getUTCFullYear(), jetzt.getUTCMonth() + 1, 1)); return tagVon(d); };
async function landesverbandVon(db, vereinId) {
  const oben = (await daten.landesverbandVon(db, vereinId)).filter((v) => v.tiefe >= 1);
  return oben[2]?.vorfahr_id ?? null;
}

/** Wechsel ab dem nächsten Monatsersten; Lastschrift nur mit aktivem Mandat des Vereins an den Landesverband; der Landesverband wird informiert. */
export const zahlungsweiseWechseln = (ctx, db, { verein_id, art }) => schreibe(db, async (c) => {
  if (ctx.rechte.geraet || !darf(ctx, 'zahlungsweise:AENDERN', await ladeZiel(ctx, c, { vereine: [verein_id] }))) throw nichtGefundenFehler();
  const lv = await landesverbandVon(c, verein_id);
  if (!lv) throw nichtGefundenFehler();
  let mandatId = null;
  if (art === 'lastschrift') {
    if (!await daten.glaeubigerLesen(c, lv)) throw fehler(422, 'Der Landesverband hat keine Gläubiger-ID hinterlegt', 'glaeubiger_unvollstaendig');
    const m = await daten.mandatDesPayers(c, { personId: null, vereinId: verein_id, verbandId: lv });
    if (!m) throw fehler(422, 'Für Lastschrift fehlt ein aktives Mandat an den Landesverband', 'mandat_fehlt');
    mandatId = m.id;
  }
  const ab = naechsterMonatserster(ctx.jetzt);
  await daten.zahlungsweiseSetzen(c, { vereinId: verein_id, verbandId: lv, art, mandatId, gueltigAb: ab, von: ctx.benutzer.id, grund: null });
  const empf = (await rollentraeger(ctx, c, { verband_ids: [lv], rolle: 'verbandskassierer' })).map((r) => ({ benutzer_id: r.benutzer_id }));
  if (empf.length) await benachrichtigung.senden(ctx, c, { empfaenger: empf, art: 'zahlungsweise_gewechselt', daten: { art, ab } });
  return { verein_id, verband_id: lv, art, gueltig_ab: ab };
});

export async function zahlungsweiseLesen(ctx, db, { verein_id }) {
  if (ctx.rechte.geraet || !darf(ctx, 'zahlungsweise:LESEN', await ladeZiel(ctx, db, { vereine: [verein_id] }))) throw nichtGefundenFehler();
  const lv = await landesverbandVon(db, verein_id);
  return { verband_id: lv, aktuell: await zahlungsweiseFuer(db, { vereinId: verein_id, verbandId: lv, monat: tagVon(ctx.jetzt) }), verlauf: lv ? await daten.zahlungsweisenLesen(db, { vereinId: verein_id, verbandId: lv }) : [] };
}

/** Maßgeblich ist der Eintrag mit dem spätesten gueltig_ab bis zum Monat; ohne Eintrag oder ohne gültiges Mandat gilt Überweisung. */
export async function zahlungsweiseFuer(db, { vereinId, verbandId, monat }) {
  if (!verbandId) return { art: 'ueberweisung', mandat_id: null };
  const z = await daten.zahlungsweiseGueltig(db, { vereinId, verbandId, monat });
  if (!z || z.art === 'ueberweisung') return { art: 'ueberweisung', mandat_id: null };
  const m = await daten.mandatDesPayers(db, { personId: null, vereinId, verbandId });
  return m ? { art: 'lastschrift', mandat_id: m.id } : { art: 'ueberweisung', mandat_id: null };
}

/** Der Landesverband legt Gläubiger-ID und Konto fest; ohne beides ist er unvollständig (jeder Landesverband muss Lastschrift anbieten). */
export const glaeubigerFestlegen = (ctx, db, { verband_id, glaeubiger_id, konto_id }) => schreibe(db, async (c) => {
  if (ctx.kontext?.art !== 'verband' || ctx.kontext.id !== verband_id || !darf(ctx, 'rechnungslauf:ANLEGEN', await ladeZiel(ctx, c, { verbaende: [verband_id] }))) throw nichtGefundenFehler();
  const k = await daten.kontoLesen(c, konto_id);
  if (!k || k.verband_id !== verband_id) throw fehler(422, 'Das Konto gehört nicht dem Verband', 'konto_ungueltig');
  await daten.glaeubigerSetzen(c, { verbandId: verband_id, glaeubigerId: glaeubiger_id, kontoId: konto_id });
  return { verband_id, glaeubiger_id, konto_id, vollstaendig: true };
});
export async function glaeubigerStatus(ctx, db, { verband_id }) {
  if (!darf(ctx, 'rechnungslauf:LESEN', await ladeZiel(ctx, db, { verbaende: [verband_id] }))) throw nichtGefundenFehler();
  const g = await daten.glaeubigerLesen(db, verband_id);
  return { verband_id, vollstaendig: !!(g?.glaeubiger_id && g.konto_id), glaeubiger_id: g?.glaeubiger_id ?? null };
}

// ---- Finanz-Migration (FR-73, Story 10.8): wiederholbar ohne Doppeleinträge ----
/**
 * Übernimmt bisherige Preise als DJB-Gebührenregeln, Konten samt Mandaten (Mandatsreferenzen bleiben, IBANs werden verschlüsselt) und die Zahlungsweise
 * jedes Vereins als ersten Eintrag. Nur der Super-Admin; ein zweiter Lauf mit denselben Daten ändert nichts.
 */
export const finanzMigration = (ctx, db, { preise = [], konten = [], zahlungsweisen = [], kek }) => schreibe(db, async (c) => {
  if (!ctx.rechte.super_admin || ctx.rechte.geraet) throw nichtGefundenFehler();
  const djb = await daten.dachverband(c);
  const bericht = { regeln: 0, konten: 0, mandate: 0, zahlungsweisen: 0 };
  for (const p of preise) {
    if (await daten.regelFallsNeu(c, { art: p.art, verbandId: djb, preisCent: p.preis_cent, modul: p.modul ?? null, zielStufe: p.ziel_stufe ?? null, zahler: p.zahler ?? null, empfaenger: p.empfaenger ?? null, gueltigAb: p.gueltig_ab })) bericht.regeln++;
  }
  for (const k of konten) {
    const norm = ibanNormalisieren(k.iban);
    const hash = hmacHex(norm, kek);
    const personId = k.person_id ?? null; const vereinId = k.verein_id ?? null;
    let konto = await daten.kontoZuHash(c, { personId, vereinId, ibanHash: hash });
    if (!konto) {
      konto = await daten.kontoAnlegen(c, { personId, vereinId, verbandId: null, kontoinhaber: k.kontoinhaber, ibanEnc: kekVerschluesseln(norm, kek), ibanHash: hash, maske: ibanMaske(norm), bic: k.bic ?? null });
      bericht.konten++;
    }
    for (const m of k.mandate ?? []) {
      if (await daten.mandatMigrieren(c, { kontoId: konto.id, verbandId: m.glaeubiger_verband_id ?? null, vereinId: m.glaeubiger_verein_id ?? null, referenz: m.referenz, art: m.art ?? 'core', erteiltAm: m.erteilt_am ?? ctx.jetzt })) bericht.mandate++;
    }
  }
  for (const z of zahlungsweisen) {
    const mandat = z.mandat_referenz ? await daten.mandatNachReferenz(c, z.mandat_referenz) : null;
    if (z.art === 'lastschrift' && !mandat) throw fehler(422, `Für die Lastschrift von Verein ${z.verein_id} fehlt das Mandat ${z.mandat_referenz}`, 'mandat_fehlt');
    if (await daten.zahlungsweiseErste(c, { vereinId: z.verein_id, verbandId: z.verband_id, art: z.art, mandatId: mandat?.id ?? null, gueltigAb: z.gueltig_ab })) bericht.zahlungsweisen++;
  }
  return bericht;
});
