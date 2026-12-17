import { inTransaktion, verlangeTransaktion } from '../../db.js';
import { konfliktFehler, fehler, nichtGefundenFehler } from '../../errors.js';
import * as audit from '../audit/dienst.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import { fristFuer } from '../organisation/dienst.js';
import { darf, datenfilterNachIds, kennt, konsolenCtx, ladeZiel } from '../rechte/dienst.js';
import * as daten from './daten.js';

const VERSTOSS = {
  lizenz_aussetzung_ueberlappt: [409, 'Die Aussetzung überschneidet sich mit einer anderen', 'aussetzung_ueberlappt'],
  lizenzen_art_nummer_uq: [409, 'Diese Nummer ist für die Lizenzart schon vergeben', 'nummer_vergeben'],
  lizenzen_person_id_fkey: [404, 'Nicht gefunden', 'nicht_gefunden'],
  lizenzen_gilt_in_verband_id_fkey: [404, 'Nicht gefunden', 'nicht_gefunden'],
  lizenzen_fuer_verein_id_fkey: [404, 'Nicht gefunden', 'nicht_gefunden'],
  lizenzarten_schluessel_key: [409, 'Diesen Schlüssel gibt es schon', 'schluessel_vorhanden'],
};
async function schreibe(db, fn) {
  try {
    return await inTransaktion(db, fn);
  } catch (e) {
    const v = Object.hasOwn(VERSTOSS, e.constraint ?? '') && VERSTOSS[e.constraint];
    throw v ? fehler(...v) : e;
  }
}

/** Der Katalog ist für jeden angemeldeten Benutzer lesbar. */
export async function lizenzartenLesen(_ctx, db) {
  return { lizenzarten: await daten.artenLesen(db) };
}

/** Wer pflegt? DJB (Dachverband) und Landesverbände, jeweils mit dem eigenen Verband als Eigentümer; sonst 404. */
async function pflegender(ctx, db, recht) {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  if (!darf(ctx, recht, await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] }))) throw nichtGefundenFehler();
  return { verbandId: ctx.kontext.id, istDjb: ctx.kontext.id === await daten.dachverbandId(db) };
}

const pruefeArt = (a, istDjb) => {
  if (a.geltung === 'bundesweit' && !istDjb) throw fehler(422, 'Bundesweit gilt nur eine Lizenzart des DJB', 'geltung_unzulaessig');
  if (!istDjb && a.ausstellende_ebenen.includes('dachverband')) throw fehler(422, 'Der DJB als Aussteller ist Lizenzarten des DJB vorbehalten', 'ebene_unzulaessig');
};
const pruefeBerechtigungen = (berechtigungen) => {
  for (const b of berechtigungen) if (!kennt(b.recht)) throw fehler(422, `Unbekanntes Recht: ${b.recht}`, 'recht_unbekannt');
};

const VORGABE = { standard_laufzeit_monate: null, gradart: null, einmal_je_person: false, aussetzbar: false, im_abgleich: true, braucht_verein: false, hat_aztec_code: false, ausstellende_ebenen: [] };

export async function lizenzartAnlegen(ctx, db, { schluessel, berechtigungen = [], ...felder }) {
  const { verbandId, istDjb } = await pflegender(ctx, db, 'lizenz:ANLEGEN');
  const art = { ...VORGABE, ...felder };
  pruefeArt(art, istDjb);
  pruefeBerechtigungen(berechtigungen);
  return schreibe(db, async (c) => {
    const { id } = await daten.artAnlegen(c, { ...art, schluessel, verband_id: verbandId, von: ctx.benutzer.id });
    await daten.berechtigungenSetzen(c, { id, berechtigungen });
    const neu = await daten.artLesen(c, id);
    await audit.schreiben(ctx, c, { aktion: 'lizenzart_geaendert', objekt_art: 'lizenzart', objekt_id: id, neu });
    return neu;
  });
}

/** Eine bestehende Art: Eigentümer oder ein Verband darüber darf; Systemarten (ohne Eigentümer) pflegt nur der DJB. */
async function eigene(ctx, c, id, recht) {
  const art = await daten.artSperren(c, id);
  if (!art) throw nichtGefundenFehler();
  const djb = await daten.dachverbandId(c);
  if (ctx.kontext?.art !== 'verband' || !darf(ctx, recht, await ladeZiel(ctx, c, { verbaende: [art.verband_id ?? djb] }))) throw nichtGefundenFehler();
  return { art, istDjb: ctx.kontext.id === djb };
}

export const lizenzartAendern = (ctx, db, { id, version, aenderung }) => schreibe(db, async (c) => {
  const { art: alt, istDjb } = await eigene(ctx, c, id, 'lizenz:AENDERN');
  if (alt.aenderungs_nr !== version) throw fehler(412, 'Der Datensatz wurde inzwischen geändert', 'version_veraltet');
  const { berechtigungen, ...felder } = aenderung;
  const neu = { ...alt, ...felder };
  pruefeArt(neu, istDjb);
  if (berechtigungen) pruefeBerechtigungen(berechtigungen);
  await daten.artAendern(c, { ...neu, id, von: ctx.benutzer.id });
  if (berechtigungen) await daten.berechtigungenSetzen(c, { id, berechtigungen });
  const aktuell = await daten.artLesen(c, id);
  await audit.schreiben(ctx, c, { aktion: 'lizenzart_geaendert', objekt_art: 'lizenzart', objekt_id: id, alt, neu: aktuell });
  return aktuell;
});

export const lizenzartLoeschen = (ctx, db, { id }) => schreibe(db, async (c) => {
  const { art } = await eigene(ctx, c, id, 'lizenz:AENDERN');
  if (await daten.lizenzenZuArt(c, id)) throw konfliktFehler('Zu dieser Lizenzart gibt es Lizenzen', 'lizenzart_in_verwendung');
  await daten.artLoeschen(c, { id, jetzt: ctx.jetzt, von: ctx.benutzer.id });
  await audit.schreiben(ctx, c, { aktion: 'lizenzart_geaendert', objekt_art: 'lizenzart', objekt_id: id, alt: art, grund: 'gelöscht' });
  return { id, geloescht: true };
});

/**
 * Rechtequellen aus gültigen Lizenzen des Benutzers (E104): je Lizenz eine Quelle mit den Berechtigungen der Art, im Bereich
 * des Geltungsverbands (bundesweit: der DJB). Die Pipeline reicht sie an die Rechteentscheidung weiter.
 */
export async function lizenzquellen(ctx, db, { personId, jetzt }) {
  if (!personId) return [];
  const zeilen = await daten.rechteDerPerson(db, { personId, tag: jetzt.toISOString().slice(0, 10) });
  if (!zeilen.length) return [];
  const djb = await daten.dachverbandId(db);
  const ids = [...new Set(zeilen.map((z) => z.datenfilter_id).filter(Boolean))];
  const filter = new Map((ids.length ? await datenfilterNachIds(ctx, db, { ids }) : []).map((f) => [f.id, f]));
  const nachLizenz = new Map();
  for (const z of zeilen) {
    const bereich = z.geltung === 'bundesweit' ? djb : z.gilt_in_verband_id;
    if (!bereich) continue; // Verbandslizenz ohne Geltungsbereich wirkt nirgends
    const q = nachLizenz.get(z.lizenz_id) ?? { schluessel: z.schluessel, bereich: { art: 'verband', id: bereich }, rechte: [], filter: {} };
    q.rechte.push(`${z.recht}:${z.operation}`);
    if (z.datenfilter_id) q.filter[`${z.recht}:${z.operation}`] = filter.get(z.datenfilter_id);
    nachLizenz.set(z.lizenz_id, q);
  }
  return [...nachLizenz.values()];
}

// ---- Ausstellen, Aussetzen, Widerrufen (FR-27) ----
const EBENEN = { 1: 'dachverband', 2: 'landesverband', 3: 'bezirk', 4: 'kreis' };
const tagVon = (d) => d.toISOString().slice(0, 10);
const plusMonate = (tag, n) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return tagVon(d); };
const plusTage = (tag, n) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return tagVon(d); };

/** Wirksam am Tag? Zeitraum, Widerruf und Aussetzung zählen; Abgelaufenes bleibt als Historie. */
export const wirksam = (l, tag) => !l.widerrufen_am && !l.geloescht_am && (!l.gueltig_von || l.gueltig_von <= tag) && (!l.gueltig_bis || l.gueltig_bis >= tag)
  && !l.aussetzungen.some((a) => a.von <= tag && (!a.bis || a.bis >= tag));
const lizenzSicht = (l, tag) => { const { geloescht_am, ...rest } = l; return { ...rest, wirksam: wirksam(l, tag) }; };

/** Lizenzen einer Person für den Aufrufer, der die Person schon lesen darf (das Modul personen prüft das). */
export async function lizenzenVon(ctx, db, { person_id, gradart = null }) {
  const tag = tagVon(ctx.jetzt);
  return { lizenzen: (await daten.lizenzenVon(db, person_id, gradart)).map((l) => lizenzSicht(l, tag)) };
}

/** Wettkampf-Lizenzen vieler Personen (Aufrufer hat die Personen schon geprüft): je Person Liste mit Zeitraum und Aussetzungen,
 *  damit die App die Gültigkeit am Turniertag selbst bestimmt. */
export const WETTKAMPF_ARTEN = ['judopass', 'wettkampflizenz', 'wettkampflizenz_einzel', 'wettkampflizenz_mannschaft'];
/**
 * Lizenzen der genannten Personen, die in den nächsten `tage` Tagen ablaufen. Ohne eigene Rechteprüfung:
 * der Aufrufer (personen.ablaufendeLizenzenImVerein) hat Mitgliedschaft und Leserecht bereits geprüft.
 */
export async function ablaufendeVon(ctx, db, { person_ids, tage = 90 }) {
  if (!person_ids.length) return [];
  const tag = tagVon(ctx.jetzt);
  return daten.ablaufendeLizenzenVon(db, { personIds: person_ids, bis: plusTage(tag, tage), tag });
}

export async function wettkampfLizenzen(ctx, db, { person_ids, arten = WETTKAMPF_ARTEN }) {
  const tag = tagVon(ctx.jetzt);
  const je = new Map();
  for (const l of await daten.lizenzenVieler(db, { personIds: person_ids, schluessel: arten })) {
    const { geloescht_am, widerrufen_am, widerruf_grund, aenderungs_nr, lizenzart_id, art_name, ...rest } = l;
    if (!je.has(l.person_id)) je.set(l.person_id, []);
    je.get(l.person_id).push({ ...rest, wirksam_heute: wirksam(l, tag) });
  }
  return je;
}

/** Der ausstellende Verband ist der aktive Verbandskontext; seine Ebene muss die Lizenzart erlauben. */
export async function lizenzAusstellen(ctx, db, { person_id, lizenzart_id, nummer = null, bezeichnung = null, gilt_in_verband_id = null, gueltig_von = null, gueltig_bis = null, fuer_verein_id = null, saison = null }) {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  if (!darf(ctx, 'lizenz:ANLEGEN', await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] }))) throw nichtGefundenFehler();
  return schreibe(db, async (c) => {
    const art = await daten.artLesen(c, lizenzart_id);
    if (!art) throw nichtGefundenFehler();
    const ebene = EBENEN[await daten.ebeneVon(c, ctx.kontext.id)];
    if (!art.ausstellende_ebenen.includes(ebene)) throw fehler(422, 'Diese Ebene darf die Lizenzart nicht ausstellen', 'aussteller_unzulaessig');
    if (art.geltung === 'verband') {
      if (!gilt_in_verband_id) throw fehler(422, 'Der Geltungsbereich fehlt', 'geltungsbereich_fehlt');
      if (!await daten.pfadVorhanden(c, ctx.kontext.id, gilt_in_verband_id)) throw fehler(422, 'Der Geltungsbereich liegt außerhalb deines Verbands', 'geltungsbereich_ausserhalb');
    } else if (gilt_in_verband_id) throw fehler(422, 'Diese Lizenzart gilt bundesweit', 'geltungsbereich_unzulaessig');
    if (art.braucht_verein && !fuer_verein_id) throw fehler(422, 'Die Lizenz gilt für einen Verein; der Verein fehlt', 'verein_fehlt');
    if (!art.braucht_verein && fuer_verein_id) throw fehler(422, 'Diese Lizenzart gilt nicht für einen Verein', 'verein_unzulaessig');
    if (art.braucht_verein) {
      if (!saison) throw fehler(422, 'Ein Startrecht gilt für eine Saison; die Saison fehlt', 'saison_fehlt');
      if (await daten.startrechtVorhanden(c, { personId: person_id, lizenzartId: lizenzart_id, saison })) throw konfliktFehler('Die Person hat in dieser Saison schon ein Startrecht dieser Art', 'startrecht_vorhanden');
    }
    const heute = tagVon(ctx.jetzt);
    const von = gueltig_von ?? heute;
    const bis = gueltig_bis ?? (art.standard_laufzeit_monate ? plusMonate(von, art.standard_laufzeit_monate) : null);
    if (bis && bis < von) throw fehler(422, 'Das Ende liegt vor dem Beginn', 'zeitraum_ungueltig');
    if (art.einmal_je_person && (await daten.aktiveDerArt(c, { personId: person_id, lizenzartId: lizenzart_id, tag: heute })).length) {
      throw konfliktFehler('Die Person hat diese Lizenz schon', 'lizenz_einmalig');
    }
    const { id } = await daten.lizenzAnlegen(c, {
      lizenzartId: lizenzart_id, personId: person_id, nummer, bezeichnung, gueltigVon: von, gueltigBis: bis, giltInVerbandId: gilt_in_verband_id,
      ausgestelltVonVerbandId: ctx.kontext.id, fuerVereinId: fuer_verein_id, saison, aussteller: null, ausgestelltAm: heute, von: ctx.benutzer.id,
    });
    const neu = await daten.lizenzLesen(c, id);
    await audit.schreiben(ctx, c, { aktion: art.braucht_verein ? 'startrecht_geaendert' : 'lizenz_ausgestellt', objekt_art: 'lizenz', objekt_id: id, neu });
    return lizenzSicht(neu, heute);
  });
}

/** Wer die Lizenz ausgestellt hat (oder ein Verband darüber; Altlizenzen ohne Aussteller: der DJB) ändert sie; sonst 404. */
async function eigeneLizenz(ctx, c, id, recht) {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  const l = await daten.lizenzSperren(c, id);
  if (!l) throw nichtGefundenFehler();
  const bereich = l.ausgestellt_von_verband_id ?? await daten.dachverbandId(c);
  if (!darf(ctx, recht, await ladeZiel(ctx, c, { verbaende: [bereich] }))) throw nichtGefundenFehler();
  return l;
}

export const lizenzWiderrufen = (ctx, db, { id, grund }) => schreibe(db, async (c) => {
  const alt = await eigeneLizenz(ctx, c, id, 'lizenz:AENDERN');
  if (alt.widerrufen_am) throw konfliktFehler('Die Lizenz ist schon widerrufen', 'status_unzulaessig');
  await daten.widerrufen(c, { id, jetzt: ctx.jetzt, grund, von: ctx.benutzer.id });
  const neu = await daten.lizenzLesen(c, id);
  await audit.schreiben(ctx, c, { aktion: 'lizenz_widerrufen', objekt_art: 'lizenz', objekt_id: id, alt, neu, grund });
  return lizenzSicht(neu, tagVon(ctx.jetzt));
});

export const lizenzVerlaengern = (ctx, db, { id, gueltig_bis }) => schreibe(db, async (c) => {
  const alt = await eigeneLizenz(ctx, c, id, 'lizenz:AENDERN');
  if (alt.widerrufen_am) throw konfliktFehler('Die Lizenz ist widerrufen', 'status_unzulaessig');
  if (alt.gueltig_bis && gueltig_bis <= alt.gueltig_bis) throw fehler(422, 'Die Verlängerung muss über das bisherige Ende hinausgehen', 'zeitraum_ungueltig');
  await daten.verlaengern(c, { id, gueltigBis: gueltig_bis, von: ctx.benutzer.id });
  const neu = await daten.lizenzLesen(c, id);
  await audit.schreiben(ctx, c, { aktion: 'lizenz_verlaengert', objekt_art: 'lizenz', objekt_id: id, alt, neu });
  return lizenzSicht(neu, tagVon(ctx.jetzt));
});

/** Aussetzen verlangt lizenz_aussetzung:ANLEGEN beim Aussteller; nur für Lizenzarten, die aussetzbar sind. */
export const lizenzAussetzen = (ctx, db, { id, von, bis = null, grund = null }) => schreibe(db, async (c) => {
  const alt = await eigeneLizenz(ctx, c, id, 'lizenz_aussetzung:ANLEGEN');
  const art = await daten.artLesen(c, alt.lizenzart_id);
  if (!art.aussetzbar) throw fehler(422, 'Diese Lizenzart lässt sich nicht aussetzen', 'nicht_aussetzbar');
  if (alt.widerrufen_am) throw konfliktFehler('Die Lizenz ist widerrufen', 'status_unzulaessig');
  if (bis && bis < von) throw fehler(422, 'Das Ende liegt vor dem Beginn', 'zeitraum_ungueltig');
  await daten.aussetzungAnlegen(c, { lizenzId: id, von, bis, grund, vonBenutzer: ctx.benutzer.id });
  const neu = await daten.lizenzLesen(c, id);
  await audit.schreiben(ctx, c, { aktion: 'lizenz_ausgesetzt', objekt_art: 'lizenz', objekt_id: id, alt, neu, grund });
  return lizenzSicht(neu, tagVon(ctx.jetzt));
});

/**
 * Mannschaftsstartrecht: Der DJB ändert den Verein in der Saison. Es entsteht eine neue Lizenzzeile, die alte wird widerrufen und bleibt als Historie.
 * Mannschaftsmitgliedschaften mit der alten Lizenz enden damit (Epic 12).
 */
export const startrechtVereinAendern = (ctx, db, { id, verein_id }) => schreibe(db, async (c) => {
  const alt = await eigeneLizenz(ctx, c, id, 'lizenz:AENDERN');
  if (alt.schluessel !== 'wettkampflizenz_mannschaft') throw fehler(422, 'Nur das Mannschaftsstartrecht lässt sich in der Saison ändern', 'nicht_aenderbar');
  if (alt.widerrufen_am) throw konfliktFehler('Das Startrecht ist widerrufen', 'status_unzulaessig');
  if (alt.fuer_verein_id === verein_id) throw fehler(422, 'Der Verein ist schon eingetragen', 'unveraendert');
  await daten.widerrufen(c, { id, jetzt: ctx.jetzt, grund: 'Verein geändert', von: ctx.benutzer.id });
  const { id: neuId } = await daten.lizenzAnlegen(c, {
    lizenzartId: alt.lizenzart_id, personId: alt.person_id, nummer: alt.nummer, bezeichnung: alt.bezeichnung, gueltigVon: alt.gueltig_von, gueltigBis: alt.gueltig_bis,
    giltInVerbandId: alt.gilt_in_verband_id, ausgestelltVonVerbandId: ctx.kontext.id, fuerVereinId: verein_id, saison: alt.saison, aussteller: null, ausgestelltAm: tagVon(ctx.jetzt), von: ctx.benutzer.id,
  });
  const neu = await daten.lizenzLesen(c, neuId);
  await audit.schreiben(ctx, c, { aktion: 'startrecht_geaendert', objekt_art: 'lizenz', objekt_id: neuId, alt, neu, grund: 'Verein geändert' });
  return lizenzSicht(neu, tagVon(ctx.jetzt));
});

/**
 * Job: warnt zu den Fristen lizenzablauf_warnung_1/_2 (fristFuer des Ausstellers, sonst des DJB), je Lizenz, Ablaufdatum und Stufe genau einmal.
 * `empfaengerVon(db, personId)` liefert die Empfänger (Konto der Person, Admins des Heimatvereins).
 */
export async function ablaufWarnen(ctx, db, { empfaengerVon }) {
  const heute = tagVon(ctx.jetzt);
  const djb = await daten.dachverbandId(db);
  const stufen = new Map(); let gewarnt = 0;
  const fristen = async (verband) => {
    if (!stufen.has(verband)) {
      const tage = [];
      for (const art of ['lizenzablauf_warnung_1', 'lizenzablauf_warnung_2']) {
        const f = await fristFuer(ctx, db, { art, verband_id: verband });
        tage.push(f.einheit === 'monate' ? Math.round(f.wert * 30.4) : f.wert);
      }
      stufen.set(verband, tage.sort((a, b) => b - a));
    }
    return stufen.get(verband);
  };
  for (const l of await daten.ablaufendeLizenzen(db, { bis: plusTage(heute, 400), tag: heute })) {
    const tage = await fristen(l.ausgestellt_von_verband_id ?? djb);
    // Die engste erreichte Stufe gilt; eine früher erreichte, aber nie gesendete Stufe entfällt
    const rest = Math.round((new Date(`${l.gueltig_bis}T00:00:00Z`) - new Date(`${heute}T00:00:00Z`)) / 86_400_000);
    const erreicht = tage.filter((t) => rest <= t);
    if (!erreicht.length) continue;
    const stufe = Math.min(...erreicht);
    await inTransaktion(db, async (c) => {
      if (await daten.warnungVorhanden(c, { lizenzId: l.id, gueltigBis: l.gueltig_bis, stufe })) return;
      await daten.warnungMerken(c, { lizenzId: l.id, gueltigBis: l.gueltig_bis, stufe, jetzt: ctx.jetzt });
      await benachrichtigung.senden(ctx, c, { empfaenger: await empfaengerVon(c, l.person_id), art: 'lizenz_laeuft_ab', daten: { lizenz: l.art_name, bis: l.gueltig_bis } });
      gewarnt++;
    });
  }
  return { gewarnt };
}

// ---- Zusammenführen (Story 3.11): Lizenzen wandern mit den Mitgliedschaften; einmalige Arten (Judopass) bleiben nur einmal ----
/** Konflikte: eine einmalige Lizenzart, die beide wirksam besitzen. Standard: die führende Person behält. */
export async function zusammenfuehrenKonflikte(ctx, db, { fuehrend, dublette }) {
  const zeilen = await daten.einmaligeBeiBeiden(db, { personIds: [fuehrend, dublette], tag: tagVon(ctx.jetzt) });
  const konflikte = [];
  const sicht = (z) => ({ id: z.lizenz_id, nummer: z.nummer, gueltig_bis: z.gueltig_bis });
  // Es bleibt die Nummer des älteren Passes (abweichend wählbar); bei gleichem Alter gilt die führende Person
  const aelter = (alle, f, d) => { const t = (x) => new Date(alle.find((z) => z.lizenz_id === x.id).erstellt_am).getTime(); return Math.min(...d.map(t)) < Math.min(...f.map(t)) ? 'dublette' : 'fuehrend'; };
  for (const schluessel of new Set(zeilen.map((z) => z.schluessel))) {
    const f = zeilen.filter((z) => z.schluessel === schluessel && z.person_id === fuehrend).map(sicht);
    const d = zeilen.filter((z) => z.schluessel === schluessel && z.person_id === dublette).map(sicht);
    if (f.length && d.length) konflikte.push({ art: 'lizenz', lizenzart: schluessel, fuehrend: f, dublette: d, standard: aelter(zeilen, f, d) });
  }
  return konflikte;
}
/** Die verlierende Seite je Konflikt wird widerrufen („Zusammengeführt“); alle anderen Lizenzen gehören danach der führenden Person. */
export async function zusammenfuehrenLizenzen(ctx, db, { konflikte, wahl, fuehrend, dublette }) {
  let widerrufen = 0;
  for (const k of konflikte) {
    const verlierer = (wahl[k.lizenzart] ?? k.standard) === 'fuehrend' ? k.dublette : k.fuehrend;
    for (const l of verlierer) { await daten.widerrufen(db, { id: l.id, jetzt: ctx.jetzt, grund: 'Zusammengeführt', von: ctx.benutzer.id }); widerrufen++; }
  }
  await daten.lizenzenUmhaengen(db, { von: dublette, nach: fuehrend, vonBenutzer: ctx.benutzer.id });
  return widerrufen;
}

// ---- Führungszeugnis-Einsicht (FR-29): wer, wann, Ausstellungsdatum, Ergebnis; kein Dokument ----
const EINSICHT_GUELTIG_JAHRE = 5;
const plusJahre = (tag, n) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + n); return tagVon(d); };
const fristTage = (tag, f) => {
  const d = new Date(`${tag}T00:00:00Z`);
  if (f.einheit === 'monate') d.setUTCMonth(d.getUTCMonth() + f.wert); else d.setUTCDate(d.getUTCDate() + f.wert);
  return tagVon(d);
};

/** Die Einsicht des Vereins: er sieht alle Angaben. Das Modul personen prüft vorher Recht und Mitgliedschaft. */
export async function einsichtErfassen(ctx, db, { verein_id, person_id, ausgestellt_am, eingesehen_am = null, einschlaegig_verurteilt }) {
  const heute = tagVon(ctx.jetzt);
  const am = eingesehen_am ?? heute;
  if (am > heute || ausgestellt_am > am) throw fehler(422, 'Die Daten sind nicht stimmig', 'zeitraum_ungueltig');
  const { id } = await daten.einsichtErfassen(db, { personId: person_id, vereinId: verein_id, ausgestelltAm: ausgestellt_am, eingesehenAm: am, gueltigBis: plusJahre(am, EINSICHT_GUELTIG_JAHRE), verurteilt: einschlaegig_verurteilt, von: ctx.benutzer.id });
  return daten.einsichtLesen(db, id);
}

export const einsichtenDesVereins = (_ctx, db, { verein_id }) => daten.einsichtenDesVereins(db, verein_id);

/** Eigener Verein: alle Angaben; andere Vereine der Person: nur „liegt vor, gültig bis“. */
export async function einsichtAbfragen(ctx, db, { verein_id, person_id }) {
  const andere = await daten.einsichtenAndererVereine(db, { vereinId: verein_id, personId: person_id, tag: tagVon(ctx.jetzt) });
  return { eigene: (await daten.einsichtDesVereins(db, { vereinId: verein_id, personId: person_id })) ?? null, andere: andere.length ? { liegt_vor: true, gueltig_bis: andere[0].gueltig_bis } : { liegt_vor: false, gueltig_bis: null } };
}

/** Die Tätigkeit im Verein endet: die Einsicht wird nach der Frist fuehrungszeugnis_loeschung endgültig gelöscht. */
export async function taetigkeitBeendet(ctx, db, { verein_id, person_id, tag = null }) {
  const ende = tag ?? tagVon(ctx.jetzt);
  if (!await daten.einsichtFuerBeendenSperren(db, { vereinId: verein_id, personId: person_id })) return false;
  const frist = await fristFuer(ctx, db, { art: 'fuehrungszeugnis_loeschung', verband_id: verein_id });
  await daten.taetigkeitBeenden(db, { personId: person_id, vereinId: verein_id, tag: ende, loeschenAb: fristTage(ende, frist) });
  return true;
}

/**
 * Tageslauf: löscht Einsichten endgültig, deren Löschtag erreicht ist (inhaltsloser Hinweis nur im Audit), und erinnert die Vereine
 * jährlich (Frist fuehrungszeugnis_erinnerung) an laufende Einsichten.
 */
export async function einsichtenPflegen(ctx, db, { adminsVon }) {
  const heute = tagVon(ctx.jetzt);
  let geloescht = 0; let erinnert = 0;
  for (const e of await daten.faelligeLoeschungen(db, heute)) {
    await inTransaktion(db, async (c) => {
      await daten.einsichtEndgueltigLoeschen(c, e.id);
      await audit.schreiben(ctx, c, { aktion: 'geloescht', objekt_art: 'fuehrungszeugnis_einsicht', objekt_id: e.id, alt: { person_id: e.person_id, verein_id: e.verein_id }, grund: 'Löschfrist nach Ende der Tätigkeit' });
      geloescht++;
    });
  }
  const fristen = new Map();
  for (const e of await daten.laufendeEinsichten(db)) {
    if (!fristen.has(e.verein_id)) fristen.set(e.verein_id, await fristFuer(ctx, db, { art: 'fuehrungszeugnis_erinnerung', verband_id: e.verein_id }));
    if (fristTage(e.bezug, fristen.get(e.verein_id)) > heute) continue;
    await inTransaktion(db, async (c) => {
      await daten.erinnert(c, { id: e.id, tag: heute });
      await benachrichtigung.senden(ctx, c, { empfaenger: await adminsVon(c, e.verein_id), art: 'fuehrungszeugnis_erinnerung', daten: {} });
      erinnert++;
    });
  }
  return { geloescht, erinnert };
}

/** Änderungen der Lizenzen seit `cursor` bis `grenze` für die Vereine der App, begrenzt auf deren Lizenzarten (Story 7.3). */
export async function aenderungenSeit(_ctx, db, { cursor, grenze, limit, vereine, lizenz_arten }) {
  return { lizenzen: await daten.abgleichLizenzen(db, { vereine, von: cursor, bis: grenze, limit, arten: lizenz_arten ?? null }) };
}

// ---- Judopass (Epic 9): Funktionen für das Modul judopass; die Rechtsprüfung liegt dort ----
/** Neuer Pass der Person (Nr., gültig bis 31.12. des Jahres); ein zweiter wirksamer Pass wird von der Datenbank abgewiesen. */
export async function judopassAnlegen(ctx, db, { person_id, jahr, verband_id }) {
  verlangeTransaktion(db, 'lizenzen.judopassAnlegen');
  const art = await daten.artLesenNachSchluessel(db, 'judopass');
  const nummer = await daten.passNummer(db);
  const heute = tagVon(ctx.jetzt);
  const { id } = await daten.lizenzAnlegen(db, {
    lizenzartId: art.id, personId: person_id, nummer, bezeichnung: null, gueltigVon: heute, gueltigBis: `${jahr}-12-31`, giltInVerbandId: null,
    ausgestelltVonVerbandId: verband_id, fuerVereinId: null, saison: null, aussteller: null, ausgestelltAm: heute, von: ctx.benutzer?.id ?? null,
  });
  return daten.passSperren(db, id);
}
/** Verlängert nie verkürzend bis 31.12. des Jahres. */
export async function judopassVerlaengern(ctx, db, { lizenz_id, jahr }) {
  verlangeTransaktion(db, 'lizenzen.judopassVerlaengern');
  const pass = await daten.passSperren(db, lizenz_id);
  const neu = `${jahr}-12-31`;
  if (!pass.gueltig_bis || neu > pass.gueltig_bis) await daten.passGueltigBis(db, { id: lizenz_id, bis: neu });
  return daten.passSperren(db, lizenz_id);
}
export const judopassGueltigBisSetzen = async (ctx, db, { lizenz_id, bis }) => { verlangeTransaktion(db, 'lizenzen.judopassGueltigBisSetzen'); await daten.passGueltigBis(db, { id: lizenz_id, bis }); return daten.passSperren(db, lizenz_id); };
export const judopassVon = (_ctx, db, { person_id }) => daten.passVon(db, person_id);
export const judopassSperren = (_ctx, db, { lizenz_id }) => daten.passSperren(db, lizenz_id);
export const judopassListe = (_ctx, db) => daten.alleAktivenPaesse(db);
export const paesseVonPersonen = (_ctx, db, { person_ids }) => daten.paesseVon(db, person_ids);

/** Eine Lizenzart darf nur von einer Ebene ausgestellt werden, die sie erlaubt; Startrechte entstehen nicht aus Lehrgängen. */
export async function ausstellerPruefen(_ctx, db, { lizenzart_id, verband_id }) {
  const art = await daten.artLesen(db, lizenzart_id);
  if (!art) throw nichtGefundenFehler();
  if (art.braucht_verein) throw fehler(422, 'Ein Startrecht kann kein Lehrgangsergebnis sein', 'lizenzart_unzulaessig');
  if (!art.ausstellende_ebenen.includes(EBENEN[await daten.ebeneVon(db, verband_id)])) throw fehler(422, 'Diese Ebene darf die Lizenzart nicht ausstellen', 'aussteller_unzulaessig');
  return art;
}

/**
 * Lehrgangsabschluss: erteilt die Lizenz ab dem Abschlusstag oder verlängert eine wirksame, nie verkürzend. In der Transaktion des Aufrufers.
 * Gibt { id, ergebnis: 'erteilt'|'verlaengert'|'unveraendert' } zurück.
 */
export async function ausLehrgangErteilen(ctx, db, { person_id, lizenzart_id, verband_id, laufzeit_monate = null }) {
  verlangeTransaktion(db, 'lizenzen.ausLehrgangErteilen');
  const art = await ausstellerPruefen(ctx, db, { lizenzart_id, verband_id });
  const heute = tagVon(ctx.jetzt);
  const monate = laufzeit_monate ?? art.standard_laufzeit_monate;
  const bis = monate ? plusMonate(heute, monate) : null;
  const [aktiv] = await daten.aktiveDerArt(db, { personId: person_id, lizenzartId: lizenzart_id, tag: heute });
  if (aktiv) {
    if (aktiv.gueltig_bis === null || (bis !== null && bis <= aktiv.gueltig_bis)) return { id: aktiv.id, ergebnis: 'unveraendert' };
    const alt = await daten.lizenzLesen(db, aktiv.id);
    await daten.verlaengern(db, { id: aktiv.id, gueltigBis: bis, von: ctx.benutzer?.id ?? null });
    await audit.schreiben(ctx, db, { aktion: 'lizenz_verlaengert', objekt_art: 'lizenz', objekt_id: aktiv.id, alt, neu: await daten.lizenzLesen(db, aktiv.id) });
    return { id: aktiv.id, ergebnis: 'verlaengert' };
  }
  const { id } = await daten.lizenzAnlegen(db, {
    lizenzartId: lizenzart_id, personId: person_id, nummer: null, bezeichnung: null, gueltigVon: heute, gueltigBis: bis, giltInVerbandId: art.geltung === 'verband' ? verband_id : null,
    ausgestelltVonVerbandId: verband_id, fuerVereinId: null, saison: null, aussteller: null, ausgestelltAm: heute, von: ctx.benutzer?.id ?? null,
  });
  await audit.schreiben(ctx, db, { aktion: 'lizenz_ausgestellt', objekt_art: 'lizenz', objekt_id: id, neu: await daten.lizenzLesen(db, id) });
  return { id, ergebnis: 'erteilt' };
}

/** Judopass-Nr. einer Mitgliedschaft setzen (App-Abgleich, kein Benutzer). Läuft in der Transaktion des Aufrufers. → true, wenn geändert */
export async function judopassNrSetzen(ctx, db, { verein_id, mitglied_id, nummer }) {
  verlangeTransaktion(db);
  if (await daten.judopassNrBelegt(db, { verein_id, nummer, mitglied_id })) throw konfliktFehler('Diese Judopass-Nr. hat schon ein anderes Mitglied', 'judopass_vergeben');
  const alt = await daten.judopassNrVon(db, mitglied_id);
  if (!alt) { await daten.judopassNrAnlegen(db, { verein_id, mitglied_id, nummer }); return true; }
  if (alt.nummer === nummer) return false;
  await daten.judopassNrAendern(db, { id: alt.id, nummer, jetzt: ctx.jetzt });
  return true;
}

// ---- Super-Admin-Konsole (module/admin) ----
export async function adminLizenzenLesen(ctx, db, { suche = null, ids = null, person_ids = null, limit = 50, offset = 0 } = {}) {
  konsolenCtx(ctx);
  return daten.adminLizenzen(db, { suche, ids, person_ids, limit, offset });
}
