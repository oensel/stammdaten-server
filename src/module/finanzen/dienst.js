import { inTransaktion, verlangeTransaktion } from '../../db.js';
import { ungueltigFehler, konfliktFehler, fehler, nichtGefundenFehler } from '../../errors.js';
import * as audit from '../audit/dienst.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import { darf, konsolenCtx, ladeZiel, rollentraeger } from '../rechte/dienst.js';
import * as daten from './daten.js';

const EBENEN = { 1: 'djb', 2: 'landesverband', 3: 'bezirk', 4: 'kreis', 5: 'verein' };
const EBENEN_NAME_ZU_NUMMER = Object.fromEntries(Object.entries(EBENEN).map(([n, name]) => [name, Number(n)]));
const VERSTOSS = {
  gebuehrenregeln_eindeutig: [409, 'Für diesen Stichtag gibt es schon eine Regel', 'regel_vorhanden'],
  forderung_einmal: [409, 'Für diesen Bezug gibt es schon eine Forderung', 'forderung_vorhanden'],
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

// ---- Gebührenarten (FR-40) ----
/** Der Katalog ist für jeden angemeldeten Benutzer lesbar. */
export async function gebuehrenartenLesen(_ctx, db) {
  return { gebuehrenarten: (await daten.artenLesen(db)).map((a) => ({ ...a, setzende_ebene_name: EBENEN[a.setzende_ebene], entscheidungsebene_name: EBENEN[a.entscheidungsebene] })) };
}

/** Nur der DJB-Admin ändert Entscheidungsebene, setzende Ebene, Zahler und Empfänger einer Art; altes und neues ist auditiert. */
export const gebuehrenartAendern = (ctx, db, { schluessel, aenderung }) => schreibe(db, async (c) => {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  if (!darf(ctx, 'gebuehren:AENDERN', { global: true })) throw nichtGefundenFehler();
  const alt = await daten.artSperren(c, schluessel);
  if (!alt) throw nichtGefundenFehler();
  const neu = { ...alt };
  for (const [k, v] of Object.entries(aenderung)) neu[k] = k.endsWith('_ebene') || k === 'entscheidungsebene' ? EBENEN_NAME_ZU_NUMMER[v] : v;
  if (neu.setzende_ebene > neu.entscheidungsebene) throw fehler(422, 'Die setzende Ebene liegt unter der Entscheidungsebene', 'ebene_ungueltig');
  checkZahlerEmpfaenger(neu.schluessel, neu.standard_zahler, neu.standard_empfaenger);
  await daten.artAendern(c, { ...neu, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  await audit.schreiben(ctx, c, { aktion: 'entscheidungsebene_geaendert', objekt_art: 'gebuehrenart', alt, neu });
  return daten.artLesen(c, schluessel);
});

/** P10: Vereine zahlen vorerst nur an den Landesverband; Ausnahme P16: Startgeld und Veranstaltungsgebühr gehen an den Veranstalter. */
function checkZahlerEmpfaenger(art, zahler, empfaenger) {
  const ausnahme = ['startgeld', 'veranstaltungsgebuehr'].includes(art);
  if (zahler === 'verein' && ['kreis', 'bezirk', 'djb'].includes(empfaenger) && !ausnahme) {
    throw fehler(422, 'Ein Verein zahlt nur an den Landesverband', 'zahler_empfaenger_unzulaessig');
  }
}

// ---- Regeln (FR-41) ----
async function ebeneDesKontexts(ctx, db) {
  if (ctx.kontext?.art === 'verein') return 5;
  if (ctx.kontext?.art === 'verband') return daten.ebeneVon(db, ctx.kontext.id);
  return null;
}

/** Die Ebene des aktiven Kontexts setzt eine Regel ab einem Stichtag (heute oder später) im Rahmen der Entscheidungsebene der Art. */
export const regelAnlegen = (ctx, db, { art, preis_cent, modul = null, ziel_stufe = null, zahler = null, empfaenger = null, gueltig_ab }) => schreibe(db, async (c) => {
  if (!ctx.kontext || ctx.rechte.geraet) throw nichtGefundenFehler();
  const ziel = await ladeZiel(ctx, c, ctx.kontext.art === 'verein' ? { vereine: [ctx.kontext.id] } : { verbaende: [ctx.kontext.id] });
  if (!darf(ctx, 'gebuehren:AENDERN', ziel)) throw nichtGefundenFehler();
  const a = await daten.artLesen(c, art);
  if (!a) throw nichtGefundenFehler();
  const ebene = await ebeneDesKontexts(ctx, c);
  if (ebene < a.setzende_ebene || ebene > a.entscheidungsebene) throw fehler(422, 'Diese Ebene darf für diese Gebührenart keine Regel setzen', 'ebene_unzulaessig');
  if (gueltig_ab < tagVon(ctx.jetzt)) throw fehler(422, 'Der Stichtag liegt in der Vergangenheit', 'stichtag_vergangenheit');
  if ((modul || ziel_stufe != null) && !a.ziel_art) throw fehler(422, 'Modul- und Gradpreise gibt es nur für Prüfungsgebühren', 'preisart_unzulaessig');
  const z = zahler ?? a.standard_zahler; const e = empfaenger ?? a.standard_empfaenger;
  checkZahlerEmpfaenger(art, z, e);
  const { id } = await daten.regelAnlegen(c, {
    art, verbandId: ctx.kontext.art === 'verband' ? ctx.kontext.id : null, vereinId: ctx.kontext.art === 'verein' ? ctx.kontext.id : null,
    ebene, preisCent: preis_cent, modul, zielStufe: ziel_stufe, zahler: z, empfaenger: e, gueltigAb: gueltig_ab, von: ctx.benutzer.id,
  });
  const neu = await daten.regelLesen(c, id);
  await audit.schreiben(ctx, c, { aktion: 'gebuehrenregel_geaendert', objekt_art: 'gebuehrenregel', objekt_id: id, neu });
  return neu;
});

/** Auswahl in einer Ebene: Modul vor Zielgrad vor Standard; am Datum gilt die jüngste Regel bis dahin, im Nachtrag die erste danach. */
function waehle(regeln, { modul, ziel_stufe, datum, nachtrag }) {
  const passend = regeln.filter((r) => (r.modul === null || r.modul === modul) && (r.ziel_stufe === null || r.ziel_stufe === ziel_stufe));
  const rang = (r) => (r.modul !== null ? 2 : r.ziel_stufe !== null ? 1 : 0);
  for (const stufe of [2, 1, 0]) {
    const gruppe = passend.filter((r) => rang(r) === stufe);
    const gueltig = gruppe.filter((r) => r.gueltig_ab <= datum).sort((x, y) => (x.gueltig_ab < y.gueltig_ab ? 1 : -1))[0];
    if (gueltig) return gueltig;
    if (nachtrag) {
      const spaeter = gruppe.filter((r) => r.gueltig_ab > datum).sort((x, y) => (x.gueltig_ab < y.gueltig_ab ? -1 : 1))[0];
      if (spaeter) return spaeter;
    }
  }
  return null;
}

/**
 * Preis, Zahler und Empfänger für einen Anlass (FR-41, FR-42, P14): Die Regel der untersten Ebene im Pfad des Bezugsvereins gilt, sonst die nächsthöhere
 * bis zum DJB. `bezug_id` ist der Bezugsverein (oder ein Verband, dann ohne konkreten Empfänger). Ohne Regel: null.
 */
export async function preisAufloesen(_ctx, db, { art, bezug_id, datum, modul = null, ziel_stufe = null, nachtrag = false, veranstalter = null }) {
  const a = await daten.artLesen(db, art);
  if (!a) throw new Error(`Unbekannte Gebührenart: ${art}`);
  const regeln = await daten.regelnImPfad(db, { art, bezugId: bezug_id });
  const abstaende = [...new Set(regeln.map((r) => r.abstand))].sort((x, y) => x - y);
  for (const abstand of abstaende) {
    const regel = waehle(regeln.filter((r) => r.abstand === abstand), { modul, ziel_stufe, datum, nachtrag });
    if (!regel) continue;
    return { regel_id: regel.id, preis_cent: regel.preis_cent, zahler: regel.zahler, empfaengerart: regel.empfaenger, ebene: regel.ebene, gueltig_ab: regel.gueltig_ab,
      quelle: regel.setzer_verein_id ? { verein_id: regel.setzer_verein_id } : { verband_id: regel.setzer_verband_id }, empfaenger: await empfaengerAufloesen(db, regel.empfaenger, bezug_id, veranstalter) };
  }
  return null;
}

/** Verein = Heimatverein (der Bezugsverein), Kreis/Bezirk/LV = Verband oberhalb, DJB = Wurzel, Veranstalter laut Anlass. */
async function empfaengerAufloesen(db, art, bezugId, veranstalter) {
  if (art === 'veranstalter') {
    if (!veranstalter) throw new Error('Für Startgeld und Veranstaltungsgebühr fehlt der Veranstalter');
    return veranstalter;
  }
  if (art === 'verein') return { art: 'verein', id: bezugId };
  const oben = (await daten.vorfahren(db, bezugId)).filter((v) => v.vorfahr_id !== bezugId);
  const index = { kreis: 0, bezirk: 1, landesverband: 2, djb: oben.length - 1 }[art];
  const v = oben[index];
  return v ? { art: 'verband', id: v.vorfahr_id } : null;
}

/** Der Wert, der für den aktiven Kontext gilt, und von welcher Ebene er stammt (FR-41). */
export async function geltendeRegel(ctx, db, { art, datum = null, modul = null, ziel_stufe = null }) {
  if (!ctx.kontext || ctx.rechte.geraet) throw nichtGefundenFehler();
  const ziel = await ladeZiel(ctx, db, ctx.kontext.art === 'verein' ? { vereine: [ctx.kontext.id] } : { verbaende: [ctx.kontext.id] });
  if (!darf(ctx, 'gebuehren:LESEN', ziel)) throw nichtGefundenFehler();
  if (!await daten.artLesen(db, art)) throw nichtGefundenFehler();
  const r = await preisAufloesen(ctx, db, { art, bezug_id: ctx.kontext.id, datum: datum ?? tagVon(ctx.jetzt), modul, ziel_stufe });
  if (!r) return { art, regel: null };
  const { empfaenger, ...rest } = r;
  return { art, regel: { ...rest, ebene_name: EBENEN[r.ebene] } };
}

// ---- Forderungen (FR-43, FR-44) ----
async function verlauf(ctx, db, { id, von, nach, grund }) {
  await daten.verlaufAnlegen(db, { id, von, nach, grund, benutzerId: ctx.benutzer?.id ?? null, jetzt: ctx.jetzt });
}

/** Wer erfährt von einer zurückgestellten Forderung? Verband: Verbandskassierer; Verein: die übergebenen Admins. */
async function empfaengerBenachrichtigen(ctx, db, { empfaenger, adminsVon, art, datum }) {
  let ids = [];
  if (empfaenger.art === 'verband') ids = (await rollentraeger(ctx, db, { verband_ids: [empfaenger.id], rolle: 'verbandskassierer' })).map((r) => ({ benutzer_id: r.benutzer_id }));
  else if (adminsVon) ids = await adminsVon(db, empfaenger.id);
  if (ids.length) await benachrichtigung.senden(ctx, db, { empfaenger: ids, art: 'forderung_zurueckgestellt', daten: { gebuehr: art, datum } });
}

/**
 * Erzeugt die Forderung zu einem Anlass in der Transaktion des Aufrufers (AD-5). Anlass: { art, bezug_art, bezug_id, zahler: { art: 'person'|'verein', id },
 * verein_id (Bezugsverein), datum (Leistungsdatum), person_id?, modul?, ziel_stufe?, veranstalter? }.
 * Gibt die Forderung zurück, bei Preis 0 null; fehlt der Preis, entsteht sie zurückgestellt und der Aufrufer scheitert nicht.
 */
export async function forderungErzeugen(ctx, db, anlass, { adminsVon = null } = {}) {
  verlangeTransaktion(db, 'finanzen.forderungErzeugen');
  const { art, bezug_art, bezug_id, zahler, verein_id, datum, person_id = null, modul = null, ziel_stufe = null, veranstalter = null, betrag_cent = null } = anlass;
  const vorhanden = await daten.forderungZuBezug(db, { bezugArt: bezug_art, bezugId: bezug_id, art, modul });
  if (vorhanden) return vorhanden;
  // betrag_cent: der Anlass legt den Betrag selbst fest (Lehrgangsgebühr nach Freigabe), sonst gilt die Preisregel
  const r = betrag_cent === null ? await preisAufloesen(ctx, db, { art, bezug_id: verein_id, datum, modul, ziel_stufe, veranstalter }) : { preis_cent: betrag_cent, zahler: null, empfaenger: veranstalter };
  if (r && r.preis_cent === 0) return null;
  const empfaenger = r?.empfaenger ?? await standardEmpfaenger(db, art, verein_id, veranstalter);
  const zahlerArt = zahler?.art ?? (r?.zahler ?? (await daten.artLesen(db, art)).standard_zahler);
  const zahlerParteien = zahler ?? (zahlerArt === 'verein' ? { art: 'verein', id: verein_id } : { art: 'person', id: person_id });
  if (!empfaenger) throw new Error('Für die Forderung ist kein Empfänger auflösbar');
  const f = {
    art, bezugArt: bezug_art, bezugId: bezug_id, personId: person_id, zahlerVereinId: zahlerParteien.art === 'verein' ? zahlerParteien.id : null, zahlerPersonId: zahlerParteien.art === 'person' ? zahlerParteien.id : null,
    empfaengerVereinId: empfaenger.art === 'verein' ? empfaenger.id : null, empfaengerVerbandId: empfaenger.art === 'verband' ? empfaenger.id : null,
    bezugsvereinId: verein_id, leistungsdatum: datum, betragCent: r?.preis_cent ?? null, modul, zielStufe: ziel_stufe, gutschriftFuerId: null, status: r ? 'offen' : 'zurueckgestellt',
  };
  const { id } = await daten.forderungAnlegen(db, f);
  await verlauf(ctx, db, { id, von: null, nach: f.status, grund: r ? 'Erzeugt' : 'Kein Preis aufgelöst' });
  if (!r) await empfaengerBenachrichtigen(ctx, db, { empfaenger, adminsVon, art, datum });
  return daten.forderungLesen(db, id);
}

/** Ohne Regel gilt der Standardempfänger der Art, damit die zurückgestellte Forderung einen Empfänger hat, der informiert wird. */
async function standardEmpfaenger(db, art, vereinId, veranstalter) {
  const a = await daten.artLesen(db, art);
  return empfaengerAufloesen(db, a.standard_empfaenger, vereinId, veranstalter);
}

/** Der Status nur über diese Funktion (FR-44). */
export async function forderungStatus(_ctx, db, { id }) {
  return (await daten.forderungLesen(db, id))?.status ?? null;
}

const STORNIERBAR = ['zurueckgestellt', 'offen', 'abgerechnet'];
export async function forderungStornieren(ctx, db, { id, grund }) {
  verlangeTransaktion(db, 'finanzen.forderungStornieren');
  if (!grund) throw ungueltigFehler('Der Grund fehlt');
  const f = await daten.forderungSperren(db, id);
  if (!f) throw nichtGefundenFehler();
  if (!STORNIERBAR.includes(f.status)) throw konfliktFehler(`Eine Forderung im Status ${f.status} lässt sich nicht stornieren`, 'status_unzulaessig');
  await daten.statusSetzen(db, { id, status: 'storniert', jetzt: ctx.jetzt });
  await verlauf(ctx, db, { id, von: f.status, nach: 'storniert', grund });
  return daten.forderungLesen(db, id);
}

/** Bezahlte oder eingezogene Forderungen werden durch eine Gutschrift (negativer Betrag) ausgeglichen; die Forderung selbst bleibt. */
export async function forderungErstatten(ctx, db, { id, grund }) {
  verlangeTransaktion(db, 'finanzen.forderungErstatten');
  if (!grund) throw ungueltigFehler('Der Grund fehlt');
  const f = await daten.forderungSperren(db, id);
  if (!f) throw nichtGefundenFehler();
  if (!['bezahlt', 'eingezogen', 'abgerechnet'].includes(f.status) || f.gutschrift_fuer_id) throw konfliktFehler(`Eine Forderung im Status ${f.status} lässt sich nicht erstatten`, 'status_unzulaessig');
  const { id: gid } = await daten.forderungAnlegen(db, {
    art: f.art, bezugArt: f.bezug_art, bezugId: f.bezug_id, personId: f.person_id, zahlerVereinId: f.zahler_verein_id, zahlerPersonId: f.zahler_person_id,
    empfaengerVereinId: f.empfaenger_verein_id, empfaengerVerbandId: f.empfaenger_verband_id, bezugsvereinId: f.bezugsverein_id, leistungsdatum: tagVon(ctx.jetzt),
    betragCent: -f.betrag_cent, modul: f.modul, zielStufe: f.ziel_stufe, gutschriftFuerId: f.id, status: 'offen',
  });
  await verlauf(ctx, db, { id: gid, von: null, nach: 'offen', grund: `Gutschrift: ${grund}` });
  await verlauf(ctx, db, { id, von: f.status, nach: f.status, grund: `Erstattet: ${grund}` });
  return daten.forderungLesen(db, gid);
}

/** Korrektur durch das auslösende Modul: Forderungen zu den Bezügen werden storniert, bei Zahlung per Gutschrift ausgeglichen (zurückgebuchte und erlassene bleiben). */
export async function forderungenKorrigieren(ctx, db, { bezug_art, bezug_ids, grund }) {
  verlangeTransaktion(db, 'finanzen.forderungenKorrigieren');
  const r = { storniert: 0, erstattet: 0 };
  if (!bezug_ids.length) return r;
  for (const f of await daten.forderungenZuBezug(db, { bezugArt: bezug_art, bezugIds: bezug_ids })) {
    if (STORNIERBAR.includes(f.status)) { await forderungStornieren(ctx, db, { id: f.id, grund }); r.storniert++; }
    else if (['bezahlt', 'eingezogen'].includes(f.status)) { await forderungErstatten(ctx, db, { id: f.id, grund }); r.erstattet++; }
  }
  return r;
}

/** Job: zurückgestellte Forderungen erhalten den ersten ab dem Leistungsdatum gültigen Preis und werden offen (Preis 0: es bleibt keine Forderung). */
export async function zurueckgestellteNachtragen(ctx, db) {
  let nachgetragen = 0;
  for (const z of await daten.zurueckgestellte(db)) {
    await inTransaktion(db, async (c) => {
      const f = await daten.forderungSperren(c, z.id);
      if (f?.status !== 'zurueckgestellt') return;
      const r = await preisAufloesen(ctx, c, { art: f.art, bezug_id: f.bezugsverein_id, datum: f.leistungsdatum, modul: f.modul, ziel_stufe: f.ziel_stufe, nachtrag: true,
        veranstalter: f.empfaenger_verein_id && f.empfaenger_verein_id !== f.bezugsverein_id ? { art: 'verein', id: f.empfaenger_verein_id } : null });
      if (!r) return;
      if (r.preis_cent === 0) {
        await daten.statusSetzen(c, { id: f.id, status: 'storniert', betragCent: 0, jetzt: ctx.jetzt });
        await verlauf(ctx, c, { id: f.id, von: 'zurueckgestellt', nach: 'storniert', grund: 'Preis nachgetragen: 0 €' });
      } else {
        await daten.statusSetzen(c, { id: f.id, status: 'offen', betragCent: r.preis_cent, jetzt: ctx.jetzt });
        await verlauf(ctx, c, { id: f.id, von: 'zurueckgestellt', nach: 'offen', grund: 'Preis nachgetragen' });
      }
      nachgetragen++;
    });
  }
  return { nachgetragen };
}

// ---- Vereinsforderungen für Dojo Master Pro (FR-49) ----
const forderungSicht = ({ aenderungs_nr, ...f }) => ({ ...f, aenderungs_nr });

export async function vereinsforderungenLesen(ctx, db, { verein_id, status = null }) {
  if (ctx.rechte.geraet) throw nichtGefundenFehler();
  if (!darf(ctx, 'forderungen:LESEN', await ladeZiel(ctx, db, { vereine: [verein_id] }))) throw nichtGefundenFehler();
  return { forderungen: (await daten.forderungenDesVereins(db, { vereinId: verein_id, status })).map(forderungSicht) };
}

// Dojo Master Pro meldet nur „bezahlt“ und „zurückgebucht“; das System rechnet nicht selbst ab
const ZAHLSTATUS = { bezahlt: ['offen', 'abgerechnet', 'eingezogen', 'zurueckgebucht'], zurueckgebucht: ['offen', 'abgerechnet', 'eingezogen', 'bezahlt'] };
export const zahlstatusMelden = (ctx, db, { id, status }) => inTransaktion(db, async (c) => {
  if (ctx.rechte.geraet) throw nichtGefundenFehler();
  const f = await daten.forderungSperren(c, id);
  if (!f?.empfaenger_verein_id) throw nichtGefundenFehler();
  if (!darf(ctx, 'forderungen:AENDERN', await ladeZiel(ctx, c, { vereine: [f.empfaenger_verein_id] }))) throw nichtGefundenFehler();
  if (!Object.hasOwn(ZAHLSTATUS, status)) throw fehler(422, 'Nur „bezahlt“ und „zurückgebucht“ lassen sich melden', 'status_unbekannt');
  if (!ZAHLSTATUS[status].includes(f.status)) throw konfliktFehler(`Aus dem Status ${f.status} lässt sich nicht „${status}“ melden`, 'status_unzulaessig');
  await daten.statusSetzen(c, { id, status, jetzt: ctx.jetzt });
  await verlauf(ctx, c, { id, von: f.status, nach: status, grund: 'Rückmeldung der Anwendung' });
  return forderungSicht(await daten.forderungLesen(c, id));
});



// Jobs des Moduls (Worker) und Abrechnung: die öffentliche Schnittstelle bleibt dienst.js
export { elternZahlungenPruefen, elternZahlungUebernehmen, mandateTageslauf, monatsabrechnung, umsaetzeAbrufen, zahlungserinnerungen } from './abrechnung.js';
export { finanzMigration } from './zahlung.js';

/**
 * Passt den Betrag einer Forderung nach einer Änderung an: unbezahlt wird storniert und neu erzeugt, bezahlt wird nachgefordert (mehr)
 * bzw. erstattet und neu erzeugt (weniger). `anlass` wie bei forderungErzeugen, mit betrag_cent. Gibt die wirksame Forderung oder null zurück.
 */
export async function forderungAnpassen(ctx, db, anlass, { grund }) {
  verlangeTransaktion(db, 'finanzen.forderungAnpassen');
  const alt = await daten.forderungZuBezug(db, { bezugArt: anlass.bezug_art, bezugId: anlass.bezug_id, art: anlass.art, modul: anlass.modul ?? null });
  if (!alt) return forderungErzeugen(ctx, db, anlass);
  if (alt.betrag_cent === anlass.betrag_cent) return alt;
  if (STORNIERBAR.includes(alt.status)) {
    await forderungStornieren(ctx, db, { id: alt.id, grund });
    return forderungErzeugen(ctx, db, anlass);
  }
  const nr = (await daten.anzahlZuBezug(db, { bezugArt: anlass.bezug_art, bezugId: anlass.bezug_id, art: anlass.art })) + 1;
  if (anlass.betrag_cent > alt.betrag_cent) return forderungErzeugen(ctx, db, { ...anlass, modul: `nachtrag${nr}`, betrag_cent: anlass.betrag_cent - alt.betrag_cent });
  await forderungErstatten(ctx, db, { id: alt.id, grund });
  return forderungErzeugen(ctx, db, { ...anlass, modul: `neu${nr}` });
}

/** Alle wirksamen Forderungen zu einem Bezug (zum Anzeigen und Erlassen). */
export const forderungenVon = (_ctx, db, { bezug_art, bezug_id }) => daten.forderungenAktivZuBezug(db, { bezugArt: bezug_art, bezugId: bezug_id });

// ---- Super-Admin-Konsole (module/admin) ----
export async function adminOffeneForderungen(ctx, db) {
  konsolenCtx(ctx);
  return daten.offeneForderungenSumme(db);
}

// ---- Preise der Plattformnutzung je Anwendung: nur für die Super-Admin-Konsole, Audit schreibt der Aufrufer in derselben Transaktion ----
export async function adminAnwendungspreise(ctx, db) { konsolenCtx(ctx); return daten.anwendungspreiseLesen(db); }
/** Gültige Preise am Stichtag als { schluessel: preis_cent }; eine Anwendung ohne Eintrag fehlt und wird nicht abgerechnet. */
export async function adminAnwendungspreiseZum(ctx, db, { datum }) {
  konsolenCtx(ctx);
  return Object.fromEntries((await daten.anwendungspreiseZum(db, datum)).map((p) => [p.anwendung, p.preis_cent]));
}
export async function adminAnwendungspreisSetzen(ctx, db, { anwendung, preis_cent, gueltig_ab }) {
  konsolenCtx(ctx); verlangeTransaktion(db, 'adminAnwendungspreisSetzen');
  const alt = (await daten.anwendungspreiseLesen(db)).find((p) => p.anwendung === anwendung && p.gueltig_ab === gueltig_ab) || null;
  return { alt, neu: await daten.anwendungspreisSetzen(db, { anwendung, preis_cent, gueltig_ab, von: ctx.benutzer.id, jetzt: ctx.jetzt }) };
}
export async function adminAnwendungspreisLoeschen(ctx, db, { id }) {
  konsolenCtx(ctx); verlangeTransaktion(db, 'adminAnwendungspreisLoeschen');
  const alt = await daten.anwendungspreisLoeschen(db, id);
  if (!alt) throw nichtGefundenFehler();
  return alt;
}
/** Öffentliche Preise je Anwendung zu einem Tag (Portal: Anzeige vor der Buchung). */
export async function anwendungspreiseZum(_ctx, db, { datum }) {
  return Object.fromEntries((await daten.anwendungspreiseZum(db, datum)).map((p) => [p.anwendung, p.preis_cent]));
}

// Turniere & Events: Kosten je Turnier (Preise je Stufe, Abrechnung am Turniertag)
export { STUFEN as TURNIER_STUFEN, turnierBetrag, adminTurnierpreise, adminTurnierpreisSetzen, adminTurnierpreisLoeschen, turnierAbrechnen } from './turniere.js';
