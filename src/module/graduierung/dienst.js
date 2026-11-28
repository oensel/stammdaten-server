import { inTransaktion, verlangeTransaktion } from '../../db.js';
import { conflict, fehler, notFound } from '../../errors.js';
import * as audit from '../audit/dienst.js';
import { darf, ladeZiel } from '../rechte/dienst.js';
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
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw notFound();
  if (!darf(ctx, recht, await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] }))) throw notFound();
}
export async function konflikteLesen(ctx, db, { status = 'offen' }) {
  await konfliktRecht(ctx, db, 'graduierung:LESEN');
  return { konflikte: await daten.konflikteImGebiet(db, { verbandId: ctx.kontext.id, status }) };
}
/** Der Landesverband entscheidet: bestehendes Datum behalten oder das neue übernehmen (auditiert). */
export const konfliktEntscheiden = (ctx, db, { id, entscheidung }) => inTransaktion(db, async (c) => {
  await konfliktRecht(ctx, c, 'graduierung:ANLEGEN');
  const k = await daten.konfliktSperren(c, id);
  if (!k || !await daten.verbandImPfad(c, { verbandId: ctx.kontext.id, vereinId: k.verein_id })) throw notFound();
  if (k.status !== 'offen') throw conflict('Der Fall ist schon entschieden', 'status_unzulaessig');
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
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet || !darf(ctx, recht, { global: true })) throw notFound();
}

/** Lesbar für jeden angemeldeten Benutzer: Ordnungen sind keine personenbezogenen Daten. */
export async function ordnungenLesen(_ctx, db) {
  return { pruefungsordnungen: await daten.ordnungenLesen(db) };
}
export async function ordnungLesen(_ctx, db, { id }) {
  const o = await daten.ordnungLesen(db, id);
  if (!o) throw notFound();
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
  if (!v) throw notFound();
  if (v.quelle === 'kyu-manager-pro') throw fehler(422, 'Die Voraussetzung stammt aus Kyu-Manager Pro und wird dort geändert', 'quelle_kyu_manager');
  await daten.voraussetzungSetzen(c, { ordnungId: ordnung_id, zielArt: ziel_art, zielStufe: ziel_stufe, wartezeitMonate: wartezeit_monate ?? v.wartezeit_monate, mindestalterJahre: mindestalter_jahre ?? v.mindestalter_jahre, quelle: v.quelle });
  return { voraussetzungen: await daten.voraussetzungenDerOrdnung(c, ordnung_id) };
});

export const anrechnungAnlegen = (ctx, db, { altes_modul_id, neues_modul_id }) => schreibeO(db, async (c) => {
  await nurDjb(ctx, c, 'pruefungsordnung:AENDERN');
  await daten.anrechnungAnlegen(c, { alt: altes_modul_id, neu: neues_modul_id });
  return { altes_modul_id, neues_modul_id };
});
