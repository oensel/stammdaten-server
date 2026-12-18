// Turniere & Events: Kosten je Turnier (Preisliste hajime-pro.de/preise). Die Preise je Stufe pflegt die Stammdaten-Konsole,
// die App (Hajime Pro) meldet jedes Turnier am Turniertag mit Stufe und Teilnehmerzahl; daraus entsteht höchstens eine Forderung
// des Dachverbands an den ausrichtenden Verein.
import { inTransaktion, verlangeTransaktion } from '../../db.js';
import { sha256 } from '../../passwords.js';
import { konfliktFehler, nichtGefundenFehler, verbotenFehler } from '../../errors.js';
import * as audit from '../audit/dienst.js';
import * as organisation from '../organisation/dienst.js';
import { konsolenCtx } from '../rechte/dienst.js';
import * as daten from './daten.js';
import { forderungErzeugen } from './dienst.js';

export const STUFEN = Object.freeze(['randori', 'dojo', 'shiai', 'arena']);
export const SCOPE = 'turniere:abrechnen';

/**
 * Betrag eines Turniers in Cent. roh: Grundpauschale + Teilnehmer × Preis, höchstens der Preisdeckel je Turnier.
 * Ab dem n-ten kostenpflichtigen Turnier des Kalenderjahres (dieses mitgezählt) gilt der Rabatt; der Jahresdeckel der Stufe
 * begrenzt die Summe aller Turnierbeträge des Vereins im Jahr (dieses eingeschlossen).
 */
export function turnierBetrag(preis, { teilnehmer, kostenpflichtigBisher = 0, summeBisherCent = 0 }) {
  let roh = preis.grund_cent + preis.je_teilnehmer_cent * teilnehmer;
  if (preis.deckel_turnier_cent != null) roh = Math.min(roh, preis.deckel_turnier_cent);
  let betrag = roh;
  if (roh > 0 && preis.rabatt_ab_turnier != null && kostenpflichtigBisher + 1 >= preis.rabatt_ab_turnier) betrag = Math.round(roh * (100 - preis.rabatt_prozent) / 100);
  if (preis.deckel_jahr_cent != null) betrag = Math.max(0, Math.min(betrag, preis.deckel_jahr_cent - summeBisherCent));
  return { roh_cent: roh, betrag_cent: betrag };
}

/** Feste Bezugs-ID aus Anwendung und Turnier: eine Wiederholung trifft dieselbe Forderung. */
const bezugVon = (anwendung, ref) => { const h = sha256(`turnier:${anwendung}:${ref}`); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };

// ---- Konsole: Preise je Stufe; Audit schreibt der Aufrufer (admin) in derselben Transaktion ----
export async function adminTurnierpreise(ctx, db) { konsolenCtx(ctx); return daten.turnierpreiseLesen(db); }
export async function adminTurnierpreisSetzen(ctx, db, preis) {
  konsolenCtx(ctx); verlangeTransaktion(db, 'adminTurnierpreisSetzen');
  const alt = (await daten.turnierpreiseLesen(db)).find((p) => p.stufe === preis.stufe && p.gueltig_ab === preis.gueltig_ab) || null;
  return { alt, neu: await daten.turnierpreisSetzen(db, { ...preis, von: ctx.benutzer.id, jetzt: ctx.jetzt }) };
}
export async function adminTurnierpreisLoeschen(ctx, db, { id }) {
  konsolenCtx(ctx); verlangeTransaktion(db, 'adminTurnierpreisLoeschen');
  const alt = await daten.turnierpreisLoeschen(db, id);
  if (!alt) throw nichtGefundenFehler();
  return alt;
}

/**
 * POST /v2/turniere/abrechnung (Client-Credentials der App, Scope turniere:abrechnen). Idempotent je Anwendung und Turnier:
 * eine Wiederholung liefert die bestehende Abrechnung unverändert. Betrag 0 (Randori, Jahresdeckel erreicht) erzeugt keine Forderung,
 * zählt aber für den Jahresstand.
 */
export async function turnierAbrechnen(ctx, db, { turnier_ref, bezeichnung = null, verein_id, turniertag, stufe, teilnehmer }) {
  if (!(ctx.rechte.app_scopes || []).includes(SCOPE)) throw verbotenFehler('Dafür fehlt die Berechtigung', 'scope_fehlt');
  const anwendung = ctx.anwendung;
  return inTransaktion(db, async (c) => {
    if (!(await organisation.vereinFuer(ctx, c, { id: verein_id }))) throw nichtGefundenFehler('Verein nicht gefunden');
    await daten.turnierAbrechnungenSperren(c, verein_id);
    const vorhanden = await daten.turnierAbrechnungLesen(c, { anwendung, turnierRef: turnier_ref });
    if (vorhanden) return { ...vorhanden, neu: false };
    const preis = await daten.turnierpreisZum(c, { stufe, datum: turniertag });
    if (!preis) throw konfliktFehler(`Für die Stufe ${stufe} gibt es am ${turniertag} keinen Preis`, 'kein_turnierpreis');
    if (preis.max_teilnehmer != null && teilnehmer > preis.max_teilnehmer) {
      throw konfliktFehler(`Die Stufe ${stufe} erlaubt höchstens ${preis.max_teilnehmer} Teilnehmer`, 'stufe_zu_klein');
    }
    const stand = await daten.turnierJahresstand(c, { vereinId: verein_id, jahr: Number(turniertag.slice(0, 4)) });
    const { roh_cent, betrag_cent } = turnierBetrag(preis, { teilnehmer, kostenpflichtigBisher: stand.kostenpflichtig, summeBisherCent: stand.summe_cent });
    const forderung = betrag_cent > 0 ? await forderungErzeugen(ctx, c, {
      art: 'turniernutzung', bezug_art: 'turnier', bezug_id: bezugVon(anwendung, turnier_ref), zahler: { art: 'verein', id: verein_id },
      verein_id, datum: turniertag, modul: anwendung, betrag_cent,
    }) : null;
    const a = await daten.turnierAbrechnungAnlegen(c, {
      anwendung, turnierRef: turnier_ref, bezeichnung, vereinId: verein_id, turniertag, stufe, teilnehmer, rohCent: roh_cent, betragCent: betrag_cent, forderungId: forderung?.id ?? null,
    });
    await audit.schreiben(ctx, c, { aktion: 'turnier_abgerechnet', objekt_art: 'turnier_abrechnung', objekt_id: a.id, neu: a });
    return { ...a, neu: true };
  });
}
