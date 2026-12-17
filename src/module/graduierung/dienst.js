import { inTransaktion, verlangeTransaktion } from '../../db.js';
import { konfliktFehler, fehler, nichtGefundenFehler } from '../../errors.js';
import * as audit from '../audit/dienst.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import { forderungenKorrigieren, forderungErzeugen } from '../finanzen/dienst.js';
import { pflichtlehrgaengeFehlen } from '../lehrgaenge/dienst.js';
import { darf, konsolenCtx, ladeZiel } from '../rechte/dienst.js';
import * as daten from './daten.js';

const tagVon = (d) => d.toISOString().slice(0, 10);
/** Rang: 9. Kyu = 1 … 1. Kyu = 9, 1. Dan = 10 … 10. Dan = 19 (wie die Datenfilter). */
export const rang = (art, stufe) => (art === 'kyu' ? 10 - stufe : 9 + stufe);
const pruefeStufe = (art, stufe) => {
  if (art === 'kyu' ? stufe < 1 || stufe > 9 : stufe < 1 || stufe > 10) throw fehler(422, 'Die Stufe passt nicht zur Gradart', 'stufe_ungueltig');
};

/**
 * Eine Graduierung existiert je Person, Gradart und Stufe genau einmal, gleich aus welcher Quelle (FR-82): Gleicher Schlüssel und gleiches Datum ergänzt die Quelle,
 * abweichendes Datum landet auf der Konfliktliste des Landesverbands und überschreibt nichts. In der Transaktion des Aufrufers.
 * Gibt { ergebnis: 'angelegt'|'ergaenzt'|'konflikt', graduierung } zurück.
 */
export async function erfassen(ctx, db, { person_id, mitglied_id, verein_id, art, stufe, datum, urkunden_nr = null, pruefer = null, ort = null, quelle, pruefung_id = null, automatisch = false }) {
  verlangeTransaktion(db, 'graduierung.erfassen');
  pruefeStufe(art, stufe);
  const alt = await daten.gradMitSchluessel(db, { personId: person_id, art, stufe });
  if (!alt) {
    const nr = urkunden_nr ?? (automatisch ? null : `${art === 'kyu' ? 'KYU' : 'DAN'}-${await daten.naechsteUrkunde(db, art)}`);
    const { id } = await daten.gradAnlegen(db, { personId: person_id, vereinId: verein_id, mitgliedId: mitglied_id, art, stufe, datum, urkundenNr: nr, pruefer, ort, quelle, automatisch, pruefungId: pruefung_id, von: ctx.benutzer?.id ?? null });
    await daten.quelleErgaenzen(db, { id, quelle, datum });
    return { ergebnis: 'angelegt', graduierung: await daten.gradLesen(db, id) };
  }
  if (alt.datum === datum) {
    await daten.quelleErgaenzen(db, { id: alt.id, quelle, datum });
    return { ergebnis: 'ergaenzt', graduierung: await daten.gradLesen(db, alt.id) };
  }
  await daten.konfliktAnlegen(db, { graduierungId: alt.id, personId: person_id, vereinId: verein_id ?? alt.verein_id, art, stufe, quelle, datumNeu: datum, jetzt: ctx.jetzt });
  return { ergebnis: 'konflikt', graduierung: alt };
}

/** 9. Kyu bei der Anlage einer Person (E76): ohne Prüfung und ohne Forderung, in der Transaktion der Anlage. */
export const neunterKyu = (ctx, db, { person_id, mitglied_id, verein_id, datum }) =>
  erfassen(ctx, db, { person_id, mitglied_id, verein_id, art: 'kyu', stufe: 9, datum, quelle: 'automatisch', automatisch: true });

/** Nacherfassung alter Urkunden durch Admins (Rechte prüft das Modul personen, das Person und Mitgliedschaft kennt). */
export async function nacherfassen(ctx, db, { person_id, mitglied_id, verein_id, art, stufe, datum, urkunden_nr = null, pruefer = null, ort = null }) {
  if (datum > tagVon(ctx.jetzt)) throw fehler(422, 'Das Datum liegt in der Zukunft', 'datum_ungueltig');
  return inTransaktion(db, async (c) => {
    const r = await erfassen(ctx, c, { person_id, mitglied_id, verein_id, art, stufe, datum, urkunden_nr, pruefer, ort, quelle: 'admin' });
    if (r.ergebnis !== 'konflikt') await audit.schreiben(ctx, c, { aktion: 'lv_direktaenderung', objekt_art: 'graduierung', objekt_id: r.graduierung.id, neu: r.graduierung });
    return r;
  });
}

export const graduierungenVon = (_ctx, db, { person_id }) => daten.gradeVon(db, person_id);

// ---- Konfliktliste des Landesverbands ----
async function konfliktRecht(ctx, db, recht) {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  if (!darf(ctx, recht, await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] }))) throw nichtGefundenFehler();
}
/** Höchster Grad je Person als Map person_id → { art, stufe, datum } (Aufrufer hat die Personen geprüft). */
export const hoechsteGrade = async (_ctx, db, { person_ids }) => new Map((await daten.hoechsteGrade(db, person_ids)).map(({ person_id, ...g }) => [person_id, g]));

export async function konflikteLesen(ctx, db, { status = 'offen' }) {
  await konfliktRecht(ctx, db, 'graduierung:LESEN');
  return { konflikte: await daten.konflikteImGebiet(db, { verbandId: ctx.kontext.id, status }) };
}
/** Der Landesverband entscheidet: bestehendes Datum behalten oder das neue übernehmen (auditiert). */
export const konfliktEntscheiden = (ctx, db, { id, entscheidung }) => inTransaktion(db, async (c) => {
  await konfliktRecht(ctx, c, 'graduierung:ANLEGEN');
  const k = await daten.konfliktSperren(c, id);
  if (!k || !await daten.verbandImPfad(c, { verbandId: ctx.kontext.id, vereinId: k.verein_id })) throw nichtGefundenFehler();
  if (k.status !== 'offen') throw konfliktFehler('Der Fall ist schon entschieden', 'status_unzulaessig');
  const alt = await daten.gradLesen(c, k.graduierung_id);
  if (entscheidung === 'uebernehmen') {
    await daten.datumSetzen(c, { id: k.graduierung_id, datum: k.datum_neu, von: ctx.benutzer.id });
    await daten.quelleErgaenzen(c, { id: k.graduierung_id, quelle: k.quelle, datum: k.datum_neu });
  }
  await daten.konfliktEntscheiden(c, { id, status: entscheidung === 'uebernehmen' ? 'uebernommen' : 'bestehend_behalten', jetzt: ctx.jetzt, von: ctx.benutzer.id });
  await audit.schreiben(ctx, c, { aktion: 'lv_direktaenderung', objekt_art: 'graduierung', objekt_id: k.graduierung_id, alt, neu: await daten.gradLesen(c, k.graduierung_id), grund: `Konflikt: ${entscheidung}` });
  return { id, status: entscheidung === 'uebernehmen' ? 'uebernommen' : 'bestehend_behalten' };
});

// ---- Zusammenführen (Story 3.11): vor dem Umhängen der Mitgliedschaften ----
/**
 * Die führende Person behält ihre Graduierungen; gleiche Schlüssel werden zusammengeführt (Quellen ergänzt, die führende Zeile gilt), die übrigen wandern.
 * Ein automatischer 9. Kyu entfällt ohne Konflikt, sobald die andere Seite einen höheren Grad hat.
 */
export async function zusammenfuehren(ctx, db, { fuehrend, dublette }) {
  verlangeTransaktion(db, 'graduierung.zusammenfuehren');
  const von = ctx.benutzer?.id ?? null;
  const f = await daten.aktiveVon(db, fuehrend);
  const d = await daten.aktiveVon(db, dublette);
  const hoechster = (zeilen) => Math.max(0, ...zeilen.filter((g) => !g.automatisch).map((g) => rang(g.art, g.stufe)));
  const entfaellt = new Set();
  for (const [eigene, andere] of [[f, d], [d, f]]) {
    for (const g of eigene.filter((x) => x.automatisch)) if (hoechster(andere) > rang(g.art, g.stufe) || hoechster(eigene) > rang(g.art, g.stufe)) entfaellt.add(g.id);
  }
  for (const g of [...f, ...d].filter((x) => entfaellt.has(x.id))) await daten.gradLoeschen(db, { id: g.id, jetzt: ctx.jetzt, von });
  let zusammengefuehrt = 0; let umgehaengt = 0;
  for (const g of d.filter((x) => !entfaellt.has(x.id))) {
    const gleich = f.find((x) => !entfaellt.has(x.id) && x.art === g.art && x.stufe === g.stufe);
    if (gleich) {
      await daten.quellenUebernehmen(db, { von: g.id, nach: gleich.id });
      await daten.gradLoeschen(db, { id: g.id, jetzt: ctx.jetzt, von });
      zusammengefuehrt++;
    } else {
      await daten.gradUmhaengen(db, { id: g.id, nach: fuehrend, von });
      umgehaengt++;
    }
  }
  return { zusammengefuehrt, umgehaengt, automatisch_entfallen: entfaellt.size };
}

// ---- Prüfungsordnungen (FR-35, FR-74) ----
const ORDNUNG_VERSTOSS = {
  pruefungsordnung_ueberlappt: [409, 'Der Gültigkeitszeitraum überschneidet sich mit einer anderen Ordnung derselben Gradart', 'ordnung_ueberlappt'],
  anrechnung_unzulaessig: [422, 'Anrechnung nur zwischen Ordnungen und für denselben Grad', 'anrechnung_unzulaessig'],
  pruefungsordnung_paket_uq: [409, 'Dieses Programmpaket ist schon übernommen', 'paket_vorhanden'],
};
async function schreibeO(db, fn) {
  try {
    return await inTransaktion(db, fn);
  } catch (e) {
    const v = Object.hasOwn(ORDNUNG_VERSTOSS, e.constraint ?? '') && ORDNUNG_VERSTOSS[e.constraint];
    throw v ? fehler(...v) : e;
  }
}
const vortag = (tag) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - 1); return tagVon(d); };
async function nurDjb(ctx, db, recht) {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet || !darf(ctx, recht, { global: true })) throw nichtGefundenFehler();
}

/** Lesbar für jeden angemeldeten Benutzer: Ordnungen sind keine personenbezogenen Daten. */
export async function ordnungenLesen(_ctx, db) {
  return { pruefungsordnungen: await daten.ordnungenLesen(db) };
}
export async function ordnungLesen(_ctx, db, { id }) {
  const o = await daten.ordnungLesen(db, id);
  if (!o) throw nichtGefundenFehler();
  return { ...o, module: await daten.moduleDerOrdnung(db, id), voraussetzungen: await daten.voraussetzungenDerOrdnung(db, id) };
}

/**
 * Legt eine Ordnung mit Graden, Modulen und Voraussetzungen an. Eine noch offene frühere Ordnung der Gradart endet am Vortag; gleiche Module
 * werden automatisch angerechnet, bestandene Module verfallen nie. `grade`: [{ ziel_stufe, wartezeit_monate, mindestalter_jahre, lehrgaenge, module: [{ schluessel, name, pflicht, sortierung }] }]
 */
async function ordnungErzeugen(ctx, c, { name, art, gueltig_ab, grade, quelle = 'manuell', paket_version = null }) {
  const vorgaenger = await daten.offenerVorgaenger(c, { art, ab: gueltig_ab });
  if (vorgaenger) await daten.ordnungSchliessen(c, { id: vorgaenger.id, bis: vortag(gueltig_ab) });
  const { id } = await daten.ordnungAnlegen(c, { name, art, gueltigAb: gueltig_ab, quelle, paketVersion: paket_version, von: ctx.benutzer?.id ?? null });
  for (const g of grade) {
    await daten.voraussetzungSetzen(c, { ordnungId: id, zielArt: art, zielStufe: g.ziel_stufe, wartezeitMonate: g.wartezeit_monate ?? null, mindestalterJahre: g.mindestalter_jahre ?? null, quelle });
    for (const l of g.lehrgaenge ?? []) await daten.lehrgangVoraussetzungSetzen(c, { ordnungId: id, zielArt: art, zielStufe: g.ziel_stufe, lehrgangstyp: l.lehrgangstyp, hoechstensMonateAlt: l.hoechstens_monate_alt ?? null });
    let n = 0;
    for (const m of g.module ?? []) {
      n += 1;
      await daten.modulAnlegen(c, { ordnungId: id, zielArt: art, zielStufe: g.ziel_stufe, schluessel: m.schluessel, name: m.name, pflicht: m.pflicht ?? true, sortierung: m.sortierung ?? n * 10 });
    }
  }
  if (vorgaenger) await daten.gleicheModuleAlsAnrechnung(c, { vorgaengerId: vorgaenger.id, neueId: id });
  return id;
}

const pruefeGrade = (art, grade) => {
  const max = art === 'kyu' ? 9 : 10;
  const stufen = grade.map((g) => g.ziel_stufe);
  if (new Set(stufen).size !== stufen.length || stufen.some((s) => s < 1 || s > max)) throw fehler(422, 'Die Grade der Ordnung sind nicht eindeutig oder ungültig', 'grade_ungueltig');
  for (const g of grade) if (new Set((g.module ?? []).map((m) => m.schluessel)).size !== (g.module ?? []).length) throw fehler(422, 'Ein Modulschlüssel kommt doppelt vor', 'module_ungueltig');
};

export const ordnungAnlegen = (ctx, db, { name, art, gueltig_ab, grade }) => schreibeO(db, async (c) => {
  await nurDjb(ctx, c, 'pruefungsordnung:ANLEGEN');
  pruefeGrade(art, grade);
  return ordnungLesen(ctx, c, { id: await ordnungErzeugen(ctx, c, { name, art, gueltig_ab, grade }) });
});

/**
 * Erstbefüllung aus dem Programmpaket von Kyu-Manager Pro (z. B. djb-2025): Grade, Rang, Mindestalter und Module. Wiederholbar: dasselbe Paket legt nichts doppelt an.
 * Die übernommenen Voraussetzungen ändert nur die Quelle, nicht der Stammdaten-Server.
 */
export const paketUebernehmen = (ctx, db, { paket }) => schreibeO(db, async (c) => {
  await nurDjb(ctx, c, 'pruefungsordnung:ANLEGEN');
  if (!paket?.version || !paket.gueltig_ab || !Array.isArray(paket.graduierungen)) throw fehler(422, 'Das Programmpaket ist unvollständig', 'paket_ungueltig');
  const bestehend = await daten.ordnungZuPaket(c, { quelle: 'kyu-manager-pro', paketVersion: paket.version });
  if (bestehend) return { ...await ordnungLesen(ctx, c, { id: bestehend.id }), uebernommen: false };
  const grade = paket.graduierungen.map((g) => {
    const m = /^kyu-([1-9])$/.exec(g.id ?? '');
    if (!m || !Array.isArray(g.module)) throw fehler(422, `Die Graduierung ${g.id} des Pakets ist ungültig`, 'paket_ungueltig');
    return {
      ziel_stufe: Number(m[1]), wartezeit_monate: null, mindestalter_jahre: g.mindestalter ?? null,
      module: g.module.map((x, i) => ({ schluessel: String(x.code), name: x.titel ?? String(x.code), pflicht: true, sortierung: (i + 1) * 10 })),
    };
  });
  pruefeGrade('kyu', grade);
  const id = await ordnungErzeugen(ctx, c, { name: `DJB-Kyu-Prüfungsordnung ${paket.version}`, art: 'kyu', gueltig_ab: paket.gueltig_ab, grade, quelle: 'kyu-manager-pro', paket_version: paket.version });
  return { ...await ordnungLesen(ctx, c, { id }), uebernommen: true };
});

/** Wartezeit und Mindestalter ändern; Voraussetzungen aus Kyu-Manager Pro sind dort zu ändern. */
export const voraussetzungAendern = (ctx, db, { ordnung_id, ziel_art, ziel_stufe, wartezeit_monate, mindestalter_jahre }) => schreibeO(db, async (c) => {
  await nurDjb(ctx, c, 'pruefungsordnung:AENDERN');
  const v = await daten.voraussetzungLesen(c, { ordnungId: ordnung_id, zielArt: ziel_art, zielStufe: ziel_stufe });
  if (!v) throw nichtGefundenFehler();
  if (v.quelle === 'kyu-manager-pro') throw fehler(422, 'Die Voraussetzung stammt aus Kyu-Manager Pro und wird dort geändert', 'quelle_kyu_manager');
  await daten.voraussetzungSetzen(c, { ordnungId: ordnung_id, zielArt: ziel_art, zielStufe: ziel_stufe, wartezeitMonate: wartezeit_monate ?? v.wartezeit_monate, mindestalterJahre: mindestalter_jahre ?? v.mindestalter_jahre, quelle: v.quelle });
  return { voraussetzungen: await daten.voraussetzungenDerOrdnung(c, ordnung_id) };
});

export const anrechnungAnlegen = (ctx, db, { altes_modul_id, neues_modul_id }) => schreibeO(db, async (c) => {
  await nurDjb(ctx, c, 'pruefungsordnung:AENDERN');
  await daten.anrechnungAnlegen(c, { alt: altes_modul_id, neu: neues_modul_id });
  return { altes_modul_id, neues_modul_id };
});

// ---- Prüfungen (FR-36, FR-38, FR-39, FR-46) ----
const PRUEFUNG_VERSTOSS = {
  pruefung_teilnehmer_mitglied_fkey: [422, 'Die Person ist kein Mitglied dieses Vereins', 'kein_mitglied'],
  pruefung_teilnehmer_pruefung_id_person_id_key: [409, 'Die Person ist schon angemeldet', 'schon_angemeldet'],
};
async function schreibeP(db, fn) {
  try {
    return await inTransaktion(db, fn);
  } catch (e) {
    const v = Object.hasOwn(PRUEFUNG_VERSTOSS, e.constraint ?? '') && PRUEFUNG_VERSTOSS[e.constraint];
    throw v ? fehler(...v) : e;
  }
}

/** Nächster Grad nach den vorhandenen: Kyu 8 … 1, dann Dan 1 …; ohne Grad der 8. Kyu (den 9. hat jede Person). */
export function naechsterGrad(grade) {
  const dans = grade.filter((g) => g.art === 'dan').map((g) => g.stufe);
  if (dans.length) return Math.max(...dans) >= 10 ? null : { art: 'dan', stufe: Math.max(...dans) + 1 };
  const kyus = grade.filter((g) => g.art === 'kyu').map((g) => g.stufe);
  if (!kyus.length) return { art: 'kyu', stufe: 8 };
  const min = Math.min(...kyus);
  return min === 1 ? { art: 'dan', stufe: 1 } : { art: 'kyu', stufe: min - 1 };
}

// Werte, die der Wertfilter einer Lizenz oder Rolle sieht: der Grad (die Grade), zu dem geprüft wird
const wertePruefung = (p) => (p.art === 'dan' ? [{ art: 'dan', stufe: 1 }] : p.ist_1_kyu_pruefung ? [{ art: 'kyu', stufe: 1 }] : [{ art: 'kyu', stufe: 8 }, { art: 'kyu', stufe: 2 }]);
async function zielFuer(ctx, db, p, werte) {
  return ladeZiel(ctx, db, { ...(p.verein_id ? { vereine: [p.verein_id] } : { verbaende: [p.verband_id] }), werte });
}
const erlaubt = async (ctx, db, recht, p, werte = wertePruefung(p)) => !ctx.rechte.geraet && darf(ctx, recht, await zielFuer(ctx, db, p, werte));
async function verlange(ctx, db, recht, p, werte) {
  if (!await erlaubt(ctx, db, recht, p, werte)) throw nichtGefundenFehler();
}

const pruefungSicht = (p) => ({ ...p });

/**
 * Zuständigkeit (FR-38, E105): 8.–2. Kyu legt im Verein an, wer pruefung:ANLEGEN für Kyu 8–2 hat (Trainer, Kyu-Prüfer); die 1.-Kyu-Prüfung gehört zum Kreis
 * (Kreis-Dan-Vorsitzender), Dan-Prüfungen zu Bezirk oder Landesverband (Bezirks-Dan-Beauftragter, Dan-Prüfungsorganisation).
 */
export const pruefungAnlegen = (ctx, db, { verein_id = null, verband_id = null, art, ist_1_kyu_pruefung = false, datum = null, ort = null, titel = null }) => schreibeP(db, async (c) => {
  if (!ctx.kontext) throw nichtGefundenFehler();
  if (!verein_id === !verband_id) throw fehler(422, 'Genau einen Träger angeben: Verein oder Verband', 'traeger_ungueltig');
  if (art === 'dan' && (verein_id || ist_1_kyu_pruefung)) throw fehler(422, 'Dan-Prüfungen gehören zu einem Verband', 'traeger_ungueltig');
  if (art === 'kyu' && ist_1_kyu_pruefung === !!verein_id) throw fehler(422, 'Die 1.-Kyu-Prüfung gehört zum Kreis, die übrigen Kyu-Prüfungen zum Verein', 'traeger_ungueltig');
  const p = { verein_id, verband_id, art, ist_1_kyu_pruefung };
  await verlange(ctx, c, 'pruefung:ANLEGEN', p);
  const ordnung = datum ? await daten.ordnungGueltigAm(c, { art, datum }) : null;
  const { id } = await daten.pruefungAnlegen(c, { vereinId: verein_id, verbandId: verband_id, art, titel, datum, ort, ist1Kyu: ist_1_kyu_pruefung, ordnungId: ordnung?.id ?? null, von: ctx.benutzer.id });
  return pruefungSicht(await daten.pruefungLesen(c, id));
});

async function lade(ctx, c, id, { sperren = true } = {}) {
  const p = await (sperren ? daten.pruefungSperren(c, id) : daten.pruefungLesen(c, id));
  if (!p) throw nichtGefundenFehler();
  return p;
}

export async function pruefungLesen(ctx, db, { id }) {
  const p = await lade(ctx, db, id, { sperren: false });
  await verlange(ctx, db, 'pruefung:LESEN', p);
  return { ...pruefungSicht(p), teilnehmer: await daten.teilnehmerVon(db, id) };
}

export const pruefungPlanen = (ctx, db, { id, datum = null, ort = null, titel = null }) => schreibeP(db, async (c) => {
  const p = await lade(ctx, c, id);
  await verlange(ctx, c, 'pruefung:AENDERN', p);
  if (p.status !== 'geplant') throw konfliktFehler('Nur geplante Prüfungen lassen sich ändern', 'status_unzulaessig');
  await daten.pruefungPlanen(c, { id, datum, ort, titel, von: ctx.benutzer.id });
  return pruefungSicht(await daten.pruefungLesen(c, id));
});

/** Hinweis der Statusfolge (FR-39): geplant → durchgeführt → abgeschlossen bzw. → abgesagt. */
export const pruefungDurchfuehren = (ctx, db, { id }) => schreibeP(db, async (c) => {
  const p = await lade(ctx, c, id);
  await verlange(ctx, c, 'pruefung:AENDERN', p);
  if (!['geplant', 'korrigiert'].includes(p.status)) throw konfliktFehler('Die Prüfung ist nicht geplant', 'status_unzulaessig');
  if (!p.datum) throw fehler(422, 'Die Prüfung braucht ein Datum', 'datum_fehlt');
  const ordnung = await daten.ordnungGueltigAm(c, { art: p.art, datum: p.datum });
  if (!ordnung) throw fehler(422, 'Zum Prüfungsdatum gilt keine Prüfungsordnung', 'keine_ordnung');
  if (p.pruefungsordnung_id && p.pruefungsordnung_id !== ordnung.id) throw fehler(422, 'Das Datum liegt in einer anderen Prüfungsordnung als die Anmeldungen; Teilnehmer neu anmelden', 'ordnung_gewechselt');
  await daten.pruefungStatus(c, { id, status: 'durchgefuehrt', ordnungId: ordnung.id, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  return pruefungSicht(await daten.pruefungLesen(c, id));
});

export const pruefungAbsagen = (ctx, db, { id }) => schreibeP(db, async (c) => {
  const p = await lade(ctx, c, id);
  await verlange(ctx, c, 'pruefung:LOESCHEN', p);
  if (!['geplant', 'durchgefuehrt'].includes(p.status)) throw konfliktFehler('Die Prüfung lässt sich nicht mehr absagen', 'status_unzulaessig');
  if ((await daten.ergebnisseAnzahl(c, id)).erfasst > 0) throw konfliktFehler('Es sind schon Ergebnisse erfasst', 'ergebnisse_vorhanden');
  await daten.pruefungStatus(c, { id, status: 'abgesagt', von: ctx.benutzer.id, jetzt: ctx.jetzt });
  return pruefungSicht(await daten.pruefungLesen(c, id));
});

/**
 * Anmeldung nur im Status „geplant“: der Prüfling meldet sich mit den noch fehlenden Modulen seines nächsten Grades an. Niemand prüft sich selbst.
 * `module`: Auswahl aus den fehlenden Modulen; ohne Angabe alle.
 */
export const teilnehmerAnmelden = (ctx, db, { pruefung_id, person_id, verein_id, module = null }) => schreibeP(db, async (c) => {
  const p = await lade(ctx, c, pruefung_id);
  if (p.status !== 'geplant') throw konfliktFehler('Anmelden geht nur bei geplanten Prüfungen', 'status_unzulaessig');
  const grade = await daten.gradeVon(c, person_id);
  if (ctx.benutzer.person_id && ctx.benutzer.person_id === person_id) throw fehler(422, 'Niemand prüft sich selbst', 'selbstpruefung');
  const ziel = naechsterGrad(grade);
  if (!ziel || ziel.art !== p.art) throw fehler(422, 'Der nächste Grad der Person passt nicht zu dieser Prüfung', 'grad_passt_nicht');
  if (p.art === 'kyu' && (ziel.stufe === 1) !== p.ist_1_kyu_pruefung) throw fehler(422, ziel.stufe === 1 ? 'Der 1. Kyu wird in einer eigenen Prüfung des Kreises abgelegt' : 'Der 1. Kyu ist in dieser Prüfung ausgeschlossen', 'grad_passt_nicht');
  await verlange(ctx, c, 'pruefung:ANLEGEN', p, [{ art: ziel.art, stufe: ziel.stufe }]);
  if (p.verband_id && !await daten.vereinImTraeger(c, { verbandId: p.verband_id, vereinId: verein_id })) throw fehler(422, 'Der Verein liegt nicht im Bereich der Prüfung', 'verein_ausserhalb');
  if (p.verein_id && p.verein_id !== verein_id) throw fehler(422, 'Die Person nimmt über einen anderen Verein teil', 'verein_ausserhalb');
  const ordnung = p.pruefungsordnung_id ? { id: p.pruefungsordnung_id } : await daten.ordnungGueltigAm(c, { art: p.art, datum: p.datum ?? tagVon(ctx.jetzt) });
  if (!ordnung) throw fehler(422, 'Es gilt keine Prüfungsordnung', 'keine_ordnung');
  const pflicht = (await daten.voraussetzungenDerOrdnung(c, ordnung.id)).find((v) => v.ziel_art === ziel.art && v.ziel_stufe === ziel.stufe)?.lehrgaenge ?? [];
  const ohneNachweis = await pflichtlehrgaengeFehlen(ctx, c, { person_id, lehrgaenge: pflicht, tag: p.datum ?? tagVon(ctx.jetzt) });
  if (ohneNachweis.length) throw fehler(422, 'Für diesen Grad fehlt ein Pflichtlehrgang', 'pflichtlehrgang_fehlt', { fehlend: ohneNachweis });
  const bestanden = new Set(await daten.bestandeneModulIds(c, person_id));
  const fehlend = (await daten.moduleDesGrades(c, { ordnungId: ordnung.id, art: ziel.art, stufe: ziel.stufe })).filter((m) => !bestanden.has(m.id));
  const wahl = module ? module.map((m) => fehlend.find((f) => f.id === m) ?? (() => { throw fehler(422, 'Dieses Modul ist nicht wählbar: bestanden oder nicht Teil des Grades', 'modul_nicht_waehlbar'); })()) : fehlend;
  if (!wahl.length) throw fehler(422, 'Es sind keine Module offen', 'keine_module_offen');
  const { id } = await daten.teilnehmerAnlegen(c, { pruefungId: pruefung_id, personId: person_id, vereinId: verein_id, art: ziel.art, stufe: ziel.stufe });
  for (const m of wahl) await daten.teilnehmerModulAnlegen(c, { teilnehmerId: id, modulId: m.id });
  if (!p.pruefungsordnung_id) await daten.pruefungStatus(c, { id: pruefung_id, status: 'geplant', ordnungId: ordnung.id, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  // Hinweis (kein Verbot): der Handelnde hat einen Zugriff auf diese Person, etwa als Elternteil
  const hinweis = ctx.benutzer && await daten.hatZugriff(c, { benutzerId: ctx.benutzer.id, personId: person_id }) ? 'eigenes_kind' : null;
  return { id, angestrebt: ziel, module: wahl.map((m) => ({ id: m.id, schluessel: m.schluessel, name: m.name })), hinweis };
});

export const teilnehmerAbmelden = (ctx, db, { pruefung_id, person_id }) => schreibeP(db, async (c) => {
  const p = await lade(ctx, c, pruefung_id);
  await verlange(ctx, c, 'pruefung:AENDERN', p);
  if (p.status !== 'geplant') throw konfliktFehler('Abmelden geht nur bei geplanten Prüfungen', 'status_unzulaessig');
  if (!await daten.teilnehmerEntfernen(c, { pruefungId: pruefung_id, personId: person_id })) throw nichtGefundenFehler();
  return { abgemeldet: true };
});

/** Ergebnis je Modul (Abnahme): nur in durchgeführten Prüfungen, nur für Grade, die der Prüfer abnehmen darf; nie für sich selbst. */
export const ergebnisErfassen = (ctx, db, { pruefung_id, person_id, modul_id, ergebnis }) => schreibeP(db, async (c) => {
  const p = await lade(ctx, c, pruefung_id);
  if (p.status !== 'durchgefuehrt') throw konfliktFehler('Ergebnisse gibt es nur bei durchgeführten Prüfungen', 'status_unzulaessig');
  const t = await daten.teilnehmerLesen(c, { pruefungId: pruefung_id, personId: person_id });
  if (!t) throw nichtGefundenFehler();
  if (ctx.benutzer.person_id === person_id) throw fehler(422, 'Niemand prüft sich selbst', 'selbstpruefung');
  await verlange(ctx, c, 'pruefung_abnahme:AENDERN', p, [{ art: t.angestrebt_art, stufe: t.angestrebt_stufe }]);
  const r = await daten.ergebnisSetzen(c, { teilnehmerId: t.id, modulId: modul_id, ergebnis, von: ctx.benutzer.id });
  if (!r) throw nichtGefundenFehler();
  await daten.teilnehmerAbgenommen(c, { id: t.id, von: ctx.benutzer.id });
  return { modul_id, ergebnis };
});

const monateZu = (tag, n) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return tagVon(d); };
const jahreZu = (tag, n) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + n); return tagVon(d); };

/**
 * Frühester Tag, an dem die Graduierung entstehen darf: Wartezeit seit dem letzten Grad und Mindestalter (der spätere Tag). null = nicht bestimmbar (Geburtsdatum fehlt).
 */
export async function fruehesterTag(c, { personId, ordnungId, art, stufe, letzterGradDatum }) {
  const v = await daten.voraussetzungVon(c, { ordnungId, art, stufe });
  const tage = [];
  if (v?.wartezeit_monate && letzterGradDatum) tage.push(monateZu(letzterGradDatum, v.wartezeit_monate));
  if (v?.mindestalter_jahre) {
    const geb = await daten.geburtsdatum(c, personId);
    if (!geb) return { tag: null, grund: 'geburtsdatum_fehlt' };
    tage.push(jahreZu(geb, v.mindestalter_jahre));
  }
  return { tag: tage.length ? tage.sort().at(-1) : null, grund: null };
}

/** Sind alle Pflichtmodule des Grades (auch angerechnet) bestanden? */
export async function pflichtModuleErfuellt(c, { personId, ordnungId, art, stufe }) {
  const bestanden = new Set(await daten.bestandeneModulIds(c, personId));
  const pflicht = (await daten.moduleDesGrades(c, { ordnungId, art, stufe })).filter((m) => m.pflicht);
  return pflicht.length > 0 && pflicht.every((m) => bestanden.has(m.id));
}

/** Erzeugt die Graduierung samt Gebühr, falls nichts mehr fehlt. Der Aufrufer hat Pflichtmodule, Wartezeit und Mindestalter geprüft. */
export async function graduierungErzeugen(ctx, c, { teilnehmer, pruefung, datum, bezugVerein, leistungsdatum = null }) {
  const mitgliedId = await daten.mitgliedZu(c, { personId: teilnehmer.person_id, vereinId: teilnehmer.verein_id });
  const r = await erfassen(ctx, c, {
    person_id: teilnehmer.person_id, mitglied_id: mitgliedId, verein_id: teilnehmer.verein_id, art: teilnehmer.angestrebt_art, stufe: teilnehmer.angestrebt_stufe,
    datum, quelle: 'pruefung', pruefung_id: pruefung.id,
  });
  if (r.ergebnis === 'angelegt') {
    await forderungErzeugen(ctx, c, {
      art: `graduierungsgebuehr_${teilnehmer.angestrebt_art}`, bezug_art: 'graduierung', bezug_id: r.graduierung.id, verein_id: bezugVerein, datum: leistungsdatum ?? datum,
      person_id: teilnehmer.person_id, ziel_stufe: teilnehmer.angestrebt_stufe,
    });
  }
  return r.graduierung;
}

/**
 * Abschluss in einer Transaktion (SYS-INT-008): Modulergebnisse, Graduierung, Prüfungs-, Modul- und Graduierungsgebühr. Scheitert eine Forderung, wird alles zurückgerollt.
 * Idempotent: eine abgeschlossene Prüfung liefert ihr Ergebnis, ohne etwas zu doppeln. Wer abgenommen hat, darf auch abschließen.
 */
export const pruefungAbschliessen = (ctx, db, { id }) => schreibeP(db, async (c) => {
  const p = await lade(ctx, c, id);
  if (p.status === 'abgeschlossen') return { ...pruefungSicht(p), teilnehmer: await daten.teilnehmerVon(c, id), bereits_abgeschlossen: true };
  if (p.status !== 'durchgefuehrt') throw konfliktFehler('Nur durchgeführte Prüfungen lassen sich abschließen', 'status_unzulaessig');
  const teilnehmer = await daten.teilnehmerVon(c, id);
  if (!teilnehmer.length) throw fehler(422, 'Die Prüfung hat keine Teilnehmer', 'keine_teilnehmer');
  for (const t of teilnehmer) {
    if (ctx.benutzer.person_id === t.person_id) throw fehler(422, 'Niemand schließt die eigene Prüfung ab', 'selbstpruefung');
    if (!await erlaubt(ctx, c, 'pruefung_abschluss:AENDERN', p, [{ art: t.angestrebt_art, stufe: t.angestrebt_stufe }])) throw nichtGefundenFehler();
    if (t.module.some((m) => m.ergebnis === null)) throw fehler(422, 'Es fehlen Ergebnisse', 'ergebnisse_fehlen');
  }
  const ergebnisse = [];
  for (const t of teilnehmer) {
    const bezugVerein = await daten.heimatverein(c, t.person_id);
    const bestandenVorher = new Set(await daten.bestandeneModulIds(c, t.person_id));
    const letzter = (await daten.gradeVon(c, t.person_id)).filter((g) => !g.automatisch).map((g) => g.datum).sort().at(-1) ?? null;
    if (t.angestrebt_art === 'kyu') {
      await forderungErzeugen(ctx, c, { art: 'pruefungsgebuehr_kyu', bezug_art: 'pruefung_teilnehmer', bezug_id: t.id, verein_id: bezugVerein, datum: p.datum, person_id: t.person_id });
    }
    for (const m of t.module) {
      if (bestandenVorher.has(m.modul_id) || m.ergebnis === 'nicht_erschienen') continue; // anderswo schon bestanden: übersprungen, ohne Gebühr
      if (m.ergebnis === 'bestanden') await daten.modulErgebnisSpeichern(c, { personId: t.person_id, modulId: m.modul_id, datum: p.datum, pruefungId: id, von: ctx.benutzer.id });
      await forderungErzeugen(ctx, c, {
        art: `modulgebuehr_${t.angestrebt_art}`, bezug_art: 'pruefung_teilnehmer_modul', bezug_id: m.id, verein_id: bezugVerein, datum: p.datum, person_id: t.person_id, modul: m.schluessel, ziel_stufe: t.angestrebt_stufe,
      });
    }
    let graduierung = null;
    if (await pflichtModuleErfuellt(c, { personId: t.person_id, ordnungId: p.pruefungsordnung_id, art: t.angestrebt_art, stufe: t.angestrebt_stufe })) {
      const frueh = await fruehesterTag(c, { personId: t.person_id, ordnungId: p.pruefungsordnung_id, art: t.angestrebt_art, stufe: t.angestrebt_stufe, letzterGradDatum: letzter });
      if (frueh.grund === null && (!frueh.tag || frueh.tag <= p.datum)) {
        graduierung = await graduierungErzeugen(ctx, c, { teilnehmer: { ...t, person_id: t.person_id }, pruefung: p, datum: p.datum, bezugVerein });
        await daten.teilnehmerGraduierung(c, { id: t.id, graduierungId: graduierung.id });
      }
    }
    ergebnisse.push({ person_id: t.person_id, graduierung_id: graduierung?.id ?? null });
  }
  await daten.pruefungStatus(c, { id, status: 'abgeschlossen', von: ctx.benutzer.id, jetzt: ctx.jetzt });
  return { ...pruefungSicht(await daten.pruefungLesen(c, id)), teilnehmer: await daten.teilnehmerVon(c, id), ergebnisse };
});

// ---- Tageslauf: Graduierung nach Wartezeit und Mindestalter (FR-36, SYS-INT-009) ----
/**
 * Für Prüflinge, deren Pflichtmodule bestanden sind, die Graduierung aber noch fehlt (Wartezeit oder Mindestalter): am frühesten Tag entsteht sie genau einmal, mit Urkunden-Nr. und Gebühr.
 * Bezugsprüfung ist die Prüfung des letzten Moduls (abgeschlossen, nicht korrigiert); fehlt das Geburtsdatum, entsteht nichts und der Heimatverein erhält eine Meldung.
 * `empfaengerVon(db, personId)`: Empfänger der Meldung.
 */
export async function graduierungenNachfrist(ctx, db, { empfaengerVon }) {
  const heute = tagVon(ctx.jetzt);
  let erzeugt = 0; let gemeldet = 0;
  for (const k of await daten.offeneGraduierungen(db)) {
    await inTransaktion(db, async (c) => {
      const p = await daten.pruefungSperren(c, k.pruefung_id);
      if (p?.status !== 'abgeschlossen') return;
      const bezugVerein = await daten.heimatverein(c, k.person_id);
      if (!bezugVerein) return; // Person gelöscht oder zusammengeführt
      if (!await pflichtModuleErfuellt(c, { personId: k.person_id, ordnungId: k.pruefungsordnung_id, art: k.angestrebt_art, stufe: k.angestrebt_stufe })) return;
      const frueh = await fruehesterTag(c, { personId: k.person_id, ordnungId: k.pruefungsordnung_id, art: k.angestrebt_art, stufe: k.angestrebt_stufe, letzterGradDatum: await daten.letzterGradDatum(c, k.person_id) });
      if (frueh.grund) {
        if (!k.meldung_am) {
          await daten.teilnehmerMeldung(c, { id: k.id, jetzt: ctx.jetzt });
          await benachrichtigung.senden(ctx, c, { empfaenger: await empfaengerVon(c, k.person_id), art: 'graduierung_geburtsdatum_fehlt', daten: {} });
          gemeldet++;
        }
        return;
      }
      const tag = frueh.tag && frueh.tag > k.datum ? frueh.tag : k.datum;
      if (tag > heute) return;
      const g = await graduierungErzeugen(ctx, c, { teilnehmer: { person_id: k.person_id, verein_id: k.verein_id, angestrebt_art: k.angestrebt_art, angestrebt_stufe: k.angestrebt_stufe }, pruefung: { id: k.pruefung_id }, datum: tag, leistungsdatum: k.datum, bezugVerein });
      await daten.teilnehmerGraduierung(c, { id: k.id, graduierungId: g.id });
      erzeugt++;
    });
  }
  return { erzeugt, gemeldet };
}

// ---- Modulfortschritt (FR-36) ----
/** Bestandene und fehlende Module des nächsten Grades samt „Wartezeit endet am …“; `art` filtert nach Gradart. */
export async function modulfortschritt(ctx, db, { person_id, art = null }) {
  const grade = await daten.gradeVon(db, person_id);
  const ziel = naechsterGrad(grade);
  if (!ziel || (art && ziel.art !== art)) return { fortschritt: null };
  const ordnung = await daten.ordnungGueltigAm(db, { art: ziel.art, datum: tagVon(ctx.jetzt) });
  if (!ordnung) return { fortschritt: { ziel, ordnung_id: null, module: [], wartezeit_endet_am: null, mindestalter_erreicht_am: null } };
  const bestanden = new Set(await daten.bestandeneModulIds(db, person_id));
  const module = (await daten.moduleDesGrades(db, { ordnungId: ordnung.id, art: ziel.art, stufe: ziel.stufe })).map((m) => ({ ...m, bestanden: bestanden.has(m.id) }));
  const v = await daten.voraussetzungVon(db, { ordnungId: ordnung.id, art: ziel.art, stufe: ziel.stufe });
  const letzter = await daten.letzterGradDatum(db, person_id);
  const geb = v?.mindestalter_jahre ? await daten.geburtsdatum(db, person_id) : null;
  return {
    fortschritt: {
      ziel, ordnung_id: ordnung.id, module,
      wartezeit_endet_am: v?.wartezeit_monate && letzter ? monateZu(letzter, v.wartezeit_monate) : null,
      mindestalter_erreicht_am: geb ? jahreZu(geb, v.mindestalter_jahre) : null,
    },
  };
}

export const graduierungenVonArt = (_ctx, db, { person_id, art = null }) => daten.gradeVon(db, person_id).then((g) => (art ? g.filter((x) => x.art === art) : g));

export async function pruefungenLesen(ctx, db, { verein_id = null, verband_id = null, art = null, status = null }) {
  if (!verein_id === !verband_id) throw fehler(422, 'Genau einen Träger angeben', 'traeger_ungueltig');
  if (!await erlaubt(ctx, db, 'pruefung:LESEN', { verein_id, verband_id, art: art ?? 'kyu', ist_1_kyu_pruefung: false }, [])) throw nichtGefundenFehler();
  return { pruefungen: await daten.pruefungenLesen(db, { vereinId: verein_id, verbandId: verband_id, art, status }) };
}

// ---- Korrektur (FR-39) ----
/**
 * Nimmt eine abgeschlossene Prüfung zurück: Modulergebnisse und Graduierungen (auch die vom Tageslauf erzeugten) gelten als zurückgenommen und geben den Schlüssel frei,
 * die Forderungen werden storniert bzw. per Gutschrift ausgeglichen. Danach lässt sich die Prüfung neu erfassen (korrigiert → durchgeführt).
 */
export const pruefungKorrigieren = (ctx, db, { id, grund }) => schreibeP(db, async (c) => {
  const p = await lade(ctx, c, id);
  const teilnehmer = await daten.teilnehmerVon(c, id);
  for (const t of teilnehmer) if (!await erlaubt(ctx, c, 'pruefung_abschluss:AENDERN', p, [{ art: t.angestrebt_art, stufe: t.angestrebt_stufe }])) throw nichtGefundenFehler();
  if (p.status !== 'abgeschlossen') throw konfliktFehler('Nur abgeschlossene Prüfungen lassen sich korrigieren', 'status_unzulaessig');
  const grade = await daten.graduierungenZuruecknehmen(c, { pruefungId: id, jetzt: ctx.jetzt, grund, von: ctx.benutzer.id });
  const module = await daten.modulErgebnisseZuruecknehmen(c, { pruefungId: id, jetzt: ctx.jetzt });
  await daten.teilnehmerGraduierungenLoesen(c, id);
  const t1 = await daten.teilnehmerIdsVon(c, id);
  const forderungen = { storniert: 0, erstattet: 0 };
  for (const [bezug_art, bezug_ids] of [['pruefung_teilnehmer', t1.map((x) => x.id)], ['pruefung_teilnehmer_modul', await daten.teilnehmerModulIdsVon(c, id)], ['graduierung', grade]]) {
    const r = await forderungenKorrigieren(ctx, c, { bezug_art, bezug_ids, grund });
    forderungen.storniert += r.storniert; forderungen.erstattet += r.erstattet;
  }
  await daten.pruefungStatus(c, { id, status: 'korrigiert', von: ctx.benutzer.id, jetzt: ctx.jetzt });
  await audit.schreiben(ctx, c, { aktion: 'pruefung_korrigiert', objekt_art: 'pruefung', objekt_id: id, alt: { status: p.status }, neu: { status: 'korrigiert', graduierungen: grade, module_zurueckgenommen: module, forderungen }, grund });
  return { ...pruefungSicht(await daten.pruefungLesen(c, id)), graduierungen_zurueckgenommen: grade.length, module_zurueckgenommen: module, forderungen };
});

/** Änderungen der Graduierungen seit `cursor` bis `grenze` für die Vereine der App (Story 7.3). */
export async function aenderungenSeit(_ctx, db, { cursor, grenze, limit, vereine }) {
  return { graduierungen: await daten.abgleichGraduierungen(db, { vereine, von: cursor, bis: grenze, limit }) };
}

/** Anzahl der gültigen Graduierungen (Zählungsabgleich der Migration). */
export const anzahlAktive = (_ctx, db) => daten.anzahlAktive(db);

// ---- Schreiben durch Apps (Client-Credentials, POST/DELETE /v2/graduierungen): quelle = Schlüssel der App, geaendert_von bleibt leer ----
const APP_QUELLEN = ['dojo-master-pro', 'kyu-manager-pro', 'dan-manager-pro']; // check-Constraint graduierungen.quelle
const appAusgabe = (g) => ({ id: g.id, mitglied_id: g.mitglied_id, art: g.art, stufe: g.stufe, datum: g.datum, quelle: g.quelle });
function pruefeApp(ctx, vereinId) {
  if (ctx.benutzer || !ctx.rechte.app_scopes) throw nichtGefundenFehler();
  if (!ctx.rechte.app_scopes.includes('graduierungen:schreiben')) throw fehler(403, 'Dafür fehlt die Berechtigung', 'scope_fehlt');
  if (!ctx.rechte.anwendung_vereine.includes(vereinId)) throw fehler(403, 'Dieser Verein ist der Anwendung nicht freigegeben', 'verein_nicht_freigegeben');
  if (!APP_QUELLEN.includes(ctx.anwendung)) throw fehler(403, 'Diese Anwendung darf keine Graduierungen schreiben', 'quelle_nicht_erlaubt');
}

/** Rechte der App prüfen (vor jeder weiteren Prüfung, auch der des Mitglieds durch das Modul personen). */
export function appSchreibrechtPruefen(ctx, { verein_id, art, stufe }) {
  pruefeApp(ctx, verein_id);
  if (art === 'kyu' && stufe > 9) throw fehler(400, 'Kyu-Stufen gehen von 1 bis 9', 'stufe_ungueltig');
}

/** Anlegen oder bestätigen (idempotent); das Mitglied hat der Aufrufer geprüft. → { status: 201|200, graduierung }; anderes Datum aus fremder Quelle → 409 graduierung_vorhanden mit id. */
export async function appGraduierungSchreiben(ctx, db, { verein_id, mitglied_id, art, stufe, datum, ort = null, pruefer = null }) {
  appSchreibrechtPruefen(ctx, { verein_id, art, stufe });
  const neu = { verein_id, mitglied_id, art, stufe, datum, ort, pruefer, quelle: ctx.anwendung };
  // zwei Versuche: bei gleichzeitigem Anlegen derselben Stufe greift der Unique-Constraint, dann gilt der Bestand
  for (let versuch = 0; ; versuch++) {
    try {
      return await inTransaktion(db, async (c) => {
        const alt = await daten.appGradSperren(c, { mitgliedId: mitglied_id, art, stufe });
        if (!alt) return { status: 201, graduierung: appAusgabe(await daten.appGradAnlegen(c, neu)) };
        if (alt.geloescht_am || alt.quelle === ctx.anwendung) {
          if (!alt.geloescht_am && alt.datum === datum && alt.ort === ort && alt.pruefer === pruefer) return { status: 200, graduierung: appAusgabe(alt) };
          return { status: 200, graduierung: appAusgabe(await daten.appGradErneuern(c, alt.id, neu, ctx.jetzt)) };
        }
        if (alt.datum === datum) return { status: 200, graduierung: appAusgabe(alt) }; // andere Quelle, gleiches Datum
        throw konfliktFehler('Diese Graduierung gibt es schon (andere Quelle, anderes Datum)', 'graduierung_vorhanden', { id: alt.id, datum: alt.datum });
      });
    } catch (e) {
      if (e.code === '23505' && versuch === 0) continue;
      throw e;
    }
  }
}

/** Weich löschen; nur Graduierungen der eigenen Quelle. Wiederholbar. */
export async function appGraduierungLoeschen(ctx, db, { id, verein_id }) {
  pruefeApp(ctx, verein_id);
  const g = await daten.appGradImVerein(db, { id, vereinId: verein_id });
  if (!g) throw fehler(404, 'Graduierung unbekannt', 'graduierung_unbekannt');
  if (g.quelle !== ctx.anwendung) throw fehler(403, 'Diese Graduierung stammt aus einer anderen Quelle', 'fremde_quelle');
  if (!g.geloescht_am) await daten.appGradLoeschen(db, g.id, ctx.jetzt);
}

// ---- Super-Admin-Konsole (module/admin) ----
export async function adminGraduierungenLesen(ctx, db, { suche = null, ids = null, person_ids = null, limit = 50, offset = 0 } = {}) {
  konsolenCtx(ctx);
  return daten.adminGraduierungen(db, { suche, ids, person_ids, limit, offset });
}
