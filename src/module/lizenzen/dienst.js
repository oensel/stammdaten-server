import { inTransaktion } from '../../db.js';
import { conflict, fehler, notFound } from '../../errors.js';
import * as audit from '../audit/dienst.js';
import { personIdZuKonto } from '../personen/dienst.js';
import { darf, datenfilterNachIds, kennt, ladeZiel } from '../rechte/dienst.js';
import * as daten from './daten.js';

const VERSTOSS = {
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
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw notFound();
  if (!darf(ctx, recht, await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] }))) throw notFound();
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
  if (!art) throw notFound();
  const djb = await daten.dachverbandId(c);
  if (ctx.kontext?.art !== 'verband' || !darf(ctx, recht, await ladeZiel(ctx, c, { verbaende: [art.verband_id ?? djb] }))) throw notFound();
  return { art, istDjb: ctx.kontext.id === djb };
}

export const lizenzartAendern = (ctx, db, { id, version, aenderung }) => schreibe(db, async (c) => {
  const { art: alt, istDjb } = await eigene(ctx, c, id, 'lizenz:AENDERN');
  if (alt.change_seq !== version) throw fehler(412, 'Der Datensatz wurde inzwischen geändert', 'version_veraltet');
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
  if (await daten.lizenzenZuArt(c, id)) throw conflict('Zu dieser Lizenzart gibt es Lizenzen', 'lizenzart_in_verwendung');
  await daten.artLoeschen(c, { id, jetzt: ctx.jetzt, von: ctx.benutzer.id });
  await audit.schreiben(ctx, c, { aktion: 'lizenzart_geaendert', objekt_art: 'lizenzart', objekt_id: id, alt: art, grund: 'gelöscht' });
  return { id, geloescht: true };
});

/**
 * Rechtequellen aus gültigen Lizenzen des Benutzers (E104): je Lizenz eine Quelle mit den Berechtigungen der Art, im Bereich
 * des Geltungsverbands (bundesweit: der DJB). Die Pipeline reicht sie an die Rechteentscheidung weiter.
 */
export async function lizenzquellen(ctx, db, { benutzerId, jetzt }) {
  const personId = await personIdZuKonto(ctx, db, { benutzer_id: benutzerId });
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
