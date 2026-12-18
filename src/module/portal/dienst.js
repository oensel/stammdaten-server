// Portal auf hajime-pro.de: Dashboard und Modulbuchung für Vereinsmitglieder (Oberfläche unter GET /portal).
// Liest nur über die Dienste anderer Module (AD-1).
import { nichtGefundenFehler, ungueltigFehler } from '../../errors.js';
import { darf } from '../rechte/dienst.js';
import * as zugang from '../zugang/dienst.js';
import * as organisation from '../organisation/dienst.js';
import * as personen from '../personen/dienst.js';
import * as finanzen from '../finanzen/dienst.js';
import * as graduierung from '../graduierung/dienst.js';

/** Sprechende Namen der Module im Portal (die Apps behalten ihre Produktnamen). */
export const MODULNAMEN = Object.freeze({
  'dojo-master-pro': 'Verwaltung & Finanzen',
  'hajime-pro': 'Turnier- und Event-Manager',
  'kyu-manager-pro': 'Training & Prüfung',
});

/** Reihenfolge der Kacheln: Verwaltung & Finanzen (volle Breite) oben, darunter Training & Prüfung und daneben der Turnier- und Event-Manager. */
export const REIHENFOLGE = Object.freeze(['dojo-master-pro', 'kyu-manager-pro', 'hajime-pro']);
const rang = (s) => { const i = REIHENFOLGE.indexOf(s); return i < 0 ? REIHENFOLGE.length : i; };

const tag = (ctx) => ctx.jetzt.toISOString().slice(0, 10);

/** Eine Kennzahl, die das Konto nicht sehen darf (404 aus dem Dienst), fehlt einfach. */
const sofernErlaubt = async (lesen) => { try { return await lesen(); } catch (e) { if (e?.status === 404) return null; throw e; } };

/** Kennzahlen je gebuchtem Modul aus den Stammdaten; jede Zahl prüft das Recht im Dienst des besitzenden Moduls. */
const MODULDATEN = {
  'dojo-master-pro': async (ctx, db, id, mitglieder) => {
    const [forderungen, antraege] = await Promise.all([
      sofernErlaubt(async () => (await finanzen.vereinsforderungenLesen(ctx, db, { verein_id: id, status: 'offen' })).forderungen),
      sofernErlaubt(async () => (await personen.antraegeLesen(ctx, db, { verein_id: id, status: 'offen' })).antraege),
    ]);
    return [
      { titel: 'Mitglieder', wert: mitglieder },
      { titel: 'Offene Forderungen', wert: forderungen?.length ?? null, cent: forderungen ? forderungen.reduce((s, f) => s + (Number(f.betrag_cent) || 0), 0) : null },
      { titel: 'Offene Aufnahmeanträge', wert: antraege?.length ?? null },
    ];
  },
  'kyu-manager-pro': async (ctx, db, id) => {
    const [gruppen, pruefungen, lernzugaenge] = await Promise.all([
      sofernErlaubt(async () => (await personen.gruppenLesen(ctx, db, { verein_id: id })).gruppen),
      sofernErlaubt(async () => (await graduierung.pruefungenLesen(ctx, db, { verein_id: id })).pruefungen),
      sofernErlaubt(() => zugang.lernzugaengeAnzahl(ctx, db, { verein_id: id })),
    ]);
    const jahr = tag(ctx).slice(0, 4);
    const datum = (p) => String(p.datum ?? p.termin ?? '').slice(0, 10);
    return [
      { titel: 'Trainingsgruppen', wert: gruppen?.length ?? null },
      { titel: 'Anstehende Prüfungen', wert: pruefungen ? pruefungen.filter((p) => datum(p) >= tag(ctx)).length : null },
      { titel: `Prüfungen ${jahr}`, wert: pruefungen ? pruefungen.filter((p) => datum(p).startsWith(jahr)).length : null },
      { titel: 'Lernzugänge', wert: lernzugaenge },
    ];
  },
};

/**
 * Verwaltung & Finanzen: was der Stammdaten-Server zur Übersicht beiträgt (ablaufende Lizenzen; anstehende Prüfungen,
 * wenn Training & Prüfung gebucht ist). Kalender, Anträge, Anwärter und Mails holt das Portal direkt aus Dojo Master Pro,
 * Turniere aus dem Turnier-Manager. null = das Konto darf es nicht sehen.
 */
async function verwaltungAusStammdaten(ctx, db, id, gebucht) {
  const [lizenzen, pruefungen] = await Promise.all([
    sofernErlaubt(() => personen.ablaufendeLizenzenImVerein(ctx, db, { verein_id: id, tage: 90 })),
    gebucht.has('kyu-manager-pro')
      ? sofernErlaubt(async () => (await graduierung.pruefungenLesen(ctx, db, { verein_id: id })).pruefungen
        .filter((p) => p.datum && p.datum >= tag(ctx) && !['abgesagt', 'korrigiert'].includes(p.status))
        .sort((a, b) => a.datum.localeCompare(b.datum))
        .map((p) => ({ datum: p.datum, titel: p.titel || `${String(p.art).toUpperCase()}-Prüfung`, ort: p.ort ?? null })))
      : null,
  ]);
  return { lizenzen, pruefungen };
}

/** Übersicht für den aktiven Verein (X-Verein oder Standardverein des Kontos). */
export async function uebersicht(ctx, db) {
  if (!ctx.benutzer) throw nichtGefundenFehler();
  const eigene = await zugang.eigeneVereine(ctx, db);
  const vereine = (await Promise.all(eigene.map(async (z) => ({ verein_id: z.verein_id, rolle: z.rolle, name: (await organisation.vereinFuer(ctx, db, { id: z.verein_id }))?.name ?? null }))))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'de'));
  const id = ctx.kontext?.art === 'verein' ? ctx.kontext.id : null;
  if (!id) return { vereine, verein: null, darf_buchen: false, module: [], kennzahlen: {} };
  const [module, preise, mitglieder] = await Promise.all([
    zugang.vereinsModuleLesen(ctx, db, { verein_id: id }),
    finanzen.anwendungspreiseZum(ctx, db, { datum: tag(ctx) }),
    personen.mitgliederAnzahl(ctx, db, { verein_id: id }),
  ]);
  const gebucht = new Set(module.filter((m) => m.gebucht).map((m) => m.schluessel));
  return {
    vereine,
    verwaltung: gebucht.has('dojo-master-pro') ? await verwaltungAusStammdaten(ctx, db, id, gebucht) : null,
    verein: vereine.find((v) => v.verein_id === id) ?? { verein_id: id, rolle: null, name: null },
    darf_buchen: darf(ctx, 'vereine:AENDERN', { vereine: [id] }),
    module: await Promise.all([...module].sort((x, y) => rang(x.schluessel) - rang(y.schluessel)).map(async (m) => ({
      ...m, name: MODULNAMEN[m.schluessel], preis_cent: m.immer_aktiv ? null : preise[m.schluessel] ?? null,
      daten: m.gebucht && MODULDATEN[m.schluessel] ? (await MODULDATEN[m.schluessel](ctx, db, id, mitglieder)).filter((k) => k.wert !== null) : [],
    }))),
    kennzahlen: { mitglieder },
  };
}

/** Bucht genau die genannten Module für den aktiven Verein; der Preis muss bestätigt sein. */
export async function moduleSetzen(ctx, db, { module, bestaetigt }) {
  if (ctx.kontext?.art !== 'verein') throw nichtGefundenFehler();
  if (bestaetigt !== true) throw ungueltigFehler('Die kostenpflichtige Buchung muss bestätigt werden', 'bestaetigung_fehlt');
  return zugang.vereinsModuleSetzen(ctx, db, { verein_id: ctx.kontext.id, module });
}
