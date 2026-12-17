import { inTransaktion } from '../../db.js';
import { fehler, nichtGefundenFehler } from '../../errors.js';
import * as audit from '../audit/dienst.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import { konsolenCtx, listenbereich, rollentraeger, verlange, verlangeAuf } from '../rechte/dienst.js';
import * as daten from './daten.js';

// DB-Invariante → fachlicher Fehler (AD-4)
const VERSTOSS = {
  verein_braucht_kreis: [422, 'Ein Verein braucht einen Kreis', 'verein_braucht_kreis'],
  ebenenfolge_verletzt: [422, 'Die Ebenenfolge DJB › Landesverband › Bezirk › Kreis › Verein ist nicht eingehalten', 'ebenenfolge_verletzt'],
  frist_ebene_unzulaessig: [422, 'Nur der DJB und Landesverbände setzen Fristen', 'frist_ebene_unzulaessig'],
  verbaende_ein_dachverband_uq: [409, 'Es gibt schon einen Dachverband', 'dachverband_vorhanden'],
  verbaende_name_uq: [409, 'Der Name ist schon vergeben', 'name_vergeben'],
  vereine_name_uq: [409, 'Der Name ist schon vergeben', 'name_vergeben'],
};

/** Transaktion, in der Verstöße gegen DB-Invarianten als fachliche Fehler ankommen. */
async function schreibe(db, fn) {
  try {
    return await inTransaktion(db, fn);
  } catch (e) {
    const v = Object.hasOwn(VERSTOSS, e.constraint ?? '') && VERSTOSS[e.constraint];
    throw v ? fehler(...v) : e;
  }
}

const pruefeVersion = (zeile, version) => {
  if (!zeile) throw nichtGefundenFehler();
  if (zeile.aenderungs_nr !== version) throw fehler(412, 'Der Datensatz wurde inzwischen geändert', 'version_veraltet');
};
const ohneVersion = ({ aenderungs_nr: _weg, ...rest }) => rest;

export async function baumLesen(ctx, db) {
  verlange(ctx, 'verbandsbaum:LESEN');
  return { verbaende: await daten.alleVerbaende(db), vereine: await daten.alleVereine(db) };
}

export function verbandAnlegen(ctx, db, { name, kurzname = null, typ, uebergeordnet_id = null }) {
  verlange(ctx, 'verbandsbaum:AENDERN', { global: true });
  return schreibe(db, async (c) => {
    const neu = await daten.verbandAnlegen(c, { name, kurzname, typ, uebergeordnet_id, geaendert_von: ctx.benutzer?.id });
    await audit.schreiben(ctx, c, { aktion: 'verband_angelegt', objekt_art: 'verband', objekt_id: neu.id, neu: ohneVersion(neu) });
    return neu;
  });
}

export function verbandAendern(ctx, db, { id, version, aenderung }) {
  verlange(ctx, 'verbandsbaum:AENDERN', { global: true });
  return schreibe(db, async (c) => {
    const alt = await daten.verbandSperren(c, id);
    pruefeVersion(alt, version);
    const neu = await daten.verbandAendern(c, { ...alt, ...aenderung, id, geaendert_von: ctx.benutzer?.id });
    await audit.schreiben(ctx, c, { aktion: 'verband_geaendert', objekt_art: 'verband', objekt_id: id, alt: ohneVersion(alt), neu: ohneVersion(neu) });
    return neu;
  });
}

export function vereinAnlegen(ctx, db, { name, kurzname = null, vereinsnummer = null, ort = null, verband_id = null }) {
  verlange(ctx, 'verbandsbaum:AENDERN', { global: true });
  return schreibe(db, async (c) => {
    const neu = await daten.vereinAnlegen(c, { name, kurzname, vereinsnummer, ort, verband_id, geaendert_von: ctx.benutzer?.id });
    await audit.schreiben(ctx, c, { aktion: 'verein_angelegt', objekt_art: 'verein', objekt_id: neu.id, neu: ohneVersion(neu) });
    return neu;
  });
}

/** FR-2: beide Landesverbände erfahren vom Wechsel; innerhalb eines Landesverbands niemand. */
async function meldeVerbandswechsel(ctx, c, verein, altLv) {
  const neuLv = await daten.landesverbandVon(c, verein.id);
  if (altLv?.id === neuLv?.id) return;
  const lvs = [altLv, neuLv].filter(Boolean);
  const empfaenger = await rollentraeger(ctx, c, { verband_ids: lvs.map((v) => v.id), rolle: 'lv_admin' });
  await benachrichtigung.senden(ctx, c, {
    empfaenger, art: 'verein_verbandswechsel', daten: { verein: verein.name, alt: altLv?.name ?? 'ohne Verband', neu: neuLv?.name ?? 'ohne Verband' },
  });
}

/** DokuMe-Vereinsnummer des Vereins oder null (Brücke für den DokuMe-Import im Altcode). */
/** Zeitpunkt des letzten DokuMe-Imports (Date|null) bzw. merken (Migration 061). In der Transaktion des Aufrufers. */
export const dokumeImportStand = (ctx, c, { verein_id }) => daten.dokumeImportStand(c, verein_id);
export const dokumeImportMerken = (c, { verein_id, jetzt }) => daten.dokumeImportMerken(c, verein_id, jetzt);
export const dokumeProfilLesen = async (db, verein_id) => (await daten.dokumeVerein(db, verein_id))?.dokume_profil ?? null;
/** Erste Verknüpfung mit DokuMe (danach fest); dieselbe Nummer an einem anderen Verein → 409. In der Transaktion des Aufrufers. */
export async function dokumeProfilVerknuepfen(c, { verein_id, profil }) {
  if (await daten.dokumeProfilBelegt(c, { profil, id: verein_id })) throw fehler(409, 'Dieser DokuMe-Verein ist schon mit einem anderen Verein verknüpft', 'dokume_profil_vergeben');
  await daten.dokumeProfilSetzen(c, { id: verein_id, profil });
}
/** GET /v2/dokume/verein (Anwendungen) → { verein_id, name, dokume_profil|null } */
export async function dokumeVereinLesen(ctx, db, { verein_id }) {
  if (!(ctx.rechte.anwendung_vereine || []).includes(verein_id)) throw fehler(403, 'Dieser Verein ist der Anwendung nicht freigegeben', 'verein_nicht_freigegeben');
  if (!(ctx.rechte.app_scopes || []).includes('vereine:lesen')) throw fehler(403, 'Dafür fehlt die Berechtigung', 'scope_fehlt');
  const v = await daten.dokumeVerein(db, verein_id);
  if (!v) throw nichtGefundenFehler('Verein nicht gefunden');
  return { verein_id: v.id, name: v.name, dokume_profil: v.dokume_profil ?? null };
}

/** Verein zur DokuMe-Vereinsnummer (oder undefined). In der Transaktion des Aufrufers. */
export const vereinZuDokume = (ctx, c, { dokume_profil }) => daten.vereinZuDokume(c, dokume_profil);
/**
 * Ein Verein hängt an einem Kreis (Dachverband → Landesverband → Bezirk → Kreis). DokuMe nennt nur das Landesverbands-Kürzel (z. B. NW):
 * der Verein kommt in den Sammel-Kreis „Ohne Kreis (DokuMe, NW)“ unter „Ohne Bezirk (DokuMe, NW)“; fehlende Ebenen werden angelegt.
 * Der Landesverband hängt ihn später in seinen Kreis um.
 */
async function sammelKreis(ctx, c, lv) {
  const tag = String(lv || 'ohne LV').trim().toUpperCase();
  const dach = await daten.verbandFinden(c, { typ: 'dachverband' });
  if (!dach) throw fehler(409, 'Kein Dachverband angelegt – bitte den Betreiber kontaktieren', 'verband_fehlt');
  const ebene = async (typ, name, kurzname, oben) => {
    const da = await daten.verbandFinden(c, { typ, ...(kurzname ? { kurzname } : { name }), uebergeordnet_id: oben });
    if (da) return da;
    const neu = await daten.verbandAnlegen(c, { name, kurzname, typ, uebergeordnet_id: oben, geaendert_von: null });
    await audit.schreiben(ctx, c, { aktion: 'verband_angelegt', objekt_art: 'verband', objekt_id: neu.id, neu: { ...ohneVersion(neu), quelle: 'dokume' } });
    return neu.id;
  };
  const lvId = await daten.verbandFinden(c, { typ: 'landesverband', kurzname: tag }) || await ebene('landesverband', `Landesverband ${tag} (DokuMe)`, tag, dach);
  const bezirk = await ebene('bezirk', `Ohne Bezirk (DokuMe, ${tag})`, null, lvId);
  return ebene('kreis', `Ohne Kreis (DokuMe, ${tag})`, null, bezirk);
}

/** Registrierung über DokuMe: Verein aus DokuMe anlegen; der Aufrufer hat den DokuMe-Administrator geprüft. In seiner Transaktion. */
export async function vereinAusDokumeAnlegen(ctx, c, { name, vereinsnummer = null, dokume_profil, lv = null }) {
  const verband_id = await sammelKreis(ctx, c, lv);
  const neu = await daten.vereinAusDokume(c, { name, vereinsnummer, dokume_profil, verband_id });
  await audit.schreiben(ctx, c, { aktion: 'verein_angelegt', objekt_art: 'verein', objekt_id: neu.id, neu: { ...ohneVersion(neu), quelle: 'dokume' } });
  return neu;
}

export function vereinAendern(ctx, db, { id, version, aenderung }) {
  verlange(ctx, 'verbandsbaum:AENDERN', { global: true });
  return schreibe(db, async (c) => {
    const alt = await daten.vereinSperren(c, id);
    pruefeVersion(alt, version);
    const altLv = await daten.landesverbandVon(c, id);
    const neu = await daten.vereinAendern(c, { ...alt, ...aenderung, id, geaendert_von: ctx.benutzer?.id });
    const wechsel = alt.verband_id !== neu.verband_id;
    await audit.schreiben(ctx, c, { aktion: wechsel ? 'verein_verbandswechsel' : 'verein_geaendert', objekt_art: 'verein', objekt_id: id, alt: ohneVersion(alt), neu: ohneVersion(neu) });
    if (wechsel) await meldeVerbandswechsel(ctx, c, neu, altLv);
    return neu;
  });
}

/** Liegt ein Verband oder Verein unter (oder gleich) einem Verband? */
export const liegtUnter = (_ctx, db, { nachfahr_id, vorfahr_id }) => daten.pfadVorhanden(db, vorfahr_id, nachfahr_id);

/** Einzige Fristauflösung (AD-11). `verband_id` darf auch ein Verein sein. Liefert { art, wert, einheit, quelle_verband_id }. */
export async function fristFuer(_ctx, db, { art, verband_id }) {
  const [frist] = await daten.fristenAufloesen(db, { art, verbandId: verband_id });
  if (!frist) throw new Error(`Unbekannte Fristart: ${art}`);
  return frist;
}

export async function fristenLesen(ctx, db, { verband_id }) {
  verlange(ctx, 'fristen:LESEN');
  if (!await daten.verbandLesen(db, verband_id)) throw nichtGefundenFehler();
  return { fristen: await daten.fristenAufloesen(db, { art: null, verbandId: verband_id }) };
}

/** DJB setzt den Standard, ein Landesverband überschreibt für sein Gebiet. */
export async function fristSetzen(ctx, db, { verband_id, art, wert }) {
  await verlangeAuf(ctx, db, 'fristen:AENDERN', { verbaende: [verband_id] });
  return schreibe(db, async (c) => {
    const ziel = await daten.verbandLesen(c, verband_id);
    if (!ziel) throw nichtGefundenFehler();
    const standard = await daten.fristArtSperren(c, art);
    if (!standard) throw nichtGefundenFehler();
    const verbandId = ziel.typ === 'dachverband' ? null : verband_id;
    const alt = await daten.fristLesen(c, art, verbandId);
    const { id, ...neu } = await daten.fristSetzen(c, { art, verbandId, wert, einheit: standard.einheit });
    await audit.schreiben(ctx, c, { aktion: 'frist_geaendert', objekt_art: 'frist', objekt_id: id, alt: alt && { art, verband_id, ...alt }, neu: { art, verband_id, ...neu } });
    return { art, ...neu, quelle_verband_id: verbandId };
  });
}

/** Vereine, die der Benutzer im aktiven Kontext lesen darf (genau die Zeilen, die vereinLesen erlaubt). */
export const vereineLesen = async (ctx, db) => ({ vereine: await daten.vereineImBereich(db, listenbereich(ctx, 'vereine:LESEN')) });

export async function vereinLesen(ctx, db, { id }) {
  await verlangeAuf(ctx, db, 'vereine:LESEN', { vereine: [id] });
  const verein = await daten.vereinLesen(db, id);
  if (!verein) throw nichtGefundenFehler();
  return verein;
}

/** Für andere Module, ohne eigene Rechteprüfung: der Aufrufer hat das Ziel schon geprüft. */
export const vereinFuer = (_ctx, db, { id }) => daten.vereinLesen(db, id);
export const landesverbandVon = (_ctx, db, { verein_id }) => daten.landesverbandVon(db, verein_id);
export const vereinLandVon = async (_ctx, db, { id }) => (await daten.vereinLand(db, id))?.land ?? null;
/** Für andere Module: die aufgelösten Vereine unter einem Verband (id, name, aufgeloest_am); der Aufrufer hat den Verband schon geprüft. */
export const aufgeloesteVereineImTeilbaum = (_ctx, db, { verband_id }) => daten.aufgeloesteVereineImTeilbaum(db, verband_id);
/** Für andere Module: Vereine, die keinem Kreis zugeordnet sind (Voraussetzung der Migration). */
export const vereineOhneKreis = (_ctx, db) => daten.vereineOhneKreis(db);
/** Für andere Module: alle Vereine unter einem Verband (auch tiefer); der Aufrufer hat den Verband schon geprüft. */
export const vereineImTeilbaum = (_ctx, db, { verband_id }) => daten.vereineImTeilbaum(db, verband_id);

export const verbandFuer = (_ctx, db, { id }) => daten.verbandLesen(db, id);

// ---- Super-Admin-Konsole (module/admin) ----
const abschnitt = ({ limit = 50, offset = 0, suche = null, ids = null }) => ({ limit, offset, suche, ids });
export async function adminVereineLesen(ctx, db, p = {}) {
  konsolenCtx(ctx);
  return daten.adminVereine(db, abschnitt(p));
}
export async function adminVerbaendeLesen(ctx, db, p = {}) {
  konsolenCtx(ctx);
  return daten.adminVerbaende(db, abschnitt(p));
}
export async function adminVereineZaehlen(ctx, db) {
  konsolenCtx(ctx);
  return daten.vereineZaehlen(db);
}
/** Oberster Verband (Dachverband): Empfänger der Plattformabrechnung. */
export async function adminWurzelverband(ctx, db) {
  konsolenCtx(ctx);
  return (await daten.wurzelVerband(db)) ?? null;
}
