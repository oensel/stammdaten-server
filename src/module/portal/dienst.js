// Portal auf hajime-pro.de: Dashboard und Modulbuchung für Vereinsmitglieder (Oberfläche unter GET /portal).
// Liest nur über die Dienste anderer Module (AD-1).
import { nichtGefundenFehler, ungueltigFehler } from '../../errors.js';
import { darf } from '../rechte/dienst.js';
import * as zugang from '../zugang/dienst.js';
import * as organisation from '../organisation/dienst.js';
import * as personen from '../personen/dienst.js';
import * as finanzen from '../finanzen/dienst.js';

/** Sprechende Namen der Module im Portal (die Apps behalten ihre Produktnamen). */
export const MODULNAMEN = Object.freeze({
  'dojo-master-pro': 'Verwaltung & Finanzen',
  'hajime-pro': 'Turnier- und Event-Manager',
  'kyu-manager-pro': 'Training & Prüfung',
});

const tag = (ctx) => ctx.jetzt.toISOString().slice(0, 10);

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
  return {
    vereine,
    verein: vereine.find((v) => v.verein_id === id) ?? { verein_id: id, rolle: null, name: null },
    darf_buchen: darf(ctx, 'vereine:AENDERN', { vereine: [id] }),
    module: module.map((m) => ({ ...m, name: MODULNAMEN[m.schluessel], preis_cent: preise[m.schluessel] ?? null })),
    kennzahlen: { mitglieder },
  };
}

/** Bucht genau die genannten Module für den aktiven Verein; der Preis muss bestätigt sein. */
export async function moduleSetzen(ctx, db, { module, bestaetigt }) {
  if (ctx.kontext?.art !== 'verein') throw nichtGefundenFehler();
  if (bestaetigt !== true) throw ungueltigFehler('Die kostenpflichtige Buchung muss bestätigt werden', 'bestaetigung_fehlt');
  return zugang.vereinsModuleSetzen(ctx, db, { verein_id: ctx.kontext.id, module });
}
