import { inTransaktion, verlangeTransaktion } from '../../db.js';
import { konfliktFehler, fehler, nichtGefundenFehler } from '../../errors.js';
import { sha256 } from '../../passwords.js';
import * as audit from '../audit/dienst.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import { forderungAnpassen, forderungErzeugen, forderungenKorrigieren, forderungenVon, forderungStornieren } from '../finanzen/dienst.js';
import { signieren } from '../judopass/dienst.js';
import { ausLehrgangErteilen, ausstellerPruefen, lizenzartenLesen } from '../lizenzen/dienst.js';
import { fristFuer, liegtUnter, verbandFuer, vereinFuer } from '../organisation/dienst.js';
import { darf, ladeZiel, rollentraeger } from '../rechte/dienst.js';
import * as daten from './daten.js';

const VERSTOSS = {
  lehrgangstypen_verband_id_schluessel_key: [409, 'Diesen Schlüssel gibt es schon', 'schluessel_vorhanden'],
  lehrgang_anmeldungen_lehrgang_id_person_id_key: [409, 'Die Person ist schon angemeldet', 'bereits_angemeldet'],
  lehrgaenge_check: [422, 'Die Angaben zum Zeitraum passen nicht', 'zeitraum_ungueltig'],
};
async function schreibe(db, fn) {
  try {
    return await inTransaktion(db, fn);
  } catch (e) {
    const v = Object.hasOwn(VERSTOSS, e.constraint ?? '') && VERSTOSS[e.constraint];
    throw v ? fehler(...v) : e;
  }
}
const tagVon = (d) => new Date(d).toISOString().slice(0, 10);
const plusTage = (d, n) => new Date(new Date(d).getTime() + n * 86400000);
const leer = (s) => typeof s !== 'string' || !s.trim();

/** Statusmaschine (SYS-UNIT-005): Entwurf → eingereicht → freigegeben | abgelehnt → veröffentlicht → durchgeführt → abgeschlossen, dazu abgesagt. */
export const UEBERGAENGE = Object.freeze({
  entwurf: ['eingereicht', 'abgesagt'],
  eingereicht: ['freigegeben', 'abgelehnt', 'abgesagt'],
  freigegeben: ['veroeffentlicht', 'abgesagt'],
  abgelehnt: [],
  veroeffentlicht: ['durchgefuehrt', 'abgesagt'],
  durchgefuehrt: ['abgeschlossen'],
  abgeschlossen: [],
  abgesagt: [],
});
export const uebergangErlaubt = (von, nach) => (UEBERGAENGE[von] ?? []).includes(nach);
const wechsel = async (db, l, nach, felder) => {
  if (!uebergangErlaubt(l.status, nach)) throw konfliktFehler(`Der Lehrgang im Status ${l.status} lässt sich nicht nach ${nach} überführen`, 'status_unzulaessig');
  await daten.statusSetzen(db, { id: l.id, status: nach, felder });
  l.status = nach;
};

const ROLLE = { kreis: 'kreis_dan_vorsitzender', bezirk: 'bezirks_dan_beauftragter', landesverband: 'lehrgangsfreigabe', dachverband: 'lehrgangsfreigabe' };

async function senden(ctx, db, benutzerIds, art, inhalt) {
  const ids = [...new Set(benutzerIds.filter(Boolean))].filter((id) => id !== ctx.benutzer?.id || art === 'lehrgang_angemeldet');
  if (ids.length) await benachrichtigung.senden(ctx, db, { empfaenger: ids.map((benutzer_id) => ({ benutzer_id })), art, daten: inhalt });
}
async function freigebende(ctx, db, verbandId) {
  const v = await verbandFuer(ctx, db, { id: verbandId });
  return (await rollentraeger(ctx, db, { verband_ids: [verbandId], rolle: ROLLE[v.typ] })).map((r) => r.benutzer_id);
}

// ---- Typen (Story 11.1) ----
async function pflegender(ctx, db, recht) {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  if (!darf(ctx, recht, await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] }))) throw nichtGefundenFehler();
  const v = await verbandFuer(ctx, db, { id: ctx.kontext.id });
  if (!v || !['dachverband', 'landesverband'].includes(v.typ)) throw nichtGefundenFehler();
  return v;
}
async function typTeile(ctx, c, id, verband, { voraussetzungen, ergebnis, befugnisse }) {
  for (const v of voraussetzungen ?? []) {
    if (v.art === 'lizenz') await ausstellerPruefenOderVorhanden(ctx, c, v.lizenzart_id);
    await daten.voraussetzungAnlegen(c, id, v);
  }
  if (ergebnis) {
    await ausstellerPruefen(ctx, c, { lizenzart_id: ergebnis.lizenzart_id, verband_id: verband.id });
    await daten.ergebnisAnlegen(c, id, ergebnis);
  }
  for (const b of befugnisse ?? []) {
    if (b.lizenzart_id) await ausstellerPruefenOderVorhanden(ctx, c, b.lizenzart_id);
    await daten.befugnisAnlegen(c, id, b);
  }
}
const ausstellerPruefenOderVorhanden = async (ctx, c, lizenzartId) => {
  const { lizenzarten } = await lizenzartenLesen(ctx, c);
  if (!lizenzarten.some((a) => a.id === lizenzartId)) throw fehler(422, 'Die Lizenzart gibt es nicht', 'lizenzart_unbekannt');
};

export const typAnlegen = (ctx, db, { schluessel, name, beschreibung = null, mit_erfolgskontrolle = false, lerneinheiten = null, voraussetzungen = [], ergebnis = null, befugnisse = [] }) => schreibe(db, async (c) => {
  const verband = await pflegender(ctx, c, 'lehrgangstyp:ANLEGEN');
  const { id } = await daten.typAnlegen(c, { verbandId: verband.id, schluessel, name, beschreibung, mitErfolgskontrolle: mit_erfolgskontrolle, lerneinheiten });
  await typTeile(ctx, c, id, verband, { voraussetzungen, ergebnis, befugnisse });
  if (ergebnis && !befugnisse.length) throw fehler(422, 'Ein Typ mit Lizenzergebnis braucht eine Befugnis „erteilen“', 'befugnis_fehlt');
  return daten.typLesen(c, id);
});

async function eigenerTyp(ctx, c, id) {
  const verband = await pflegender(ctx, c, 'lehrgangstyp:AENDERN');
  const t = await daten.typSperren(c, id);
  if (!t || t.verband_id !== verband.id) throw nichtGefundenFehler();
  return { t, verband };
}
export const typAendern = (ctx, db, { id, name, beschreibung, mit_erfolgskontrolle, lerneinheiten, aktiv, voraussetzungen, ergebnis, befugnisse }) => schreibe(db, async (c) => {
  const { t, verband } = await eigenerTyp(ctx, c, id);
  const ersetzt = voraussetzungen !== undefined || ergebnis !== undefined || befugnisse !== undefined;
  if (ersetzt && (await daten.typHatLehrgaenge(c, id))) throw konfliktFehler('Der Typ wird schon von Lehrgängen genutzt; Voraussetzungen, Ergebnis und Befugnis sind nicht mehr änderbar', 'typ_in_benutzung');
  await daten.typAendern(c, { id, name, beschreibung, mitErfolgskontrolle: mit_erfolgskontrolle, lerneinheiten, aktiv });
  if (ersetzt) {
    await daten.typTeileLoeschen(c, id);
    await typTeile(ctx, c, id, verband, { voraussetzungen: voraussetzungen ?? t.voraussetzungen, ergebnis: ergebnis === undefined ? t.ergebnis : ergebnis, befugnisse: befugnisse ?? t.befugnisse });
  }
  return daten.typLesen(c, id);
});

/** Ein Typ, auf den Lehrgänge verweisen, wird nur deaktiviert. */
export const typLoeschen = (ctx, db, { id }) => schreibe(db, async (c) => {
  const verband = await pflegender(ctx, c, 'lehrgangstyp:LOESCHEN');
  const t = await daten.typSperren(c, id);
  if (!t || t.verband_id !== verband.id) throw nichtGefundenFehler();
  if (await daten.typHatLehrgaenge(c, id)) {
    await daten.typAendern(c, { id, aktiv: false });
    return { geloescht: false, aktiv: false };
  }
  await daten.typLoeschen(c, id);
  return { geloescht: true };
});

export async function typenLesen(ctx, db) {
  if (!ctx.benutzer) throw nichtGefundenFehler();
  const alle = await daten.typenLesen(db);
  const sieht = ctx.kontext?.art === 'verband' && darf(ctx, 'lehrgangstyp:LESEN', await ladeZiel(ctx, db, { verbaende: [ctx.kontext.id] }));
  return { lehrgangstypen: sieht ? alle : alle.filter((t) => t.aktiv) };
}

/** Ein LV-Typ gilt nur im Teilbaum seines Landesverbands, DJB-Typen überall. */
async function typNutzbar(ctx, db, typ, verbandId) {
  const v = await verbandFuer(ctx, db, { id: typ.verband_id });
  if (v.typ === 'dachverband' || typ.verband_id === verbandId) return true;
  return liegtUnter(ctx, db, { nachfahr_id: verbandId, vorfahr_id: typ.verband_id });
}

// ---- Rollen am Lehrgang ----
async function rollen(ctx, db, l) {
  const r = { antragsteller: false, organisator: false, exakt: false, bereich: false };
  if (!ctx.benutzer || ctx.rechte.geraet) return r;
  r.antragsteller = l.beantragt_von === ctx.benutzer.id;
  r.organisator = await daten.istOrganisator(db, { id: l.id, benutzerId: ctx.benutzer.id });
  r.exakt = !!ctx.rechte.super_admin || ctx.rechte.quellen.some((q) => q.rechte.includes('lehrgang_freigabe:AENDERN') && q.bereich.art === 'verband' && q.bereich.id === l.zustaendiger_verband_id);
  r.bereich = r.exakt || darf(ctx, 'lehrgang_freigabe:AENDERN', await ladeZiel(ctx, db, { verbaende: [l.zustaendiger_verband_id] }));
  return r;
}
const OEFFENTLICH = ['veroeffentlicht', 'durchgefuehrt', 'abgeschlossen'];
const sichtbar = (l, r) => OEFFENTLICH.includes(l.status) || r.antragsteller || r.organisator || r.bereich;
const verwaltet = (r) => r.antragsteller || r.organisator || r.bereich;

async function laden(ctx, db, id, { sperren = false } = {}) {
  if (!ctx.benutzer || ctx.rechte.geraet) throw nichtGefundenFehler();
  const l = await (sperren ? daten.lehrgangSperren(db, id) : daten.lehrgangLesen(db, id));
  if (!l) throw nichtGefundenFehler();
  const r = await rollen(ctx, db, l);
  if (!sichtbar(l, r)) throw nichtGefundenFehler();
  return { l, r };
}
const sicht = (l) => l;

// ---- Lehrgang anlegen und einreichen (Story 11.2) ----
async function zustaendigFuer(ctx, db, { verein_id, verband_id }) {
  if (verein_id) {
    const v = await vereinFuer(ctx, db, { id: verein_id });
    if (!v) throw nichtGefundenFehler();
    if (!v.verband_id) throw fehler(422, 'Der Verein hängt an keinem Kreis', 'verein_ohne_kreis');
    return v.verband_id;
  }
  const v = await verbandFuer(ctx, db, { id: verband_id });
  if (!v) throw nichtGefundenFehler();
  return v.id;
}

export const lehrgangAnlegen = (ctx, db, a) => schreibe(db, async (c) => {
  if (!ctx.benutzer || ctx.rechte.geraet || !darf(ctx, 'lehrgang:ANLEGEN')) throw nichtGefundenFehler();
  if (!!a.verein_id === !!a.verband_id) throw fehler(422, 'Genau ein Veranstalter: Verein oder Verband', 'veranstalter_ungueltig');
  const typ = await daten.typLesen(c, a.lehrgangstyp_id);
  if (!typ?.aktiv) throw fehler(422, 'Der Lehrgangstyp ist nicht verfügbar', 'typ_unbekannt');
  const zust = await zustaendigFuer(ctx, c, a);
  if (!(await typNutzbar(ctx, c, typ, zust))) throw fehler(422, 'Der Lehrgangstyp gilt hier nicht', 'typ_ausserhalb');
  if (new Date(a.ende) < new Date(a.beginn)) throw fehler(422, 'Das Ende liegt vor dem Beginn', 'zeitraum_ungueltig');
  if (a.anmeldeschluss && new Date(a.anmeldeschluss) > new Date(a.beginn)) throw fehler(422, 'Der Anmeldeschluss liegt nach dem Beginn', 'zeitraum_ungueltig');
  const offenFuer = a.offen_fuer_verband_id ?? zust;
  if (!(await verbandFuer(ctx, c, { id: offenFuer }))) throw nichtGefundenFehler();
  const { id } = await daten.lehrgangAnlegen(c, {
    typId: typ.id, vereinId: a.verein_id ?? null, verbandId: a.verband_id ?? null, offenFuer, titel: a.titel, beschreibung: a.beschreibung ?? null, beginn: a.beginn, ende: a.ende, ort: a.ort ?? null, leitung: a.leitung ?? null,
    maxTeilnehmer: a.max_teilnehmer ?? null, anmeldeschluss: a.anmeldeschluss ?? null, mindestalter: a.mindestalter_jahre ?? null, gebuehrCent: a.gebuehr_cent ?? 0, abrechnender: zust, zustaendiger: zust, von: ctx.benutzer.id,
  });
  const l = await daten.lehrgangLesen(c, id);
  if (a.einreichen) await einreichenIn(ctx, c, l);
  return sicht(await daten.lehrgangLesen(c, id));
});

async function einreichenIn(ctx, c, l) {
  await wechsel(c, l, 'eingereicht', { eingereichtAm: ctx.jetzt });
  await senden(ctx, c, await freigebende(ctx, c, l.zustaendiger_verband_id), 'lehrgang_eingereicht', { titel: l.titel });
}
export const lehrgangEinreichen = (ctx, db, { id }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, id, { sperren: true });
  if (!r.antragsteller) throw nichtGefundenFehler();
  await einreichenIn(ctx, c, l);
  return sicht(await daten.lehrgangLesen(c, id));
});

export async function lehrgaengeLesen(ctx, db, { status = null } = {}) {
  if (!ctx.benutzer || ctx.rechte.geraet) throw nichtGefundenFehler();
  const zustaendige = ctx.rechte.quellen.filter((q) => q.rechte.includes('lehrgang_freigabe:AENDERN') && q.bereich.art === 'verband').map((q) => q.bereich.id);
  return { lehrgaenge: (await daten.lehrgaengeLesen(db, { benutzerId: ctx.benutzer.id, zustaendige, alle: !!ctx.rechte.super_admin, status })).map(sicht) };
}
export async function lehrgangLesen(ctx, db, { id }) {
  const { l, r } = await laden(ctx, db, id);
  return { ...sicht(l), freigaben: verwaltet(r) ? await daten.freigabenLesen(db, id) : undefined, meine_rollen: { antragsteller: r.antragsteller, organisator: r.organisator, freigeber: r.bereich } };
}

// ---- Freigabe, Selbst- und Ersatzfreigabe (Story 11.3) ----
/** Freigeben darf die zuständige Stelle (oder ihr Stellvertreter); nach der Eskalationsfrist ersatzweise die Stelle darüber, nie beim DJB. */
async function freigabeArt(ctx, db, l, r) {
  if (r.exakt) return l.beantragt_von === ctx.benutzer.id ? 'selbst' : 'normal';
  if (!r.bereich) return null;
  const v = await verbandFuer(ctx, db, { id: l.zustaendiger_verband_id });
  if (v.typ === 'dachverband') return null;
  const tage = (await fristFuer(ctx, db, { art: 'lehrgangsfreigabe_eskalation', verband_id: l.zustaendiger_verband_id })).wert;
  return new Date(ctx.jetzt) >= plusTage(l.eingereicht_am, tage) ? 'ersatz' : null;
}
const stand = (typ, l) => ({ voraussetzungen: typ.voraussetzungen, mindestalter_jahre: l.mindestalter_jahre, festgehalten_am: null });

export const lehrgangFreigeben = (ctx, db, { id, gebuehr_cent = null }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, id, { sperren: true });
  if (l.status !== 'eingereicht') throw konfliktFehler('Nur ein eingereichter Lehrgang lässt sich freigeben', 'status_unzulaessig');
  const art = await freigabeArt(ctx, c, l, r);
  if (!art) throw nichtGefundenFehler();
  const typ = await daten.typLesen(c, l.lehrgangstyp_id);
  const alt = l.gebuehr_cent;
  if (gebuehr_cent !== null && gebuehr_cent !== alt) await daten.lehrgangAendern(c, id, { gebuehr_cent });
  await wechsel(c, l, 'freigegeben', { freigegebenVon: ctx.benutzer.id, freigegebenAm: ctx.jetzt });
  await daten.statusSetzen(c, { id, status: 'freigegeben', felder: { stand: { ...stand(typ, l), festgehalten_am: ctx.jetzt } } });
  await wechsel(c, l, 'veroeffentlicht', {});
  await daten.freigabeProtokollieren(c, { lehrgangId: id, entscheidung: 'freigegeben', art, grund: null, gebuehrAlt: alt, gebuehrNeu: gebuehr_cent ?? alt, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  const neu = await daten.lehrgangLesen(c, id);
  await audit.schreiben(ctx, c, { aktion: art === 'selbst' ? 'lehrgang_selbst_freigegeben' : 'lehrgang_freigegeben', objekt_art: 'lehrgang', objekt_id: id, alt: { status: 'eingereicht', gebuehr_cent: alt }, neu: { status: neu.status, gebuehr_cent: neu.gebuehr_cent, art } });
  await senden(ctx, c, [l.beantragt_von], 'lehrgang_entschieden', { titel: l.titel, ergebnis: 'freigegeben und veröffentlicht' });
  return sicht(neu);
});

export const lehrgangAblehnen = (ctx, db, { id, grund }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, id, { sperren: true });
  if (leer(grund)) throw fehler(422, 'Eine Ablehnung braucht einen Grund', 'grund_fehlt');
  if (l.status !== 'eingereicht') throw konfliktFehler('Nur ein eingereichter Lehrgang lässt sich ablehnen', 'status_unzulaessig');
  const art = await freigabeArt(ctx, c, l, r);
  if (!art) throw nichtGefundenFehler();
  await wechsel(c, l, 'abgelehnt', {});
  await daten.freigabeProtokollieren(c, { lehrgangId: id, entscheidung: 'abgelehnt', art: art === 'selbst' ? 'selbst' : art, grund, gebuehrAlt: l.gebuehr_cent, gebuehrNeu: l.gebuehr_cent, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  await senden(ctx, c, [l.beantragt_von], 'lehrgang_entschieden', { titel: l.titel, ergebnis: 'abgelehnt', grund });
  return sicht(await daten.lehrgangLesen(c, id));
});

/** Fristjob: erinnert nach der Erinnerungsfrist die Freigebenden, meldet nach der Eskalationsfrist der Stelle darüber (nie beim DJB). */
export async function freigabeFristen(ctx, db) {
  const ergebnis = { erinnert: 0, eskaliert: 0 };
  for (const l of await daten.unentschiedene(db)) {
    await inTransaktion(db, async (c) => {
      const erinnerung = (await fristFuer(ctx, c, { art: 'lehrgangsfreigabe_erinnerung', verband_id: l.zustaendiger_verband_id })).wert;
      const eskalation = (await fristFuer(ctx, c, { art: 'lehrgangsfreigabe_eskalation', verband_id: l.zustaendiger_verband_id })).wert;
      if (!l.erinnert_am && ctx.jetzt >= plusTage(l.eingereicht_am, erinnerung)) {
        await daten.markieren(c, { id: l.id, marke: 'erinnert', jetzt: ctx.jetzt });
        await senden(ctx, c, await freigebende(ctx, c, l.zustaendiger_verband_id), 'lehrgang_freigabe_erinnerung', { titel: l.titel });
        ergebnis.erinnert++;
      }
      const v = await verbandFuer(ctx, c, { id: l.zustaendiger_verband_id });
      if (!l.eskaliert_am && v.typ !== 'dachverband' && v.uebergeordnet_id && ctx.jetzt >= plusTage(l.eingereicht_am, eskalation)) {
        await daten.markieren(c, { id: l.id, marke: 'eskaliert', jetzt: ctx.jetzt });
        await senden(ctx, c, await freigebende(ctx, c, v.uebergeordnet_id), 'lehrgang_freigabe_eskalation', { titel: l.titel });
        ergebnis.eskaliert++;
      }
    });
  }
  return ergebnis;
}

// ---- Änderung nach Freigabe und Absage (Story 11.4) ----
const FELDER_ALT_NEU = ['titel', 'beschreibung', 'beginn', 'ende', 'ort', 'leitung', 'max_teilnehmer', 'anmeldeschluss', 'mindestalter_jahre', 'gebuehr_cent', 'offen_fuer_verband_id'];
const wert = (v) => (v instanceof Date ? v.toISOString() : v ?? null);

function forderungsAnlass(l, a) {
  return {
    art: 'lehrgangsgebuehr', bezug_art: 'lehrgang_anmeldung', bezug_id: a.id, zahler: { art: 'person', id: a.person_id }, verein_id: a.verein_id, datum: tagVon(l.beginn), person_id: a.person_id,
    veranstalter: l.veranstalter_verein_id ? { art: 'verein', id: l.veranstalter_verein_id } : { art: 'verband', id: l.veranstalter_verband_id }, betrag_cent: l.gebuehr_cent,
  };
}

export const lehrgangAendern = (ctx, db, { id, ...felder }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, id, { sperren: true });
  if (!r.antragsteller && !r.bereich) throw nichtGefundenFehler();
  if (!['entwurf', 'eingereicht', 'veroeffentlicht'].includes(l.status)) throw konfliktFehler('Der Lehrgang lässt sich in diesem Status nicht mehr ändern', 'status_unzulaessig');
  const freigegeben = l.status === 'veroeffentlicht';
  if (felder.gebuehr_cent !== undefined && felder.gebuehr_cent !== l.gebuehr_cent && freigegeben && !r.bereich) throw nichtGefundenFehler(); // nach der Freigabe nur die Freigabestelle
  if (freigegeben && !r.antragsteller && !r.bereich) throw nichtGefundenFehler();
  const neu = { ...l, ...felder };
  if (new Date(neu.ende) < new Date(neu.beginn)) throw fehler(422, 'Das Ende liegt vor dem Beginn', 'zeitraum_ungueltig');
  if (neu.anmeldeschluss && new Date(neu.anmeldeschluss) > new Date(neu.beginn)) throw fehler(422, 'Der Anmeldeschluss liegt nach dem Beginn', 'zeitraum_ungueltig');
  const geaendert = FELDER_ALT_NEU.filter((n) => felder[n] !== undefined && wert(felder[n]) !== wert(l[n]));
  if (!geaendert.length) return sicht(l);
  await daten.lehrgangAendern(c, id, Object.fromEntries(geaendert.map((n) => [n, felder[n]])));
  const nach = await daten.lehrgangLesen(c, id);
  if (freigegeben) {
    const altWerte = Object.fromEntries(geaendert.map((n) => [n, wert(l[n])]));
    const neuWerte = Object.fromEntries(geaendert.map((n) => [n, wert(nach[n])]));
    await audit.schreiben(ctx, c, { aktion: 'lehrgang_geaendert', objekt_art: 'lehrgang', objekt_id: id, alt: altWerte, neu: neuWerte });
    if (geaendert.includes('gebuehr_cent')) {
      await daten.freigabeProtokollieren(c, { lehrgangId: id, entscheidung: 'freigegeben', art: r.exakt && l.beantragt_von === ctx.benutzer.id ? 'selbst' : 'normal', grund: 'Gebührenänderung', gebuehrAlt: l.gebuehr_cent, gebuehrNeu: nach.gebuehr_cent, von: ctx.benutzer.id, jetzt: ctx.jetzt });
      for (const a of await daten.aktiveAnmeldungen(c, id)) await forderungAnpassen(ctx, c, forderungsAnlass(nach, a), { grund: 'Gebührenänderung des Lehrgangs' });
    }
    const betroffene = [...await daten.aktiveAnmeldungen(c, id), ...await daten.warteliste(c, id)];
    await daten.markieren(c, { id, marke: 'geaendert', jetzt: ctx.jetzt });
    await senden(ctx, c, await Promise.all(betroffene.map((a) => daten.personBenutzer(c, a.person_id))), 'lehrgang_geaendert', { titel: nach.titel });
    if (geaendert.includes('max_teilnehmer')) await nachruecken(ctx, c, nach);
  }
  return sicht(await daten.lehrgangLesen(c, id));
});

export const lehrgangAbsagen = (ctx, db, { id, grund = null }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, id, { sperren: true });
  if (!r.antragsteller && !r.bereich) throw nichtGefundenFehler();
  if (!['entwurf', 'eingereicht', 'freigegeben', 'veroeffentlicht'].includes(l.status)) throw konfliktFehler('Der Lehrgang lässt sich nicht mehr absagen', 'status_unzulaessig');
  if (l.status === 'veroeffentlicht' && new Date(ctx.jetzt) >= new Date(l.beginn)) throw konfliktFehler('Der Lehrgang hat schon begonnen', 'lehrgang_begonnen');
  const betroffene = [...await daten.aktiveAnmeldungen(c, id), ...await daten.warteliste(c, id)];
  await wechsel(c, l, 'abgesagt', {});
  await forderungenKorrigieren(ctx, c, { bezug_art: 'lehrgang_anmeldung', bezug_ids: betroffene.map((a) => a.id), grund: 'Lehrgang abgesagt' });
  for (const a of betroffene) await daten.anmeldungStatus(c, { id: a.id, status: 'abgemeldet' });
  await audit.schreiben(ctx, c, { aktion: 'lehrgang_abgesagt', objekt_art: 'lehrgang', objekt_id: id, alt: { status: 'veroeffentlicht' }, neu: { status: 'abgesagt' }, grund });
  await senden(ctx, c, await Promise.all(betroffene.map((a) => daten.personBenutzer(c, a.person_id))), 'lehrgang_abgesagt', { titel: l.titel });
  return sicht(await daten.lehrgangLesen(c, id));
});

// ---- Organisatoren ----
export const organisatorSetzen = (ctx, db, { id, benutzer_id }) => schreibe(db, async (c) => {
  const { r } = await laden(ctx, c, id);
  if (!r.antragsteller && !r.bereich) throw nichtGefundenFehler();
  await daten.organisatorSetzen(c, { id, benutzerId: benutzer_id });
  return { organisatoren: await daten.organisatoren(c, id) };
});
export const organisatorEntfernen = (ctx, db, { id, benutzer_id }) => schreibe(db, async (c) => {
  const { r } = await laden(ctx, c, id);
  if (!r.antragsteller && !r.bereich) throw nichtGefundenFehler();
  await daten.organisatorEntfernen(c, { id, benutzerId: benutzer_id });
  return { organisatoren: await daten.organisatoren(c, id) };
});

// ---- Anmeldung, Warteliste (Story 11.5) ----
async function voraussetzungenFehlen(ctx, db, { l, typ, person_id }) {
  const regeln = l.voraussetzungen_stand?.voraussetzungen ?? typ.voraussetzungen;
  const tag = tagVon(l.beginn);
  const fehlt = [];
  const alter = await daten.personAlter(db, { personId: person_id, tag });
  const mindest = Math.max(l.mindestalter_jahre ?? 0, l.voraussetzungen_stand?.mindestalter_jahre ?? 0, ...regeln.filter((v) => v.art === 'mindestalter').map((v) => v.mindestalter_jahre));
  if (mindest > 0 && (alter === null || alter < mindest)) fehlt.push({ art: 'mindestalter', mindestalter_jahre: mindest });
  const rang = await daten.personRang(db, person_id);
  for (const v of regeln) {
    if (v.art === 'graduierung' && (rang ?? 0) < v.min_rang) fehlt.push({ art: 'graduierung', min_rang: v.min_rang });
    if (v.art === 'lizenz' && !await daten.personHatLizenz(db, { personId: person_id, lizenzartId: v.lizenzart_id, tag, gueltig: v.lizenz_muss_gueltig_sein !== false })) fehlt.push({ art: 'lizenz', lizenzart_id: v.lizenzart_id });
  }
  if (!await daten.personImVerband(db, { personId: person_id, verbandId: l.offen_fuer_verband_id })) fehlt.push({ art: 'teilnehmerkreis', verband_id: l.offen_fuer_verband_id });
  return fehlt;
}

async function darfFuerPerson(ctx, db, l, r, personId) {
  if (verwaltet(r)) return true;
  if (ctx.benutzer.person_id && ctx.benutzer.person_id === personId) {
    const alter = await daten.personAlter(db, { personId, tag: tagVon(ctx.jetzt) });
    if (alter === null || alter >= 14) return true;
  }
  if (await daten.benutzerHatZugriff(db, { benutzerId: ctx.benutzer.id, personId })) return true;
  const verein = await daten.personHeimatverein(db, personId);
  return !!verein && darf(ctx, 'lehrgang_teilnahme:AENDERN', await ladeZiel(ctx, db, { vereine: [verein] }));
}

async function gebuehrErzeugen(ctx, c, l, a) {
  if (!l.gebuehr_cent) return null;
  if (!a.verein_id) throw fehler(422, 'Für die Gebühr fehlt der Verein der Person', 'verein_fehlt');
  return forderungErzeugen(ctx, c, forderungsAnlass(l, a));
}

export const anmelden = (ctx, db, { lehrgang_id, person_id, verein_id = null }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, lehrgang_id, { sperren: true });
  if (!await darfFuerPerson(ctx, c, l, r, person_id)) throw nichtGefundenFehler();
  if (l.status !== 'veroeffentlicht') throw konfliktFehler('Zu diesem Lehrgang kann man sich nicht anmelden', 'nicht_veroeffentlicht');
  if ((l.anmeldeschluss && new Date(ctx.jetzt) > new Date(l.anmeldeschluss)) || new Date(ctx.jetzt) >= new Date(l.beginn)) throw konfliktFehler('Der Anmeldeschluss ist vorbei', 'anmeldeschluss_vorbei');
  const typ = await daten.typLesen(c, l.lehrgangstyp_id);
  const fehlt = await voraussetzungenFehlen(ctx, c, { l, typ, person_id });
  if (fehlt.length) throw fehler(422, 'Die Voraussetzungen sind nicht erfüllt', 'voraussetzung_nicht_erfuellt', { fehlend: fehlt });
  const verein = verein_id ?? await daten.personHeimatverein(c, person_id);
  const voll = l.max_teilnehmer !== null && await daten.belegt(c, lehrgang_id) >= l.max_teilnehmer;
  const status = voll ? 'warteliste' : 'angemeldet';
  const neu = await daten.anmeldungAnlegen(c, { lehrgangId: lehrgang_id, personId: person_id, vereinId: verein, von: ctx.benutzer.id, jetzt: ctx.jetzt, status, verbindlichAm: voll ? null : ctx.jetzt });
  if (!neu) throw konfliktFehler('Die Person ist schon angemeldet', 'bereits_angemeldet');
  const a = await daten.anmeldungNachId(c, neu.id);
  if (!voll) await gebuehrErzeugen(ctx, c, l, a);
  await senden(ctx, c, [await daten.personBenutzer(c, person_id)], 'lehrgang_angemeldet', { titel: l.titel, warteliste: voll });
  return { id: a.id, status };
});

/** Rückt aus der Warteliste nach Anmeldezeit nach, solange Plätze frei sind; prüft die Voraussetzungen erneut und macht die Anmeldung verbindlich. */
async function nachruecken(ctx, c, l) {
  const typ = await daten.typLesen(c, l.lehrgangstyp_id);
  for (const w of await daten.warteliste(c, l.id)) {
    if (l.max_teilnehmer !== null && await daten.belegt(c, l.id) >= l.max_teilnehmer) break;
    if ((await voraussetzungenFehlen(ctx, c, { l, typ, person_id: w.person_id })).length) {
      await daten.anmeldungStatus(c, { id: w.id, status: 'abgemeldet' });
      continue;
    }
    await daten.anmeldungStatus(c, { id: w.id, status: 'angemeldet', verbindlichAm: ctx.jetzt });
    await gebuehrErzeugen(ctx, c, l, w);
    await senden(ctx, c, [await daten.personBenutzer(c, w.person_id)], 'lehrgang_nachgerueckt', { titel: l.titel });
  }
}

export const abmelden = (ctx, db, { lehrgang_id, person_id }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, lehrgang_id, { sperren: true });
  if (!await darfFuerPerson(ctx, c, l, r, person_id)) throw nichtGefundenFehler();
  const a = await daten.anmeldungLesen(c, { lehrgangId: lehrgang_id, personId: person_id });
  if (!a || !['angemeldet', 'warteliste'].includes(a.status)) throw nichtGefundenFehler();
  if (new Date(ctx.jetzt) >= new Date(l.beginn)) throw konfliktFehler('Der Lehrgang hat schon begonnen', 'lehrgang_begonnen');
  const vorSchluss = !l.anmeldeschluss || new Date(ctx.jetzt) <= new Date(l.anmeldeschluss);
  let aenderungsfrei = false;
  if (l.aenderung_mitgeteilt_am) {
    const tage = (await fristFuer(ctx, c, { art: 'lehrgangsaenderung_stornierung', verband_id: l.zustaendiger_verband_id })).wert;
    aenderungsfrei = new Date(ctx.jetzt) <= plusTage(l.aenderung_mitgeteilt_am, tage);
  }
  const kostenfrei = a.status === 'warteliste' || vorSchluss || aenderungsfrei;
  await daten.anmeldungStatus(c, { id: a.id, status: 'abgemeldet' });
  if (kostenfrei) await forderungenKorrigieren(ctx, c, { bezug_art: 'lehrgang_anmeldung', bezug_ids: [a.id], grund: 'Abmeldung' });
  if (a.status === 'angemeldet') await nachruecken(ctx, c, l);
  return { status: 'abgemeldet', kostenfrei };
});

/** Nach dem Anmeldeschluss erlassen die Freigabestelle oder der Verbandskassierer die Gebühr einer Abmeldung. */
export const gebuehrErlassen = (ctx, db, { lehrgang_id, person_id, grund }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, lehrgang_id, { sperren: true });
  const kassierer = ctx.kontext?.art === 'verband' && darf(ctx, 'forderungen:AENDERN', await ladeZiel(ctx, c, { verbaende: [l.zustaendiger_verband_id] }));
  if (!r.bereich && !kassierer) throw nichtGefundenFehler();
  if (leer(grund)) throw fehler(422, 'Der Grund fehlt', 'grund_fehlt');
  const a = await daten.anmeldungLesen(c, { lehrgangId: lehrgang_id, personId: person_id });
  if (!a) throw nichtGefundenFehler();
  let n = 0;
  for (const f of await forderungenVon(ctx, c, { bezug_art: 'lehrgang_anmeldung', bezug_id: a.id })) {
    if (['zurueckgestellt', 'offen', 'abgerechnet'].includes(f.status)) { await forderungStornieren(ctx, c, { id: f.id, grund }); n++; }
  }
  return { erlassen: n };
});

export async function anmeldungenLesen(ctx, db, { lehrgang_id }) {
  const { l, r } = await laden(ctx, db, lehrgang_id);
  if (!verwaltet(r)) throw nichtGefundenFehler();
  const liste = await daten.anmeldungen(db, { lehrgangId: lehrgang_id });
  // Veranstalter sehen nur Name, Verein, Grad und Geburtsjahr
  return {
    anmeldungen: liste.map((a) => ({
      person_id: a.person_id, status: a.status, angemeldet_am: a.angemeldet_am, anwesend: a.anwesend, ergebnis: a.ergebnis, verein_id: a.verein_id,
      person: { vorname: a.person.vorname, nachname: a.person.nachname, geburtsjahr: a.person.geburtsdatum ? Number(String(a.person.geburtsdatum).slice(0, 4)) : null, rang: a.rang },
    })),
    max_teilnehmer: l.max_teilnehmer,
  };
}

export const teilnehmerBenachrichtigen = (ctx, db, { lehrgang_id, titel, text }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, lehrgang_id);
  if (!verwaltet(r)) throw nichtGefundenFehler();
  const alle = [...await daten.aktiveAnmeldungen(c, lehrgang_id), ...await daten.warteliste(c, lehrgang_id)];
  const ids = await Promise.all(alle.map((a) => daten.personBenutzer(c, a.person_id)));
  await benachrichtigung.senden(ctx, c, { empfaenger: [...new Set(ids.filter(Boolean))].map((benutzer_id) => ({ benutzer_id })), art: 'hinweis', daten: { titel: `${l.titel}: ${titel}`, text } });
  return { benachrichtigt: ids.filter(Boolean).length };
});

// ---- Anwesenheit, Abschluss, Nachweis, Lizenz (Story 11.6) ----
async function darfErteilen(ctx, c, typ, r) {
  if (ctx.rechte.super_admin) return true;
  const befugnisse = typ.befugnisse.filter((b) => b.aktion === 'erteilen');
  if (!befugnisse.length) return r.bereich;
  const arten = (await lizenzartenLesen(ctx, c)).lizenzarten;
  return befugnisse.some((b) => (b.rolle && ctx.rechte.quellen.some((q) => q.art === 'verbandsrolle' && q.schluessel === b.rolle))
    || (b.lizenzart_id && ctx.rechte.quellen.some((q) => q.art === 'lizenz' && q.schluessel === arten.find((a) => a.id === b.lizenzart_id)?.schluessel)));
}

export const anwesenheitErfassen = (ctx, db, { lehrgang_id, person_id, anwesend, ergebnis }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, lehrgang_id, { sperren: true });
  if (!verwaltet(r)) throw nichtGefundenFehler();
  if (l.status !== 'veroeffentlicht') throw konfliktFehler('Anwesenheit lässt sich nur bei veröffentlichten Lehrgängen erfassen', 'status_unzulaessig');
  const a = await daten.anmeldungLesen(c, { lehrgangId: lehrgang_id, personId: person_id });
  if (!a || a.status !== 'angemeldet') throw nichtGefundenFehler();
  if (ergebnis !== undefined) {
    const typ = await daten.typLesen(c, l.lehrgangstyp_id);
    if (!typ.mit_erfolgskontrolle) throw fehler(422, 'Der Typ hat keine Erfolgskontrolle', 'keine_erfolgskontrolle');
    if (!await darfErteilen(ctx, c, typ, r)) throw nichtGefundenFehler();
  }
  await daten.anwesenheitSetzen(c, { id: a.id, anwesend: anwesend ?? null, ergebnis: ergebnis ?? null, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  return { person_id, anwesend: anwesend ?? a.anwesend, ergebnis: ergebnis ?? a.ergebnis };
});

const nachweisCode = (code) => sha256(code).slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, '$1-');

async function nachweisAusstellen(ctx, c, { l, typ, a, ergebnis, lizenzText, veranstalter, kek }) {
  const person = await daten.personKerndaten(c, a.person_id);
  const inhalt = { t: l.titel, v: person.vorname, n: person.nachname, g: person.geburtsdatum, d: [tagVon(l.beginn), tagVon(l.ende)], e: ergebnis, l: lizenzText ?? null, a: veranstalter, le: typ.lerneinheiten ?? null, id: a.id };
  const { code, kid } = await signieren(ctx, c, { inhalt, kek });
  const { id } = await daten.nachweisAnlegen(c, {
    anmeldungId: a.id, personId: a.person_id, lehrgangId: l.id, typId: typ.id, titel: l.titel, von: tagVon(l.beginn), bis: tagVon(l.ende), veranstalter, lerneinheiten: typ.lerneinheiten, ergebnis, lizenz: lizenzText,
    jetzt: ctx.jetzt, signatur: code, kid, pruefcode: nachweisCode(code),
  });
  return id;
}

/**
 * Abschluss: schreibt die Teilnahmen fest, stellt signierte Nachweise aus und erteilt oder verlängert Lizenzen, atomar. Die Voraussetzungen werden erneut geprüft;
 * wer sie nicht mehr erfüllt, bekommt den Nachweis, aber keine Lizenz.
 */
export const lehrgangAbschliessen = (ctx, db, { id, kek }) => schreibe(db, async (c) => {
  const { l, r } = await laden(ctx, c, id, { sperren: true });
  if (!r.antragsteller && !r.bereich) throw nichtGefundenFehler();
  if (l.status !== 'veroeffentlicht') throw konfliktFehler('Nur ein laufender Lehrgang lässt sich abschließen', 'status_unzulaessig');
  if (new Date(ctx.jetzt) < new Date(l.beginn)) throw konfliktFehler('Der Lehrgang hat noch nicht begonnen', 'lehrgang_nicht_begonnen');
  const typ = await daten.typLesen(c, l.lehrgangstyp_id);
  if (typ.ergebnis && !await darfErteilen(ctx, c, typ, r)) throw nichtGefundenFehler();
  const veranstalter = l.veranstalter_verein_id ? (await vereinFuer(ctx, c, { id: l.veranstalter_verein_id })).name : (await verbandFuer(ctx, c, { id: l.veranstalter_verband_id })).name;
  const erteilt = []; const ohneLizenz = []; const nachweise = [];
  await wechsel(c, l, 'durchgefuehrt', {});
  for (const w of await daten.warteliste(c, id)) await daten.anmeldungStatus(c, { id: w.id, status: 'abgemeldet' });
  for (const a of await daten.aktiveAnmeldungen(c, id)) {
    if (a.anwesend !== true) { await daten.anmeldungStatus(c, { id: a.id, status: 'nicht_erschienen' }); continue; }
    await daten.anmeldungStatus(c, { id: a.id, status: 'teilgenommen' });
    let ergebnis = 'teilgenommen';
    if (typ.mit_erfolgskontrolle) ergebnis = a.ergebnis === 'erfolgreich' ? 'erfolgreich' : 'nicht_erfolgreich';
    let lizenzText = null;
    if (typ.ergebnis && ergebnis !== 'nicht_erfolgreich' && (!typ.mit_erfolgskontrolle || ergebnis === 'erfolgreich')) {
      const fehlt = (await voraussetzungenFehlen(ctx, c, { l, typ, person_id: a.person_id })).filter((f) => f.art !== 'teilnehmerkreis');
      if (fehlt.length) ohneLizenz.push(a.person_id);
      else {
        const lz = await ausLehrgangErteilen(ctx, c, { person_id: a.person_id, lizenzart_id: typ.ergebnis.lizenzart_id, verband_id: typ.verband_id, laufzeit_monate: typ.ergebnis.laufzeit_monate });
        await daten.lizenzMerken(c, { id: a.id, lizenzId: lz.id });
        lizenzText = typ.ergebnis.lizenzart_id;
        erteilt.push({ person_id: a.person_id, ...lz });
      }
    }
    nachweise.push(await nachweisAusstellen(ctx, c, { l, typ, a, ergebnis, lizenzText, veranstalter, kek }));
    await senden(ctx, c, [await daten.personBenutzer(c, a.person_id)], 'nachweis_ausgestellt', { titel: l.titel });
  }
  await wechsel(c, l, 'abgeschlossen', { abgeschlossenVon: ctx.benutzer.id, abgeschlossenAm: ctx.jetzt });
  await audit.schreiben(ctx, c, { aktion: 'lehrgang_abgeschlossen', objekt_art: 'lehrgang', objekt_id: id, neu: { nachweise: nachweise.length, lizenzen: erteilt.length, ohne_lizenz: ohneLizenz.length } });
  return { status: 'abgeschlossen', nachweise: nachweise.length, lizenzen: erteilt, ohne_lizenz: ohneLizenz };
});

// ---- Nachweise abrufen, prüfen, widerrufen ----
const nachweisSicht = ({ signatur, ...n }) => ({ ...n, code: signatur });
async function eigenOderZugriff(ctx, db, personId) {
  if (!ctx.benutzer || ctx.rechte.geraet) return false;
  return ctx.rechte.super_admin || ctx.benutzer.person_id === personId || await daten.benutzerHatZugriff(db, { benutzerId: ctx.benutzer.id, personId });
}
export async function nachweiseLesen(ctx, db, { person_id }) {
  if (!await eigenOderZugriff(ctx, db, person_id)) throw nichtGefundenFehler();
  return { nachweise: (await daten.nachweiseVon(db, person_id)).map(nachweisSicht) };
}
export async function nachweisPruefen(ctx, db, { pruefcode }) {
  if (!ctx.benutzer) throw nichtGefundenFehler();
  const n = await daten.nachweisNachCode(db, pruefcode.toUpperCase());
  if (!n) return { gueltig: false };
  const p = await daten.personKerndaten(db, n.person_id);
  return { gueltig: !n.widerrufen_am, widerrufen: !!n.widerrufen_am, titel: n.titel, datum_von: n.datum_von, datum_bis: n.datum_bis, ergebnis: n.ergebnis, veranstalter: n.veranstalter, person: { vorname: p.vorname, nachname: p.nachname } };
}
export const nachweisWiderrufen = (ctx, db, { id, grund }) => schreibe(db, async (c) => {
  if (!ctx.benutzer || ctx.rechte.geraet) throw nichtGefundenFehler();
  const n = await daten.nachweisLesen(c, id);
  if (!n) throw nichtGefundenFehler();
  const l = await daten.lehrgangLesen(c, n.lehrgang_id);
  const r = await rollen(ctx, c, l);
  if (!r.bereich) throw nichtGefundenFehler();
  if (leer(grund)) throw fehler(422, 'Ein Widerruf braucht einen Grund', 'grund_fehlt');
  if (n.widerrufen_am) throw konfliktFehler('Der Nachweis ist schon widerrufen', 'status_unzulaessig');
  await daten.nachweisWiderrufen(c, { id, jetzt: ctx.jetzt, grund });
  await audit.schreiben(ctx, c, { aktion: 'nachweis_widerrufen', objekt_art: 'lehrgang_nachweis', objekt_id: id, alt: { widerrufen: false }, neu: { widerrufen: true }, grund });
  return nachweisSicht(await daten.nachweisLesen(c, id));
});

// ---- Pflichtlehrgänge bei der Prüfungsanmeldung (Story 11.7) ----
/** Liefert die Pflichtlehrgänge ({ lehrgangstyp, hoechstens_monate_alt }), für die die Person keinen wirksamen Nachweis hat. */
export async function pflichtlehrgaengeFehlen(ctx, db, { person_id, lehrgaenge, tag }) {
  const fehlen = [];
  for (const p of lehrgaenge ?? []) {
    if (!await daten.wirksamerNachweis(db, { personId: person_id, lehrgangstyp: p.lehrgangstyp, tag, hoechstensMonateAlt: p.hoechstens_monate_alt ?? null })) fehlen.push(p.lehrgangstyp);
  }
  return fehlen;
}

// ---- Zusammenführung zweier Personen (Story 3.11, 11.6) ----
/** Nachweise der Dublette werden widerrufen und für die führende Person neu ausgestellt; bei doppelter Anmeldung bleibt die ältere. */
export async function zusammenfuehren(ctx, db, { fuehrend, dublette, kek }) {
  verlangeTransaktion(db, 'lehrgaenge.zusammenfuehren');
  const grund = 'Personen zusammengeführt';
  const ihre = await daten.anmeldungenVon(db, dublette);
  const betroffeneLehrgaenge = new Set();
  for (const d of ihre) {
    betroffeneLehrgaenge.add(d.lehrgang_id);
    const f = await daten.anmeldungLesen(db, { lehrgangId: d.lehrgang_id, personId: fuehrend });
    for (const n of (await daten.aktiveNachweiseVon(db, dublette)).filter((x) => x.anmeldung_id === d.id)) await daten.nachweisWiderrufen(db, { id: n.id, jetzt: ctx.jetzt, grund });
    if (!f) { await daten.anmeldungUmhaengen(db, { id: d.id, nach: fuehrend }); continue; }
    if (new Date(d.angemeldet_am) < new Date(f.angemeldet_am)) await daten.anmeldungUebernehmen(db, { zielId: f.id, quelle: d });
    await daten.anmeldungStatus(db, { id: d.id, status: 'abgemeldet' });
    await forderungenKorrigieren(ctx, db, { bezug_art: 'lehrgang_anmeldung', bezug_ids: [d.id], grund });
  }
  if (!kek) return;
  for (const lehrgangId of betroffeneLehrgaenge) {
    const l = await daten.lehrgangLesen(db, lehrgangId);
    const a = await daten.anmeldungLesen(db, { lehrgangId, personId: fuehrend });
    if (!a || a.status !== 'teilgenommen' || (await daten.aktiveNachweiseVon(db, fuehrend)).some((n) => n.anmeldung_id === a.id)) continue;
    const typ = await daten.typLesen(db, l.lehrgangstyp_id);
    const veranstalter = l.veranstalter_verein_id ? (await vereinFuer(ctx, db, { id: l.veranstalter_verein_id })).name : (await verbandFuer(ctx, db, { id: l.veranstalter_verband_id })).name;
    await nachweisAusstellen(ctx, db, { l, typ, a, ergebnis: typ.mit_erfolgskontrolle ? (a.ergebnis === 'erfolgreich' ? 'erfolgreich' : 'nicht_erfolgreich') : 'teilgenommen', lizenzText: null, veranstalter, kek });
  }
}
