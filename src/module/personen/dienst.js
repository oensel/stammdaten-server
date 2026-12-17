import { inTransaktion, verlangeTransaktion } from '../../db.js';
import { ungueltigFehler, konfliktFehler, fehler, nichtGefundenFehler, zuVieleFehler } from '../../errors.js';
import * as audit from '../audit/dienst.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import * as graduierung from '../graduierung/dienst.js';
import * as judopass from '../judopass/dienst.js';
import * as lehrgaenge from '../lehrgaenge/dienst.js';
import * as lizenzen from '../lizenzen/dienst.js';
import { aufgeloesteVereineImTeilbaum, fristFuer, landesverbandVon, vereineImTeilbaum, vereineOhneKreis, vereinFuer, vereinLandVon } from '../organisation/dienst.js';
import { beendeDirektrechte, darf, darfFelder, konsolenCtx, ladeZiel, listenbereich, projiziere, verlangeAuf } from '../rechte/dienst.js';
import * as daten from './daten.js';

/**
 * FR-4: Person und erste Mitgliedschaft in einer Transaktion; der Verein wird Heimatverein. Eine Judopass-ID ist nur ein Hinweis:
 * Ob es sie gibt, wird nicht geprüft und nicht verraten (FR-6); der Landesverband erhält die Aufgabe zum Zusammenführen.
 */
export async function personAnlegen(ctx, db, { verein_id, person, eintritt = null, judopass_id = null }) {
  const ziel = await ladeZiel(ctx, db, { vereine: [verein_id], heimatverein_id: verein_id, person: { aktiv: true, rang: null, lizenzen: [] } });
  if (!darfFelder(ctx, 'mitglieder:ANLEGEN', 'person', Object.keys(person), ziel)) throw nichtGefundenFehler();
  if (person.geburtsdatum > ctx.jetzt.toISOString().slice(0, 10)) throw fehler(422, 'Das Geburtsdatum liegt in der Zukunft', 'geburtsdatum_ungueltig');
  return inTransaktion(db, async (c) => {
    const verein = await vereinFuer(ctx, c, { id: verein_id });
    if (!verein) throw nichtGefundenFehler();
    if (verein.aufgeloest_am) throw konfliktFehler('Der Verein ist aufgelöst', 'verein_aufgeloest');
    const von = ctx.benutzer.id;
    const { id: person_id } = await daten.personAnlegen(c, { ...person, vereinId: verein_id, judopassId: judopass_id, von });
    const mitgliedschaft = await daten.mitgliedschaftAnlegen(c, { personId: person_id, vereinId: verein_id, vorname: person.vorname, nachname: person.nachname, eintritt, von });
    await graduierung.neunterKyu(ctx, c, { person_id, mitglied_id: mitgliedschaft.id, verein_id, datum: eintritt ?? ctx.jetzt.toISOString().slice(0, 10) });
    if (judopass_id) {
      const lv = await landesverbandVon(ctx, c, { verein_id });
      await daten.aufgabeAnlegen(c, { art: 'person_zusammenfuehren', verbandId: lv?.id ?? null, personId: person_id, jetzt: ctx.jetzt, von });
    }
    return { person_id, heimatverein_id: verein_id, mitgliedschaft };
  });
}

const heute = (ctx) => ctx.jetzt.toISOString().slice(0, 10);
/** Hat die Person am Tag das Alter erreicht? Ohne Geburtsdatum nie. Am 29. Februar Geborene werden am 1. März älter. */
const mindestens = (person, jahre, tag) => !!person.geburtsdatum && `${Number(person.geburtsdatum.slice(0, 4)) + jahre}${person.geburtsdatum.slice(4)}` <= tag;

/** Nur diese Person (Einladung) oder das ganze Konto (fremdes Passwort) ist noch nicht bestätigt. */
const unbestaetigt = (ctx, person) => !!ctx.rechte.unbestaetigt || (person?.benutzer_id === ctx.benutzer.id && !!person.konto_unbestaetigt_seit);
const plusJahre = (tag, n) => { const d = new Date(`${tag}T00:00:00Z`); d.setUTCFullYear(d.getUTCFullYear() + n); return d.toISOString().slice(0, 10); };
/** Ab 18 ruht jeder Zugriff ohne gültige Freischaltung; ohne Geburtsdatum wirkt keiner (E103). */
const zugriffWirkt = (person, z, tag) => !!z && !!person.geburtsdatum && (z.art === 'vormund' || !mindestens(person, 18, tag) || (!!z.freigeschaltet_bis && z.freigeschaltet_bis >= tag));

/**
 * Ziele für darf(): Lesen dürfen alle Vereine der Person (ausgetreten zählt nur beim Heimatverein), ändern nur der Heimatverein.
 * `rang` bleibt leer, bis das Modul graduierung liefert (Epic 6): Rollen mit Gradfilter sehen hier vorerst niemanden.
 */
async function zieleFuer(ctx, db, person) {
  const ms = await daten.mitgliedschaften(db, person.id);
  // Am Gerät (PIN) gibt es keine Rechte als Person oder mit Zugriff: sie gälten über den Verein des Geräts hinaus
  const selbst = !ctx.rechte.geraet && person.benutzer_id === ctx.benutzer.id;
  const tag = heute(ctx);
  // Lernzugang (Link ohne Passwort, kann weitergeleitet werden): keine Personenakten anderer über Zugriffe
  const gefunden = selbst || ctx.rechte.geraet || ctx.rechte.lernzugang ? null : await daten.zugriffFuer(db, { personId: person.id, benutzerId: ctx.benutzer.id });
  const zugriff = zugriffWirkt(person, gefunden, tag) ? gefunden : null;
  const vereine = [...new Set([person.heimatverein_id, ...ms.filter((m) => m.status !== 'ausgetreten').map((m) => m.verein_id)])];
  const basis = { heimatverein_id: person.heimatverein_id, person: { aktiv: ms.some((m) => m.status === 'aktiv'), rang: null, lizenzen: [] } };
  return {
    ms, selbst, zugriff,
    lesen: await ladeZiel(ctx, db, { ...basis, vereine, eigen: selbst || !!zugriff }),
    aendern: await ladeZiel(ctx, db, { ...basis, vereine: [person.heimatverein_id], eigen_kontakt: !unbestaetigt(ctx, person) && ((selbst && mindestens(person, 14, tag)) || zugriff?.umfang === 'aendern') }),
  };
}

/** Lädt die Person mit ihren Zielen; kein Leserecht → 404. */
async function mitZielen(ctx, db, person) {
  if (!person) throw nichtGefundenFehler();
  const z = await zieleFuer(ctx, db, person);
  if (!darf(ctx, 'mitglieder:LESEN', z.lesen)) throw nichtGefundenFehler();
  return z;
}

const ansicht = (ctx, person, z) => ({
  ...projiziere(ctx, 'person', person, z.lesen),
  // Ein Verein erfährt nichts über Mitgliedschaften in anderen Vereinen (FR-7)
  mitgliedschaften: z.ms.filter((m) => z.lesen.eigen || (ctx.kontext?.art === 'verein' && ctx.kontext.id === m.verein_id)),
});

export async function personLesen(ctx, db, { id }) {
  const person = await daten.personLesen(db, id);
  // Eine zusammengeführte Person ist nur ein Verweis (für den Abgleich); wer die führende Person lesen darf, erfährt ihn
  if (person?.zusammengefuehrt_in) {
    const fuehrend = await daten.personLesen(db, person.zusammengefuehrt_in);
    await mitZielen(ctx, db, fuehrend);
    return { id: person.id, zusammengefuehrt_in: person.zusammengefuehrt_in };
  }
  return ansicht(ctx, person, await mitZielen(ctx, db, person));
}

// ---- Führungszeugnis-Einsicht (FR-29): Recht und Mitgliedschaft im Verein prüft personen, die Einsicht führt lizenzen ----
async function einsichtVerein(ctx, c, verein_id, person_id, recht) {
  await verlangeAuf(ctx, c, recht, { vereine: [verein_id] });
  const m = await daten.mitgliedschaftIn(c, { personId: person_id, vereinId: verein_id });
  if (!m || m.geloescht_am) throw nichtGefundenFehler();
}
export const einsichtErfassen = (ctx, db, { verein_id, person_id, ...angaben }) => inTransaktion(db, async (c) => {
  await einsichtVerein(ctx, c, verein_id, person_id, 'fuehrungszeugnis:ANLEGEN');
  return lizenzen.einsichtErfassen(ctx, c, { verein_id, person_id, ...angaben });
});
export const einsichtenLesen = (ctx, db, { verein_id }) => inTransaktion(db, async (c) => {
  await verlangeAuf(ctx, c, 'fuehrungszeugnis:LESEN', { vereine: [verein_id] });
  return { einsichten: await lizenzen.einsichtenDesVereins(ctx, c, { verein_id }) };
});
export const einsichtAbfragen = (ctx, db, { verein_id, person_id }) => inTransaktion(db, async (c) => {
  await einsichtVerein(ctx, c, verein_id, person_id, 'fuehrungszeugnis:LESEN');
  return lizenzen.einsichtAbfragen(ctx, c, { verein_id, person_id });
});
export const taetigkeitBeenden = (ctx, db, { verein_id, person_id }) => inTransaktion(db, async (c) => {
  await einsichtVerein(ctx, c, verein_id, person_id, 'fuehrungszeugnis:AENDERN');
  if (!await lizenzen.taetigkeitBeendet(ctx, c, { verein_id, person_id })) throw nichtGefundenFehler();
  return lizenzen.einsichtAbfragen(ctx, c, { verein_id, person_id });
});

/** Graduierungen der Person (FR-18): wer die Person lesen darf, sieht ihre Grade. */
export async function graduierungenLesen(ctx, db, { id, art = null }) {
  await mitZielen(ctx, db, await daten.personLesen(db, id));
  return { graduierungen: await graduierung.graduierungenVonArt(ctx, db, { person_id: id, art }) };
}

/** Modulfortschritt (FR-36): sichtbar für wer die Person lesen darf (Person, Eltern, Verein, Verbände im Rahmen ihrer Rechte). */
export async function modulfortschrittLesen(ctx, db, { id, art = null }) {
  await mitZielen(ctx, db, await daten.personLesen(db, id));
  return graduierung.modulfortschritt(ctx, db, { person_id: id, art });
}

/** Nacherfassung alter Urkunden: nur Admins (graduierung:ANLEGEN); der Verein muss eine Mitgliedschaft der Person sein. */
export const graduierungNacherfassen = (ctx, db, { id, verein_id, ...angaben }) => inTransaktion(db, async (c) => {
  const person = await daten.personLesen(c, id);
  if (!person) throw nichtGefundenFehler();
  await verlangeAuf(ctx, c, 'graduierung:ANLEGEN', { vereine: [verein_id], heimatverein_id: person.heimatverein_id });
  const m = await daten.mitgliedschaftIn(c, { personId: id, vereinId: verein_id });
  if (!m || m.geloescht_am) throw nichtGefundenFehler();
  return graduierung.nacherfassen(ctx, c, { person_id: id, mitglied_id: m.id, verein_id, ...angaben });
});

/** Judopass mit aktuellem Code (FR-32): die Person und alle Zugriffsberechtigten sehen ihn gleichzeitig. */
export async function judopassLesen(ctx, db, { id }) {
  await mitZielen(ctx, db, await daten.personLesen(db, id));
  return judopass.passLesen(ctx, db, { person_id: id });
}

/** Lizenzen der Person (FR-18): wer die Person lesen darf, sieht ihre Lizenzen. */
export async function lizenzenLesen(ctx, db, { id, gradart = null }) {
  await mitZielen(ctx, db, await daten.personLesen(db, id));
  return lizenzen.lizenzenVon(ctx, db, { person_id: id, gradart });
}

/** FR-5: Kontaktdaten ändern Heimatverein, Person ab 14 und Benutzer mit Zugriff; andere Vereine lesen nur. */
export const kontaktAendern = (ctx, db, { id, version, aenderung }) => inTransaktion(db, async (c) => {
  if (!Object.keys(aenderung).length) throw ungueltigFehler('Keine änderbaren Felder angegeben');
  const alt = await daten.personSperren(c, id);
  const z = await mitZielen(ctx, c, alt);
  if (!darfFelder(ctx, 'mitglieder:AENDERN', 'person', Object.keys(aenderung), z.aendern)) throw fehler(422, 'Diese Kontaktdaten darfst du nicht ändern', 'feld_nicht_erlaubt');
  if (alt.aenderungs_nr !== version) throw fehler(412, 'Der Datensatz wurde inzwischen geändert', 'version_veraltet');
  return ansicht(ctx, await daten.kontaktAendern(c, { ...alt, ...aenderung, von: ctx.benutzer.id }), z);
});

/** Eigene Person und Personen mit wirksamem Zugriff, unabhängig vom Kontext (FR-15, FR-18). */
export async function meinePersonen(ctx, db) {
  const tag = heute(ctx);
  const ps = [];
  for (const p of await daten.personenFuerBenutzer(db, ctx.benutzer.id)) {
    const z = await zieleFuer(ctx, db, p);
    if (!z.lesen.eigen || !darf(ctx, 'mitglieder:LESEN', z.lesen)) continue;
    ps.push({ ...ansicht(ctx, p, z), selbst: z.selbst, zugriff: z.zugriff ? { art: z.zugriff.art, umfang: z.zugriff.umfang } : null, volljaehrig: mindestens(p, 18, tag) });
  }
  return { personen: ps };
}

// ---- Zugriffe erteilen und entziehen (FR-17, E86, E103) ----
const VERSTOSS = {
  personen_zugriff_aktiv_uq: [409, 'Dieser Benutzer hat schon einen Zugriff', 'zugriff_vorhanden'],
  zugriff_benutzer_unbekannt: [404, 'Benutzer nicht gefunden', 'benutzer_unbekannt'],
  zugriff_ohne_geburtsdatum: [422, 'Ohne Geburtsdatum der Person gibt es keinen Zugriff', 'geburtsdatum_fehlt'],
  zugriff_selbst: [422, 'Die Person selbst braucht keinen Zugriff', 'zugriff_selbst'],
  vormund_braucht_nachweis: [422, 'Ein Vormund braucht einen vom Heimatverein bestätigten Nachweis', 'nachweis_fehlt'],
  zugriff_berechtigter_minderjaehrig: [422, 'Berechtigte müssen volljährig sein', 'berechtigter_minderjaehrig'],
};
async function schreibe(db, fn) {
  try {
    return await inTransaktion(db, fn);
  } catch (e) {
    const v = Object.hasOwn(VERSTOSS, e.constraint ?? '') && VERSTOSS[e.constraint];
    throw v ? fehler(...v) : e;
  }
}

const appSchreibt = (ctx) => ctx.rechte.app_scopes.includes('mitglieder:schreiben');

/** In welcher Eigenschaft verwaltet der Benutzer die Zugriffe? 'heimat' | 'person' | 'eltern' | null. */
function verwaltetAls(ctx, person, z) {
  const bestaetigt = !ctx.rechte.unbestaetigt;
  if (bestaetigt && !unbestaetigt(ctx, person) && z.selbst && mindestens(person, 18, heute(ctx))) return 'person';
  // Heimatverein nur mit vollem Änderungsrecht im Kontext dieses Vereins; kein Feldfilter, keine Verbandsrolle
  if (ctx.kontext?.art === 'verein' && ctx.kontext.id === person.heimatverein_id
    && darfFelder(ctx, 'mitglieder:AENDERN', 'person', ['vorname', 'email'], z.aendern)) return 'heimat';
  return bestaetigt && z.zugriff?.art === 'erziehungsberechtigt' ? 'eltern' : null;
}

/** Die übrigen Erziehungsberechtigten erfahren von jeder Änderung. */
async function meldeZugriff(ctx, c, person, art, ausser) {
  const empfaenger = (await daten.zugriffeVon(c, person.id))
    .filter((x) => x.art === 'erziehungsberechtigt' && zugriffWirkt(person, x, heute(ctx)) && !ausser.includes(x.benutzer_id)).map(({ benutzer_id }) => ({ benutzer_id }));
  await benachrichtigung.senden(ctx, c, { empfaenger, art, daten: { vorname: person.vorname } });
}

export const zugriffErteilen = (ctx, db, { id, benutzer_id, art, umfang, nachweis_id = null }) => schreibe(db, async (c) => {
  const person = await daten.personSperren(c, id);
  const z = await mitZielen(ctx, c, person);
  const als = verwaltetAls(ctx, person, z);
  if (!als || !appSchreibt(ctx)) throw nichtGefundenFehler();
  if (als === 'eltern' && (art !== 'bevollmaechtigt' || umfang !== 'lesen')) throw fehler(422, 'Dritten darfst du nur Lesezugriff geben', 'nur_lesezugriff');
  if (art === 'vormund') {
    // FR-76: nur der Heimatverein, nur mit von ihm bestätigtem Nachweis
    if (als !== 'heimat') throw nichtGefundenFehler();
    if (!nachweis_id) throw fehler(...VERSTOSS.vormund_braucht_nachweis);
  } else if (nachweis_id) throw ungueltigFehler('Ein Nachweis gehört nur zu einem Vormund');
  if (benutzer_id === ctx.benutzer.id) throw fehler(422, 'Dir selbst kannst du keinen Zugriff geben', 'selbsterteilung');
  // Ab 18 wirkt ein Zugriff nur mit Freischaltung durch die Person selbst, je ein Jahr (E103)
  const bis = als === 'person' ? plusJahre(heute(ctx), 1) : null;
  const neu = await daten.zugriffAnlegen(c, { personId: id, benutzerId: benutzer_id, art, umfang, bis, nachweisId: nachweis_id, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  await audit.schreiben(ctx, c, { aktion: 'recht_vergeben', objekt_art: 'personen_zugriff', objekt_id: neu.id, neu });
  await meldeZugriff(ctx, c, person, 'zugriff_erteilt', [ctx.benutzer.id, benutzer_id]);
  return neu;
});

export async function zugriffeLesen(ctx, db, { id }) {
  const person = await daten.personLesen(db, id);
  const z = await mitZielen(ctx, db, person);
  if (!verwaltetAls(ctx, person, z)) throw nichtGefundenFehler();
  return { zugriffe: await daten.zugriffeVon(db, id) };
}

/** Heimatverein und volljährige Person beenden jeden Zugriff, Eltern die Zugriffe Dritter, jeder seinen eigenen. */
export const zugriffEntziehen = (ctx, db, { id, zugriff_id, grund = null }) => schreibe(db, async (c) => {
  const person = await daten.personSperren(c, id);
  if (!person || ctx.rechte.geraet || ctx.rechte.unbestaetigt || !appSchreibt(ctx)) throw nichtGefundenFehler();
  const z = await zieleFuer(ctx, c, person);
  const alt = await daten.zugriffSperren(c, { id: zugriff_id, personId: id });
  if (!alt) throw nichtGefundenFehler();
  if (alt.benutzer_id !== ctx.benutzer.id) {
    const als = verwaltetAls(ctx, person, z);
    if (!als || (als === 'eltern' && alt.art !== 'bevollmaechtigt')) throw nichtGefundenFehler();
  }
  await meldeZugriff(ctx, c, person, 'zugriff_entzogen', [ctx.benutzer.id, alt.benutzer_id]);
  const ende = await daten.zugriffBeenden(c, { id: zugriff_id, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  await audit.schreiben(ctx, c, { aktion: 'recht_entzogen', objekt_art: 'personen_zugriff', objekt_id: zugriff_id, alt: ende, grund });
  return ende;
});

// ---- Dokumente der Person (FR-75) ----
/** Erkennt den Inhalt, nicht den angegebenen Typ. */
function dateityp(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', endung: 'jpg' };
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', endung: 'png' };
  if (b.length > 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', endung: 'webp' };
  if (b.length > 5 && b.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', endung: 'pdf' };
  return null;
}

/**
 * Positivliste: Heimatverein (im eigenen Kontext, mit vollem Änderungsrecht), Person, Benutzer mit Zugriff; alle anderen 404, auch
 * der Super-Admin ohne Rolle dort. Das Passfoto sieht im Heimatverein jeder mit Leserecht. Der LV bei Judopass-Anträgen kommt mit diesen.
 */
async function dokumentRechte(ctx, db, person) {
  if (!person) throw nichtGefundenFehler();
  const z = await zieleFuer(ctx, db, person);
  const eigenLesen = z.lesen.eigen && darf(ctx, 'mitglieder:LESEN', z.lesen);
  const eigen = eigenLesen && !unbestaetigt(ctx, person) && (!z.zugriff || !ctx.rechte.unbestaetigt);
  const c = { ...ctx, rechte: { ...ctx.rechte, super_admin: false } };
  const imHeimatverein = ctx.kontext?.art === 'verein' && ctx.kontext.id === person.heimatverein_id;
  const ziel = { ...z.aendern, eigen_kontakt: false };
  const verwalten = imHeimatverein && darfFelder(c, 'mitglieder:AENDERN', 'person', ['vorname', 'email'], ziel);
  const r = {
    // Nachweise und Scans enthalten Kontaktdaten: nur für Apps, die sie sehen dürfen
    alle: (eigen || verwalten) && ctx.rechte.app_scopes.includes('mitglieder:kontakt'),
    passfoto: eigenLesen || verwalten || (imHeimatverein && darf(c, 'mitglieder:LESEN', { ...ziel, eigen: false })),
    schreiben: appSchreibt(ctx) && (verwalten || (z.selbst && eigen && mindestens(person, 14, heute(ctx)))),
  };
  if (!r.passfoto) throw nichtGefundenFehler();
  return r;
}
const sichtbar = (r, d) => r.alle || (r.passfoto && d.art === 'passfoto');

export async function dokumenteLesen(ctx, db, { id }) {
  const r = await dokumentRechte(ctx, db, await daten.personLesen(db, id));
  return { dokumente: (await daten.dokumenteVon(db, id)).filter((d) => sichtbar(r, d)) };
}

export async function dokumentLesen(ctx, db, { id, dokument_id }) {
  const r = await dokumentRechte(ctx, db, await daten.personLesen(db, id));
  const d = await daten.dokumentInhalt(db, { id: dokument_id, personId: id });
  if (!d || !sichtbar(r, d)) throw nichtGefundenFehler();
  return { datei: { mime: d.mime_typ, name: d.dateiname, inhalt: d.inhalt } };
}

export const dokumentAblegen = (ctx, db, { id, art, inhalt }) => inTransaktion(db, async (c) => {
  const person = await daten.personSperren(c, id); // hält parallele Passfotos derselben Person auseinander
  const r = await dokumentRechte(ctx, c, person);
  if (!r.schreiben) throw nichtGefundenFehler();
  if (!Buffer.isBuffer(inhalt) || !inhalt.length) throw ungueltigFehler('Datei als Body senden', 'datei_fehlt');
  const typ = dateityp(inhalt);
  if (!typ || (art === 'passfoto' && typ.endung === 'pdf')) throw ungueltigFehler('Nur JPEG, PNG, WebP oder PDF (Passfoto: nur Bild)', 'dateityp_ungueltig');
  const d = { personId: id, vereinId: person.heimatverein_id, art, name: `${art}.${typ.endung}`, mime: typ.mime, inhalt, von: ctx.benutzer.id };
  return (art === 'passfoto' && await daten.passfotoErsetzen(c, d)) || daten.dokumentAnlegen(c, d);
});

/** FR-76: der Heimatverein bestätigt den Nachweis der Vormundschaft. */
export const nachweisBestaetigen = (ctx, db, { id, dokument_id }) => inTransaktion(db, async (c) => {
  const person = await daten.personSperren(c, id);
  const z = await mitZielen(ctx, c, person);
  if (verwaltetAls(ctx, person, z) !== 'heimat' || !appSchreibt(ctx)) throw nichtGefundenFehler();
  const d = await daten.nachweisBestaetigen(c, { id: dokument_id, personId: id, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  if (!d) throw nichtGefundenFehler();
  return d;
});

// ---- Eigenes Konto, Volljährigkeit (FR-19, NFR-4) ----
/** Eltern oder Heimatverein legen ab 14 ein Konto an. Das Startpasswort kennt der Anlegende: Personenrechte erst nach Bestätigung. */
export const kontoAnlegen = (ctx, db, { id, benutzername, konten }) => inTransaktion(db, async (c) => {
  const person = await daten.personSperren(c, id);
  const z = await mitZielen(ctx, c, person);
  const als = verwaltetAls(ctx, person, z);
  if ((als !== 'heimat' && als !== 'eltern') || !appSchreibt(ctx)) throw nichtGefundenFehler();
  if (!mindestens(person, 14, heute(ctx))) throw fehler(422, 'Ein eigenes Konto gibt es ab 14 Jahren', 'zu_jung');
  if (person.benutzer_id) throw konfliktFehler('Diese Person hat schon ein Konto', 'konto_vorhanden');
  const heimat = z.ms.find((m) => m.verein_id === person.heimatverein_id);
  if (!heimat || heimat.status === 'ausgetreten') throw konfliktFehler('Die Person ist nicht mehr Mitglied des Heimatvereins', 'nicht_mitglied');
  return konten.anlegen(ctx, c, { benutzername, vorname: person.vorname, nachname: person.nachname, verein_id: person.heimatverein_id, mitglied_id: heimat.id });
});

/**
 * Schickt dem unbestätigten Konto den Link. Reihenfolge: eigene, vorher bestätigte Adresse; Adresse der Person, wenn sie weder ein
 * Vergebender noch ein von ihm Berechtigter gesetzt hat; bei Minderjährigen die übrigen Erziehungsberechtigten. Die Adresse wird nicht verraten.
 */
export async function bestaetigungAnfordern(ctx, db, { konten }) {
  if (ctx.rechte.geraet) throw nichtGefundenFehler();
  const benutzer_id = ctx.benutzer.id;
  const { an, token } = await inTransaktion(db, async (c) => {
    const person = await daten.personZuKonto(c, benutzer_id);
    const tag = heute(ctx);
    const eltern = person?.geburtsdatum && !mindestens(person, 18, tag) ? (await daten.zugriffeVon(c, person.id)).filter((x) => x.art === 'erziehungsberechtigt') : [];
    const a = await konten.adresse(ctx, c, { benutzer_id });
    const offen = person?.konto_unbestaetigt_seit ? { id: person.id, seit: person.konto_unbestaetigt_seit } : null;
    if (!a && !offen) throw konfliktFehler('Das Konto ist schon bestätigt', 'schon_bestaetigt');
    // Ein Zweitkonto, das ein Vergebender berechtigt hat, ist keine unabhängige Adresse
    const durch = [...(a?.fremd_durch ?? []), ...(offen ? person.konto_vergeben_durch : [])];
    const befangen = new Set([...durch, ...(person ? await daten.zugriffeErteiltDurch(c, { personId: person.id, durch }) : [])]);
    const eigene = a?.eigene ?? (person?.email && durch.length && !befangen.has(person.email_gesetzt_von) ? person.email : null);
    const ziel = eigene ? [eigene] : await konten.adressen(ctx, c, { benutzer_ids: eltern.map((x) => x.benutzer_id).filter((x) => !befangen.has(x)) });
    if (!ziel.length) throw konfliktFehler('Keine Adresse für die Bestätigung hinterlegt', 'adresse_fehlt');
    return { an: ziel, token: await konten.linkAnlegen(ctx, c, { benutzer_id, person: offen, adresse: eigene, ueber_eltern: !eigene }) };
  });
  for (const x of an) await konten.senden(x, token);
  return { ok: true };
}

/** Job: ab 18 ruhen alle Zugriffe ohne gültige Freischaltung, außer Vormund. darf() rechnet ohnehin tagesgenau; hier für /v1 und Audit. */
export const volljaehrigkeitPruefen = (ctx, db) => inTransaktion(db, async (c) => {
  const tag = heute(ctx);
  let ruhend = 0;
  for (const z of await daten.ruhensKandidaten(c, tag)) {
    if (zugriffWirkt(z, z, tag)) continue;
    const neu = await daten.zugriffRuht(c, { id: z.id, jetzt: ctx.jetzt });
    await audit.schreiben(ctx, c, { aktion: 'recht_entzogen', objekt_art: 'personen_zugriff', objekt_id: z.id, alt: neu, grund: 'Zugriff ruht ab 18' });
    ruhend++;
  }
  return { ruhend };
});

async function abfrageStand(ctx, c, person, konten) {
  const z = await mitZielen(ctx, c, person);
  if (verwaltetAls(ctx, person, z) !== 'person') throw nichtGefundenFehler();
  const zugriffe = (await daten.zugriffeVon(c, person.id)).filter((x) => x.art !== 'vormund');
  const zuletzt = person.zugriffe_abgefragt_am;
  // Nutzerentscheid 2026-11-26: Haben Eltern das Konto bestätigt, nur ein Hinweis, das Passwort selbst zu ändern
  const passwort_aendern = await konten.elternPasswort(ctx, c, { benutzer_id: ctx.benutzer.id });
  return { faellig: zugriffe.length > 0 && (!zuletzt || plusJahre(zuletzt, 1) <= heute(ctx)), zugriffe, passwort_aendern };
}

/** Jahresfrage der volljährigen Person; die Oberfläche fragt nach der Anmeldung. */
export const abfrageLesen = (ctx, db, { id, konten }) => inTransaktion(db, async (c) => abfrageStand(ctx, c, await daten.personLesen(c, id), konten));

export const abfrageBeantworten = (ctx, db, { id, entscheidungen, konten }) => inTransaktion(db, async (c) => {
  const person = await daten.personSperren(c, id);
  const { zugriffe } = await abfrageStand(ctx, c, person, konten);
  if (!appSchreibt(ctx)) throw nichtGefundenFehler();
  const wahl = new Map(entscheidungen.map((e) => [e.zugriff_id, e.behalten]));
  if (wahl.size !== entscheidungen.length || wahl.size !== zugriffe.length || !zugriffe.every((z) => wahl.has(z.id))) throw fehler(422, 'Bitte über jeden Zugriff genau einmal entscheiden', 'entscheidung_fehlt');
  for (const z of zugriffe) {
    const behalten = wahl.get(z.id);
    const neu = behalten ? await daten.zugriffFreischalten(c, { id: z.id, bis: plusJahre(heute(ctx), 1) })
      : await daten.zugriffBeenden(c, { id: z.id, von: ctx.benutzer.id, jetzt: ctx.jetzt });
    await audit.schreiben(ctx, c, { aktion: behalten ? 'recht_vergeben' : 'recht_entzogen', objekt_art: 'personen_zugriff', objekt_id: z.id, [behalten ? 'neu' : 'alt']: neu, grund: 'Jahresfrage' });
  }
  await daten.abfrageMerken(c, { id, tag: heute(ctx) });
  return { zugriffe: await daten.zugriffeVon(c, id) };
});

// ---- Mitgliedschaftsantrag (FR-7, E70, E100) ----
const FEHLVERSUCHE_VEREIN = 20; const FEHLVERSUCHE_BENUTZER = 5; // je 24 Stunden; der Benutzerwert hält Einzelne davon ab, den Verein zu sperren
const abgelehnt = () => fehler(422, 'Der Antrag kann nicht angenommen werden', 'antrag_abgelehnt');
const nurOffen = { ein_offener_mitgliedschaftsantrag: [409, 'Es gibt schon einen offenen Antrag', 'antrag_offen'] };
Object.assign(VERSTOSS, nurOffen);

/** Ordnet über Pass-Nr., Nachname und Geburtsdatum zu. Ein Fehlversuch wird in eigener Transaktion gezählt, auch wenn der Antrag scheitert. */
async function personZuPass(ctx, db, { verein_id, judopass_nr, nachname, geburtsdatum }) {
  const id = await inTransaktion(db, async (c) => {
    await daten.fehlversucheSperren(c, verein_id, ctx.benutzer.id);
    const seit = new Date(ctx.jetzt.getTime() - 86_400_000);
    const n = await daten.fehlversuche(c, { vereinId: verein_id, benutzerId: ctx.benutzer.id, seit });
    if (n.verein >= FEHLVERSUCHE_VEREIN || n.benutzer >= FEHLVERSUCHE_BENUTZER) throw zuVieleFehler('Zu viele fehlgeschlagene Anträge – bitte später erneut');
    const treffer = await daten.personZuPass(c, { nummer: judopass_nr, nachname, geburtsdatum });
    if (!treffer) await daten.fehlversuchMerken(c, { vereinId: verein_id, benutzerId: ctx.benutzer.id, jetzt: ctx.jetzt });
    return treffer;
  });
  if (!id) throw abgelehnt();
  return id;
}

async function antragsVerein(ctx, c, id) {
  const verein = await vereinFuer(ctx, c, { id });
  if (!verein) throw nichtGefundenFehler();
  if (verein.aufgeloest_am) throw konfliktFehler('Der Verein ist aufgelöst', 'verein_aufgeloest');
  return verein;
}

/** Ausgetretene dürfen neu beantragen (der Verein reaktiviert dann auf Wunsch), bestehende Mitglieder nicht. */
async function pruefeNichtMitglied(c, personId, vereinId) {
  const m = await daten.mitgliedschaftIn(c, { personId, vereinId });
  if (m && !m.geloescht_am && m.status !== 'ausgetreten') throw konfliktFehler('Die Mitgliedschaft besteht schon', 'mitgliedschaft_vorhanden');
}

const eigenSicht = ({ id, verein_id, vorname, nachname, geburtsdatum, status, grund, erstellt_am, entschieden_am, aenderungs_nr }) => ({ id, verein_id, vorname, nachname, geburtsdatum, status, grund, erstellt_am, entschieden_am, aenderungs_nr });
/** Ohne aktuellen Bezug zur Person: nur Stand des Antrags, kein Name, kein Grund. */
const standSicht = ({ id, verein_id, status, erstellt_am, entschieden_am, aenderungs_nr }) => ({ id, verein_id, status, erstellt_am, entschieden_am, aenderungs_nr });
/** Vor der Annahme nur die Antragsdaten; die Person erst danach. Nach Ablehnung, Rückzug oder Verfall kein Geburtsdatum mehr; die Pass-Nr. nie. */
const vereinsSicht = (a) => {
  const { geburtsdatum, ...sicht } = eigenSicht(a);
  return { ...sicht, ...(['offen', 'angenommen'].includes(a.status) ? { geburtsdatum } : {}), art: a.erfasst_von ? 'schriftlich' : 'online', ...(a.status === 'angenommen' ? { person_id: a.person_id } : {}) };
};

/** Wer für die Person Anträge stellt und zurückzieht: sie selbst ab 14, Eltern und Vormund mit Änderungszugriff. */
const VERTRETER = ['erziehungsberechtigt', 'vormund'];
const vertritt = (ctx, person, z) => (z.selbst && !unbestaetigt(ctx, person) && mindestens(person, 14, heute(ctx))) || (z.zugriff?.umfang === 'aendern' && VERTRETER.includes(z.zugriff.art));

/** Person und Erziehungsberechtigte bzw. Vormund. */
const betroffene = async (ctx, c, person) => [person.benutzer_id, ...(await daten.zugriffeVon(c, person.id))
  .filter((z) => z.art !== 'bevollmaechtigt' && zugriffWirkt(person, z, heute(ctx))).map((z) => z.benutzer_id)].filter(Boolean);
const empfaengerListe = (ids) => [...new Set(ids)].map((benutzer_id) => ({ benutzer_id }));

async function antragEinfuegen(ctx, c, a, { konten, verein }) {
  const neu = await daten.antragAnlegen(c, { ...a, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  await benachrichtigung.senden(ctx, c, { empfaenger: (await konten.adminsVon(c, verein.id)).filter((x) => x.benutzer_id !== ctx.benutzer.id), art: 'antrag_eingegangen', daten: {} });
  if (a.person) {
    // Person und Erziehungsberechtigte erfahren von Anträgen, die jemand anderes für sie stellt
    const kreis = (await betroffene(ctx, c, a.person)).filter((x) => x !== ctx.benutzer.id);
    await benachrichtigung.senden(ctx, c, { empfaenger: empfaengerListe(kreis), art: 'antrag_gestellt', daten: { vorname: a.person.vorname, verein: verein.name } });
  }
  return neu;
}

/** Online: die eigene Person ab 14 oder ein Kind aus dem Konto; mit Pass-Nr. die zugeordnete Person. */
export async function antragStellen(ctx, db, { verein_id, person_id = null, judopass_nr = null, vorname = null, nachname = null, geburtsdatum = null, konten }) {
  if (ctx.rechte.geraet || ctx.rechte.unbestaetigt || !appSchreibt(ctx) || !darf(ctx, 'mitgliedschaftsantrag:ANLEGEN')) throw nichtGefundenFehler();
  const mitPass = !!judopass_nr;
  if (mitPass ? (person_id || !vorname || !nachname || !geburtsdatum) : (!person_id || vorname || nachname || geburtsdatum)) {
    throw ungueltigFehler('Entweder person_id oder judopass_nr mit Vorname, Nachname und Geburtsdatum angeben');
  }
  if (mitPass) {
    await antragsVerein(ctx, db, verein_id);
    const selbst = await daten.personZuKonto(db, ctx.benutzer.id);
    if (selbst && !mindestens(selbst, 14, heute(ctx))) throw nichtGefundenFehler();
  }
  const id = mitPass ? await personZuPass(ctx, db, { verein_id, judopass_nr, nachname, geburtsdatum }) : person_id;
  let fremd = false;
  return schreibe(db, async (c) => {
    const person = await daten.personSperren(c, id);
    if (!person) throw nichtGefundenFehler();
    const z = await zieleFuer(ctx, c, person);
    fremd = !z.selbst && !z.zugriff;
    if (!mitPass) {
      if (!vertritt(ctx, person, z)) throw nichtGefundenFehler();
      if (!person.geburtsdatum) throw fehler(422, 'Das Geburtsdatum der Person fehlt', 'geburtsdatum_fehlt');
    }
    const verein = await antragsVerein(ctx, c, verein_id);
    await pruefeNichtMitglied(c, id, verein_id);
    const angabe = mitPass ? { vorname, nachname, geburtsdatum } : person;
    return eigenSicht(await antragEinfuegen(ctx, c, {
      vereinId: verein_id, personId: id, vorname: angabe.vorname, nachname: angabe.nachname, geburtsdatum: angabe.geburtsdatum, judopassNr: judopass_nr, gestelltVon: ctx.benutzer.id, person,
    }, { konten, verein }));
  }).catch(async (e) => {
    // Fremde erfahren nicht, ob die Person dort Mitglied ist oder einen Antrag offen hat; der Versuch zählt wie ein Fehlversuch
    if (!fremd || !['mitgliedschaft_vorhanden', 'antrag_offen'].includes(e.code)) throw e;
    await inTransaktion(db, async (c) => {
      await daten.fehlversucheSperren(c, verein_id, ctx.benutzer.id);
      await daten.fehlversuchMerken(c, { vereinId: verein_id, benutzerId: ctx.benutzer.id, jetzt: ctx.jetzt });
    });
    throw abgelehnt();
  });
}

/** Der Verein erfasst einen schriftlichen Antrag; ohne Pass-Nr. entsteht bei der Annahme eine neue Person. */
export async function antragErfassen(ctx, db, { verein_id, person, judopass_nr = null, konten }) {
  await verlangeAuf(ctx, db, 'mitgliedschaftsantrag:AENDERN', { vereine: [verein_id] });
  if (person.geburtsdatum > heute(ctx)) throw fehler(422, 'Das Geburtsdatum liegt in der Zukunft', 'geburtsdatum_ungueltig');
  const kontakt = ['strasse', 'plz', 'ort', 'land', 'email', 'telefon'].some((f) => f in person);
  if (kontakt && !ctx.rechte.app_scopes.includes('mitglieder:kontakt')) throw fehler(422, 'Kontaktdaten sind über diese App nicht erlaubt', 'feld_nicht_erlaubt');
  await antragsVerein(ctx, db, verein_id);
  const id = judopass_nr ? await personZuPass(ctx, db, { verein_id, judopass_nr, nachname: person.nachname, geburtsdatum: person.geburtsdatum }) : null;
  return schreibe(db, async (c) => {
    const verein = await antragsVerein(ctx, c, verein_id);
    const gefunden = id && await daten.personSperren(c, id);
    if (id) await pruefeNichtMitglied(c, id, verein_id);
    return vereinsSicht(await antragEinfuegen(ctx, c, {
      vereinId: verein_id, personId: id, vorname: person.vorname, nachname: person.nachname, geburtsdatum: person.geburtsdatum, judopassNr: judopass_nr,
      angaben: id ? null : person, erfasstVon: ctx.benutzer.id, person: gefunden,
    }, { konten, verein }));
  });
}

export async function antraegeLesen(ctx, db, { verein_id, status = null }) {
  await verlangeAuf(ctx, db, 'mitgliedschaftsantrag:LESEN', { vereine: [verein_id] });
  return { antraege: (await daten.antraegeVon(db, { vereinId: verein_id, status })).map(vereinsSicht) };
}
export async function antragLesen(ctx, db, { verein_id, id }) {
  await verlangeAuf(ctx, db, 'mitgliedschaftsantrag:LESEN', { vereine: [verein_id] });
  const a = await daten.antragLesen(db, { id, vereinId: verein_id });
  if (!a) throw nichtGefundenFehler();
  return vereinsSicht(a);
}
export async function meineAntraege(ctx, db) {
  // Am Gerät gibt es keine Personenrechte; die App braucht den Lese-Scope wie bei /ich/personen
  if (ctx.rechte.geraet || !ctx.rechte.app_scopes.includes('mitglieder:lesen')) throw nichtGefundenFehler();
  const bezug = [];
  for (const p of await daten.personenFuerBenutzer(db, ctx.benutzer.id)) {
    const z = await zieleFuer(ctx, db, p);
    if (z.selbst || (z.zugriff && VERTRETER.includes(z.zugriff.art))) bezug.push(p.id);
  }
  const antraege = await daten.antraegeFuer(db, { benutzerId: ctx.benutzer.id, personIds: bezug });
  return { antraege: antraege.map((a) => (bezug.includes(a.person_id) ? eigenSicht(a) : standSicht(a))) };
}

export const antragZurueckziehen = (ctx, db, { id }) => inTransaktion(db, async (c) => {
  const a = await daten.antragSperren(c, id);
  if (!a || ctx.rechte.geraet || ctx.rechte.unbestaetigt || !appSchreibt(ctx)) throw nichtGefundenFehler();
  const person = a.person_id && await daten.personLesen(c, a.person_id);
  const vertreter = !!person && vertritt(ctx, person, await zieleFuer(ctx, c, person));
  // Online gestellte Anträge ziehen auch die Person und ihre aktuellen Vertreter zurück; schriftliche liegen beim Verein
  if (!a.gestellt_von || (a.gestellt_von !== ctx.benutzer.id && !vertreter)) throw nichtGefundenFehler();
  if (a.status !== 'offen') throw konfliktFehler('Der Antrag ist schon entschieden', 'status_unzulaessig');
  return (vertreter ? eigenSicht : standSicht)(await daten.antragEntscheiden(c, { id, status: 'zurueckgezogen', personId: a.person_id, von: ctx.benutzer.id, jetzt: ctx.jetzt }));
});

/** Gilt der Wille noch? Der Antragsteller vertritt die Person weiterhin und sein Konto besteht. Mit Pass-Nr. stellt auch ein Fremder. */
async function antragGilt(ctx, c, a, konten) {
  if (!a.gestellt_von || a.judopass_nr) return true;
  if (!await konten.aktiv(c, a.gestellt_von)) return false;
  const person = await daten.personSperren(c, a.person_id);
  if (person.benutzer_id === a.gestellt_von) return mindestens(person, 14, heute(ctx));
  const z = await daten.zugriffFuer(c, { personId: person.id, benutzerId: a.gestellt_von });
  return zugriffWirkt(person, z, heute(ctx)) && z.umfang === 'aendern' && VERTRETER.includes(z.art);
}

/** Annahme: Mitgliedschaft mit nächster Nummer; Heimatverein und Pass bleiben unverändert. */
export async function antragEntscheiden(ctx, db, { verein_id, id, version, entscheidung, reaktivieren = false, eintritt = null, grund = null, konten }) {
  await verlangeAuf(ctx, db, 'mitgliedschaftsantrag:AENDERN', { vereine: [verein_id] });
  return schreibe(db, async (c) => {
    const a = await daten.antragSperren(c, id);
    if (!a || a.verein_id !== verein_id) throw nichtGefundenFehler();
    if (a.aenderungs_nr !== version) throw fehler(412, 'Der Datensatz wurde inzwischen geändert', 'version_veraltet');
    if (a.status !== 'offen') throw konfliktFehler('Der Antrag ist schon entschieden', 'status_unzulaessig');
    const verein = await vereinFuer(ctx, c, { id: verein_id });
    const von = ctx.benutzer.id;
    let personId = a.person_id; let mitgliedschaft = null;
    if (entscheidung === 'annehmen') {
      await antragsVerein(ctx, c, verein_id);
      if (!await antragGilt(ctx, c, a, konten)) throw konfliktFehler('Der Antragsteller vertritt die Person nicht mehr; der Antrag ist neu zu stellen', 'antrag_hinfaellig');
      let neuePerson = false;
      if (!personId) { personId = (await daten.personAnlegen(c, { ...a.angaben, vereinId: verein_id, von })).id; neuePerson = true; }
      else await daten.personSperren(c, personId);
      const alt = await daten.mitgliedschaftIn(c, { personId, vereinId: verein_id });
      if (alt) {
        await pruefeNichtMitglied(c, personId, verein_id);
        if (!reaktivieren) throw konfliktFehler('Die Person war schon Mitglied; zum Reaktivieren bestätigen', 'mitglied_ausgetreten');
        mitgliedschaft = await daten.mitgliedschaftReaktivieren(c, { id: alt.id, eintritt, von });
      } else mitgliedschaft = await daten.mitgliedschaftAnlegen(c, { personId, vereinId: verein_id, vorname: a.vorname, nachname: a.nachname, eintritt, von });
      if (neuePerson) await graduierung.neunterKyu(ctx, c, { person_id: personId, mitglied_id: mitgliedschaft.id, verein_id, datum: eintritt ?? heute(ctx) });
    }
    const status = entscheidung === 'annehmen' ? 'angenommen' : 'abgelehnt';
    const neu = await daten.antragEntscheiden(c, { id, status, personId, grund, von, jetzt: ctx.jetzt });
    const person = a.person_id && await daten.personLesen(c, a.person_id);
    const kreis = [a.gestellt_von, ...(person ? await betroffene(ctx, c, person) : [])].filter(Boolean);
    await benachrichtigung.senden(ctx, c, { empfaenger: empfaengerListe(kreis), art: 'antrag_entschieden', daten: { verein: verein?.name ?? '', ergebnis: status } });
    return { ...vereinsSicht(neu), ...(mitgliedschaft ? { mitgliedschaft } : {}) };
  });
}

/** Zeitpunkt, an dem eine Frist nach `ab` abläuft; Monate kalendarisch. */
function ablauf(ab, { wert, einheit }) {
  if (einheit === 'tage') return new Date(ab.getTime() + wert * 86_400_000);
  const d = new Date(ab); d.setUTCMonth(d.getUTCMonth() + wert);
  return d;
}

/** Job: erinnert die Vereins-Admins einmal und lässt Anträge verfallen (fristFuer je Verein). */
export async function antragsfristen(ctx, db, { adminsVon }) {
  const fristen = new Map(); let erinnert = 0; let verfallen = 0;
  for (const { id, verein_id } of await daten.offeneAntraege(db)) {
    if (!fristen.has(verein_id)) {
      fristen.set(verein_id, {
        erinnerung: await fristFuer(ctx, db, { art: 'mitgliedschaftsantrag_erinnerung', verband_id: verein_id }),
        verfall: await fristFuer(ctx, db, { art: 'mitgliedschaftsantrag_verfall', verband_id: verein_id }),
      });
    }
    const f = fristen.get(verein_id);
    await inTransaktion(db, async (c) => {
      const a = await daten.antragSperren(c, id);
      if (a?.status !== 'offen') return;
      if (ablauf(a.erstellt_am, f.verfall) <= ctx.jetzt) {
        await daten.antragEntscheiden(c, { id, status: 'verfallen', personId: a.person_id, von: null, jetzt: ctx.jetzt });
        const verein = await vereinFuer(ctx, c, { id: verein_id });
        const person = a.person_id && await daten.personLesen(c, a.person_id);
        const ids = a.gestellt_von ? [a.gestellt_von] : (await adminsVon(c, verein_id)).map((x) => x.benutzer_id);
        const empfaenger = empfaengerListe([...ids, ...(person ? await betroffene(ctx, c, person) : [])]);
        await benachrichtigung.senden(ctx, c, { empfaenger, art: 'antrag_verfallen', daten: { verein: verein?.name ?? '' } });
        verfallen++;
      } else if (!a.erinnert_am && ablauf(a.erstellt_am, f.erinnerung) <= ctx.jetzt) {
        await daten.antragErinnert(c, { id, jetzt: ctx.jetzt });
        await benachrichtigung.senden(ctx, c, { empfaenger: await adminsVon(c, verein_id), art: 'antrag_erinnerung', daten: {} });
        erinnert++;
      }
    });
  }
  return { erinnert, verfallen };
}

// ---- Austritt (FR-8, E81, E99) ----
/** Verwaltet der Verein im eigenen Kontext seine Mitgliedschaften? Verbandsrollen und Feldfilter reichen nicht. */
async function verlangeVerein(ctx, db, verein_id, recht) {
  const ziel = await ladeZiel(ctx, db, { vereine: [verein_id] });
  const ohneFeldfilter = { ...ctx, rechte: { ...ctx.rechte, quellen: ctx.rechte.quellen.filter((q) => !q.filter?.[recht]?.felder) } };
  if (ctx.kontext?.art !== 'verein' || ctx.kontext.id !== verein_id || !darf(ohneFeldfilter, recht, ziel)) throw nichtGefundenFehler();
}

/** Der Austritt wirkt ab dem Austrittstag: Vereinsrollen und Direktrechte des verknüpften Benutzers enden, die Zugehörigkeit als Mitglied bleibt. */
async function vollzieheAustritt(ctx, c, m, konten) {
  const neu = await daten.austrittVollziehen(c, { id: m.id, von: ctx.benutzer?.id ?? null });
  await lizenzen.taetigkeitBeendet(ctx, c, { verein_id: m.verein_id, person_id: m.person_id });
  await daten.gruppenAustragen(c, { mitgliedId: m.id, jetzt: ctx.jetzt, von: ctx.benutzer?.id ?? null });
  const person = await daten.personLesen(c, m.person_id);
  const z = await konten.zuMitglied(c, { verein_id: m.verein_id, mitglied_id: m.id, benutzer_id: person.benutzer_id });
  // Eine offene Einladung darf die beendeten Rechte nicht wieder geben
  await konten.verbraucheEinladungen(c, { verein_id: m.verein_id, mitglied_id: m.id, benutzer_id: z?.benutzer_id, jetzt: ctx.jetzt });
  if (z) {
    await beendeDirektrechte(ctx, c, { benutzer_id: z.benutzer_id, verein_id: m.verein_id });
    if (z.rolle !== 'mitglied') await konten.aufMitgliedsrolle(c, z.id, ctx.benutzer?.id ?? null);
    await audit.schreiben(ctx, c, { aktion: 'recht_entzogen', objekt_art: 'vereinszugehoerigkeit', objekt_id: z.id, alt: { benutzer_id: z.benutzer_id, verein_id: m.verein_id, rolle: z.rolle }, neu: { rolle: 'mitglied' }, grund: 'Austritt' });
  }
  return neu;
}

const pruefeVersion = (m, version) => { if (m.aenderungs_nr !== version) throw fehler(412, 'Der Datensatz wurde inzwischen geändert', 'version_veraltet'); };

/** Heimatverein, Person und Historie bleiben. `austritt` null nimmt einen noch nicht wirksamen Austritt zurück. */
export const austrittSetzen = (ctx, db, { verein_id, mitglied_id, version, austritt, kuendigung_am, konten }) => inTransaktion(db, async (c) => {
  await verlangeVerein(ctx, c, verein_id, 'mitglieder:AENDERN');
  const m = await daten.mitgliedSperren(c, { id: mitglied_id, vereinId: verein_id });
  if (!m) throw nichtGefundenFehler();
  pruefeVersion(m, version);
  if (m.status === 'ausgetreten') throw konfliktFehler('Die Mitgliedschaft ist schon beendet', 'status_unzulaessig');
  if (austritt && m.eintritt && austritt < m.eintritt) throw fehler(422, 'Der Austritt liegt vor dem Eintritt', 'austritt_ungueltig');
  if (austritt && kuendigung_am && kuendigung_am > austritt) throw fehler(422, 'Die Kündigung liegt nach dem Austritt', 'austritt_ungueltig');
  await daten.austrittImVereinSperren(c, verein_id);
  const z = await konten.zuMitglied(c, { verein_id, mitglied_id, benutzer_id: (await daten.personLesen(c, m.person_id)).benutzer_id });
  // Einem Admin nimmt der Austritt die Rolle: dafür reicht die Mitgliederverwaltung nicht
  if (z?.rolle === 'admin') await verlangeAuf(ctx, c, 'zugehoerigkeit:AENDERN', { vereine: [verein_id] });
  const neu = await daten.austrittSetzen(c, { id: m.id, austritt, kuendigung: austritt ? kuendigung_am ?? m.kuendigung_am : null, von: ctx.benutzer.id });
  if (!austritt || austritt > heute(ctx)) return neu;
  if (z?.rolle === 'admin' && z.status === 'freigegeben' && (await konten.adminsVon(c, verein_id)).length === 1) throw konfliktFehler('Der letzte Vereins-Admin kann nicht austreten; erst einen anderen einsetzen', 'letzter_admin');
  return vollzieheAustritt(ctx, c, m, konten);
});

/** Job: vollzieht Austritte, deren Tag erreicht ist, je Mitgliedschaft in eigener Transaktion. */
export async function austritteVollziehen(ctx, db, { konten }) {
  let vollzogen = 0;
  for (const { id, verein_id } of await daten.faelligeAustritte(db, heute(ctx))) {
    await inTransaktion(db, async (c) => {
      const m = await daten.mitgliedSperren(c, { id, vereinId: verein_id });
      if (!m || m.status === 'ausgetreten' || !m.austritt || m.austritt > heute(ctx)) return;
      await vollzieheAustritt(ctx, c, m, konten);
      vollzogen++;
    });
  }
  return { vollzogen };
}

// ---- Wettkämpfer für die Turniermeldung (Hajime-Pro) ----
/** Aktive Mitglieder des Vereins mit Judopass-Nr., Judopass-Lizenz, Wettkampflizenz/Startrechten und höchstem Grad – eine Abfrage statt
 *  je Person. Nur im Kontext des eigenen Vereins und mit mitglieder:LESEN (Trainer, Admin); Lizenzen nur mit Scope lizenzen:lesen bzw.
 *  lizenzen:judopass und in den Lizenzarten der App, der Grad nur mit graduierungen:lesen. */
/** Portal: Lizenzen aktiver Mitglieder, die bald ablaufen (Scope lizenzen:lesen, Recht mitglieder:LESEN im aktiven Verein). */
export async function ablaufendeLizenzenImVerein(ctx, db, { verein_id, tage = 90 }) {
  if (!ctx.rechte.app_scopes.includes('lizenzen:lesen')) throw nichtGefundenFehler();
  if (ctx.kontext?.art !== 'verein' || ctx.kontext.id !== verein_id) throw nichtGefundenFehler();
  await verlangeAuf(ctx, db, 'mitglieder:LESEN', mitgliedsZiel(verein_id, 'aktiv'));
  const ms = await daten.wettkaempferDesVereins(db, verein_id);
  const name = new Map(ms.map((m) => [m.person_id, `${m.vorname} ${m.nachname}`]));
  return (await lizenzen.ablaufendeVon(ctx, db, { person_ids: ms.map((m) => m.person_id), tage }))
    .map((l) => ({ person: name.get(l.person_id) ?? null, lizenz: l.art_name, gueltig_bis: l.gueltig_bis }));
}

export async function wettkaempferLesen(ctx, db, { verein_id }) {
  const s = ctx.rechte.app_scopes;
  if (!s.includes('mitglieder:lesen') || !s.includes('mitglieder:person')) throw nichtGefundenFehler();
  if (ctx.kontext?.art !== 'verein' || ctx.kontext.id !== verein_id) throw nichtGefundenFehler();
  await verlangeAuf(ctx, db, 'mitglieder:LESEN', mitgliedsZiel(verein_id, 'aktiv'));
  const ms = await daten.wettkaempferDesVereins(db, verein_id);
  const ids = ms.map((m) => m.person_id);
  const erlaubt = ctx.rechte.lizenz_arten ?? null;
  const arten = lizenzen.WETTKAMPF_ARTEN.filter((a) => (erlaubt ? erlaubt.includes(a) : true)
    && (a === 'judopass' ? s.includes('lizenzen:judopass') || s.includes('lizenzen:lesen') : s.includes('lizenzen:lesen')));
  const liz = arten.length ? await lizenzen.wettkampfLizenzen(ctx, db, { person_ids: ids, arten }) : new Map();
  const grade = s.includes('graduierungen:lesen') ? await graduierung.hoechsteGrade(ctx, db, { person_ids: ids }) : null;
  return {
    stand: ctx.jetzt.toISOString(),
    wettkaempfer: ms.map((m) => {
      const l = liz.get(m.person_id) ?? [];
      const pass = l.find((x) => x.schluessel === 'judopass') ?? null;
      return {
        ...m,
        judopass: pass ? { nummer: pass.nummer, gueltig_von: pass.gueltig_von, gueltig_bis: pass.gueltig_bis, aussetzungen: pass.aussetzungen, wirksam_heute: pass.wirksam_heute } : null,
        lizenzen: l.filter((x) => x.schluessel !== 'judopass').map(({ id, schluessel, gueltig_von, gueltig_bis, saison, fuer_verein_id, aussetzungen, wirksam_heute }) => ({ id, schluessel, gueltig_von, gueltig_bis, saison, fuer_verein_id, aussetzungen, wirksam_heute })),
        ...(grade ? { graduierung: grade.get(m.person_id) ?? null } : {}),
      };
    }),
  };
}

// ---- Gruppen (FR-77) ----
// Nur im Kontext des eigenen Vereins; Rechte wie die Mitglieder. Schreiben begrenzt nur der Gruppen-Scope der App, nicht mitglieder:schreiben
async function verlangeGruppen(ctx, db, verein_id, schreiben) {
  if (!ctx.rechte.app_scopes.includes(schreiben ? 'gruppen:schreiben' : 'gruppen:lesen')) throw nichtGefundenFehler();
  if (schreiben) return verlangeVerein({ ...ctx, rechte: { ...ctx.rechte, app_scopes: [...ctx.rechte.app_scopes, 'mitglieder:schreiben'] } }, db, verein_id, 'mitglieder:AENDERN');
  if (ctx.kontext?.art !== 'verein' || ctx.kontext.id !== verein_id) throw nichtGefundenFehler();
  return verlangeAuf(ctx, db, 'mitglieder:LESEN', mitgliedsZiel(verein_id, 'aktiv'));
}
/** Datenfilter (z. B. nur Aktive) gelten je Mitglied. */
const mitgliedsZiel = (verein_id, status) => ({ vereine: [verein_id], person: { aktiv: status === 'aktiv', rang: null, lizenzen: [] } });
Object.assign(VERSTOSS, { gruppen_name_uq: [409, 'Eine Gruppe mit diesem Namen gibt es schon', 'name_vergeben'] });

export async function gruppenLesen(ctx, db, { verein_id }) {
  await verlangeGruppen(ctx, db, verein_id, false);
  return { gruppen: await daten.gruppenVon(db, verein_id) };
}
export async function gruppenMitgliederLesen(ctx, db, { verein_id, id }) {
  await verlangeGruppen(ctx, db, verein_id, false);
  if (!await daten.gruppeLesen(db, { id, vereinId: verein_id })) throw nichtGefundenFehler();
  return { mitglieder: (await daten.gruppenMitglieder(db, { id, vereinId: verein_id })).filter((m) => darf(ctx, 'mitglieder:LESEN', mitgliedsZiel(verein_id, m.status))) };
}
export async function gruppeAnlegen(ctx, db, { verein_id, name, trainingszeiten = null, sortierung = 0 }) {
  await verlangeGruppen(ctx, db, verein_id, true);
  return schreibe(db, (c) => daten.gruppeAnlegen(c, { vereinId: verein_id, name: name.trim(), trainingszeiten, sortierung, von: ctx.benutzer.id }));
}
export async function gruppeAendern(ctx, db, { verein_id, id, version, aenderung }) {
  await verlangeGruppen(ctx, db, verein_id, true);
  return schreibe(db, async (c) => {
    const alt = await daten.gruppeSperren(c, { id, vereinId: verein_id });
    if (!alt) throw nichtGefundenFehler();
    pruefeVersion(alt, version);
    const neu = { ...alt, ...aenderung };
    return daten.gruppeAendern(c, { ...neu, name: neu.name.trim(), von: ctx.benutzer.id });
  });
}
/** Löschhinweis statt Löschen, damit Apps es im Abgleich erfahren; die Zuordnungen enden mit. */
export async function gruppeLoeschen(ctx, db, { verein_id, id, version }) {
  await verlangeGruppen(ctx, db, verein_id, true);
  return schreibe(db, async (c) => {
    const alt = await daten.gruppeSperren(c, { id, vereinId: verein_id });
    if (!alt) throw nichtGefundenFehler();
    pruefeVersion(alt, version);
    await daten.gruppeLeeren(c, { id, jetzt: ctx.jetzt, von: ctx.benutzer.id });
    await daten.gruppeLoeschen(c, { id, jetzt: ctx.jetzt, von: ctx.benutzer.id });
    return { id, geloescht: true };
  });
}
export async function mitgliedZuordnen(ctx, db, { verein_id, id, mitglied_id, zugeordnet }) {
  await verlangeGruppen(ctx, db, verein_id, true);
  return schreibe(db, async (c) => {
    // Reihenfolge Mitglied, Gruppe: Austritt und Löschen der Gruppe laufen nicht daneben vorbei
    const m = await daten.mitgliedSperren(c, { id: mitglied_id, vereinId: verein_id });
    if (!m || !await daten.gruppeSperren(c, { id, vereinId: verein_id })) throw nichtGefundenFehler();
    if (zugeordnet && m.status === 'ausgetreten') throw konfliktFehler('Ausgetretene Mitglieder gehören keiner Gruppe an', 'status_unzulaessig');
    if (zugeordnet) await daten.gruppeEintragen(c, { id, vereinId: verein_id, mitgliedId: mitglied_id, von: ctx.benutzer.id });
    else if (!await daten.gruppeAustragen(c, { id, mitgliedId: mitglied_id, jetzt: ctx.jetzt, von: ctx.benutzer.id })) throw nichtGefundenFehler();
    return { gruppe_id: id, mitglied_id, zugeordnet };
  });
}

// ---- Vereinswechsel (FR-9, FR-10, E27, E31, E73, E82) ----
Object.assign(VERSTOSS, { vereinswechsel_je_person_offen: [409, 'Für die Person gibt es schon einen offenen Vereinswechsel', 'vereinswechsel_offen'] });
const OFFEN = ['gesendet', 'angenommen'];

/** Der Absender sieht den ganzen Vorgang. */
const absenderSicht = ({ id, person_id, nach_verein_id, nach_mitgliedschaft, art, status, wirksam_ab, grund, gesendet_im_kontext, erstellt_am, entschieden_am, aenderungs_nr, vorname, nachname, geburtsdatum }) =>
  ({ id, person_id, nach_verein_id, nach_mitgliedschaft, art, status, wirksam_ab, grund, gesendet_im_kontext, erstellt_am, entschieden_am, aenderungs_nr, ...(vorname === undefined ? {} : { vorname, nachname, geburtsdatum }) });
/** Der aufnehmende Verein sieht nur Name, Geburtsdatum und aktuellen Grad (Grad folgt mit Epic 6), nicht den Absender; die Person erst nach dem Vollzug. */
const empfaengerSicht = (t) => ({
  id: t.id, nach_verein_id: t.nach_verein_id, status: t.status, wirksam_ab: t.wirksam_ab, grund: t.grund, erstellt_am: t.erstellt_am, entschieden_am: t.entschieden_am, aenderungs_nr: t.aenderungs_nr,
  ...(['gesendet', 'angenommen', 'vollzogen'].includes(t.status) ? { vorname: t.vorname, nachname: t.nachname, geburtsdatum: t.geburtsdatum, grad: null } : {}),
  ...(t.status === 'vollzogen' ? { person_id: t.person_id } : {}),
});

async function zielVerein(ctx, c, id) {
  const v = await vereinFuer(ctx, c, { id });
  if (!v || await vereinLandVon(ctx, c, { id }) !== 'DE') throw fehler(422, 'Der Zielverein ist unbekannt oder liegt nicht in Deutschland', 'zielverein_ungueltig');
  if (v.aufgeloest_am) throw konfliktFehler('Der Zielverein ist aufgelöst', 'verein_aufgeloest');
  return v;
}

/** Der Verein mit dem Pass (oder sein Landesverband) sendet die Person an einen Zielverein; ohne `art` schlägt der Server vor. */
export async function vereinswechselSenden(ctx, db, { verein_id, person_id, nach_verein_id, wirksam_ab, art = null, konten }) {
  if (ctx.rechte.geraet || ctx.rechte.unbestaetigt) throw nichtGefundenFehler();
  await verlangeAuf(ctx, db, 'vereinswechsel:ANLEGEN', { vereine: [verein_id] });
  return schreibe(db, async (c) => {
    const person = await daten.personSperren(c, person_id);
    // Nur der Verein, bei dem der Pass liegt; sonst weiß er nichts von der Person
    if (!person || person.heimatverein_id !== verein_id) throw nichtGefundenFehler();
    if (nach_verein_id === verein_id) throw fehler(422, 'Der Zielverein ist der abgebende Verein', 'zielverein_ungueltig');
    const nach = await zielVerein(ctx, c, nach_verein_id);
    const von = await daten.mitgliedschaftIn(c, { personId: person_id, vereinId: verein_id });
    const vorhanden = await daten.mitgliedschaftIn(c, { personId: person_id, vereinId: nach_verein_id });
    const inNach = vorhanden && !vorhanden.geloescht_am ? vorhanden : null;
    const gewaehlt = art ?? (inNach ? 'heimatwechsel' : 'vereinswechsel');
    if (gewaehlt === 'heimatwechsel' && !inNach) throw fehler(422, 'Ein Heimatwechsel setzt eine Mitgliedschaft im Zielverein voraus', 'art_unzulaessig');
    const t = await daten.vereinswechselAnlegen(c, {
      personId: person_id, vonVereinId: verein_id, vonMitgliedschaft: von.id, nachVereinId: nach_verein_id, nachMitgliedschaft: vorhanden?.id ?? null, art: gewaehlt,
      wirksamAb: wirksam_ab, von: ctx.benutzer.id, kontext: ctx.kontext?.art === 'verband' ? 'landesverband' : 'abgebender_verein', jetzt: ctx.jetzt,
    });
    await benachrichtigung.senden(ctx, c, { empfaenger: await konten.adminsVon(c, nach.id), art: 'vereinswechsel_eingegangen', daten: {} });
    return absenderSicht(t);
  });
}

/** Ausgehende: Absender oder Landesverband; eingehende: nur der aufnehmende Verein im eigenen Kontext. */
export async function vereinswechselLesen(ctx, db, { verein_id, richtung, status = null }) {
  if (richtung === 'eingehend') await verlangeVerein(ctx, db, verein_id, 'vereinswechsel:LESEN');
  else await verlangeAuf(ctx, db, 'vereinswechsel:LESEN', { vereine: [verein_id] });
  const zeilen = await daten.vereinswechselVon(db, { vereinId: verein_id, richtung, status });
  return { vereinswechsel: zeilen.map(richtung === 'eingehend' ? empfaengerSicht : absenderSicht) };
}

/**
 * Vollzug in einer Transaktion: prüft die Vorbedingungen erneut, wechselt Pass und Heimatverein, beendet beim Vereinswechsel die alte
 * Mitgliedschaft. Forderungen, Anmeldungen, Lizenzen und Graduierungen hängen an der Person und bleiben. Sonst Abbruch mit Grund.
 */
async function vereinswechselVollziehen(ctx, c, t, konten) {
  const von = ctx.benutzer?.id ?? null;
  const abbruch = (grund) => daten.vereinswechselEntscheiden(c, { id: t.id, status: 'abgebrochen', grund, von, jetzt: ctx.jetzt });
  const person = await daten.personSperren(c, t.person_id);
  if (!person) return abbruch('Die Person gibt es nicht mehr');
  if (person.heimatverein_id !== t.von_verein_id) return abbruch('Der Pass liegt nicht mehr beim abgebenden Verein');
  const nach = await vereinFuer(ctx, c, { id: t.nach_verein_id });
  if (!nach || nach.aufgeloest_am) return abbruch('Der aufnehmende Verein ist aufgelöst');
  const alt = await daten.mitgliedSperren(c, { id: t.von_mitgliedschaft, vereinId: t.von_verein_id });
  if (!alt) return abbruch('Die Mitgliedschaft im abgebenden Verein gibt es nicht mehr');
  const tag = heute(ctx);
  const vorhanden = await daten.mitgliedschaftIn(c, { personId: t.person_id, vereinId: t.nach_verein_id });
  if (!vorhanden) await daten.mitgliedschaftAnlegen(c, { personId: t.person_id, vereinId: t.nach_verein_id, vorname: person.vorname, nachname: person.nachname, eintritt: t.wirksam_ab, von });
  else if (vorhanden.geloescht_am || vorhanden.status === 'ausgetreten' || (vorhanden.status === 'ruhend' && t.reaktivieren)) {
    await daten.mitgliedschaftReaktivieren(c, { id: vorhanden.id, eintritt: null, von });
  }
  await daten.heimatSetzen(c, { personId: t.person_id, vereinId: t.nach_verein_id, von });
  await judopass.vereinswechselUebernehmen(ctx, c, { person_id: t.person_id, nach_verein_id: t.nach_verein_id });
  if (t.art === 'vereinswechsel') {
    await daten.austrittBeiVereinswechsel(c, { id: alt.id, tag: t.wirksam_ab < tag ? t.wirksam_ab : tag, von });
    if (alt.status !== 'ausgetreten') await vollzieheAustritt(ctx, c, alt, konten);
  }
  return daten.vereinswechselEntscheiden(c, { id: t.id, status: 'vollzogen', von, jetzt: ctx.jetzt });
}

/** Der aufnehmende Verein nimmt an (am Wirksamkeitstag oder sofort vollzogen) oder lehnt ab. */
export const vereinswechselEntscheiden = (ctx, db, { verein_id, id, version, entscheidung, reaktivieren = null, grund = null, konten }) => schreibe(db, async (c) => {
  await verlangeVerein(ctx, c, verein_id, 'vereinswechsel:AENDERN');
  const t = await daten.vereinswechselSperren(c, id);
  if (!t || t.nach_verein_id !== verein_id) throw nichtGefundenFehler();
  pruefeVersion(t, version);
  if (t.status !== 'gesendet') throw konfliktFehler('Der Vereinswechsel ist schon entschieden', 'status_unzulaessig');
  const von = ctx.benutzer.id;
  let neu;
  if (entscheidung === 'ablehnen') neu = await daten.vereinswechselEntscheiden(c, { id, status: 'abgelehnt', grund, von, jetzt: ctx.jetzt });
  else {
    await zielVerein(ctx, c, verein_id);
    neu = await daten.vereinswechselEntscheiden(c, { id, status: 'angenommen', reaktivieren, von, jetzt: ctx.jetzt });
    if (neu.wirksam_ab <= heute(ctx)) neu = await vereinswechselVollziehen(ctx, c, neu, konten);
  }
  await benachrichtigung.senden(ctx, c, { empfaenger: [{ benutzer_id: t.gesendet_von }], art: 'vereinswechsel_entschieden', daten: { ergebnis: neu.status } });
  return empfaengerSicht(await daten.vereinswechselMitPerson(c, id));
});

/** Bis zum Vollzug, auch nach der Annahme. */
export const vereinswechselZurueckziehen = (ctx, db, { verein_id, id }) => schreibe(db, async (c) => {
  await verlangeAuf(ctx, c, 'vereinswechsel:ANLEGEN', { vereine: [verein_id] });
  const t = await daten.vereinswechselSperren(c, id);
  if (!t || t.von_verein_id !== verein_id) throw nichtGefundenFehler();
  if (!OFFEN.includes(t.status)) throw konfliktFehler('Der Vereinswechsel ist schon abgeschlossen', 'status_unzulaessig');
  await daten.vereinswechselEntscheiden(c, { id, status: 'zurueckgezogen', von: ctx.benutzer.id, jetzt: ctx.jetzt });
  return absenderSicht(await daten.vereinswechselMitPerson(c, id));
});

/** Job: vollzieht angenommene Vereinswechsel, deren Wirksamkeitstag erreicht ist, je Vereinswechsel in eigener Transaktion. */
export async function faelligeVereinswechselVollziehen(ctx, db, { konten }) {
  let vollzogen = 0; let abgebrochen = 0;
  for (const { id } of await daten.faelligeVereinswechsel(db, heute(ctx))) {
    await inTransaktion(db, async (c) => {
      const t = await daten.vereinswechselSperren(c, id);
      if (t?.status !== 'angenommen' || t.wirksam_ab > heute(ctx)) return;
      if ((await vereinswechselVollziehen(ctx, c, t, konten)).status === 'vollzogen') vollzogen++; else abgebrochen++;
    });
  }
  return { vollzogen, abgebrochen };
}

// ---- Personensuche des Landesverbands und Aufgabenliste (FR-6, E70) ----
const SUCHE_MAX = 50;
/** Nur im Verbandskontext, nur wer `recht` dort hat; sonst 404. Liefert den Verband des Kontexts. */
function verlangeVerband(ctx, recht) {
  const b = listenbereich(ctx, recht);
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet || !(b.alle || b.verbaende.includes(ctx.kontext.id))) throw nichtGefundenFehler();
  return ctx.kontext.id;
}

/**
 * Personen im Gebiet des Landesverbands, ohne Kontaktdaten, höchstens 50. Die Judopass-ID findet auch Personen außerhalb des Gebiets.
 * Es gibt nie eine Suche ohne Suchwert. Jede Suche wird protokolliert (Kriterien, nicht Werte).
 */
export async function personenSuchen(ctx, db, { nachname = null, vorname = null, geburtsdatum = null, judopass_id = null, verein_id = null, status = null, zeitraum_von = null, zeitraum_bis = null }) {
  const verband_id = verlangeVerband(ctx, 'personen:SUCHEN');
  const kriterien = Object.entries({ nachname, vorname, geburtsdatum, judopass_id, verein_id, status, zeitraum_von, zeitraum_bis }).filter(([, v]) => v !== null).map(([k]) => k);
  if (!['nachname', 'vorname', 'geburtsdatum', 'judopass_id', 'verein_id'].some((k) => kriterien.includes(k))) throw ungueltigFehler('Mindestens Name, Vorname, Geburtsdatum, Judopass-ID oder Verein angeben');
  return inTransaktion(db, async (c) => {
    const vereine = await vereineImTeilbaum(ctx, c, { verband_id });
    const zeilen = await daten.personenSuchen(c, { vereine, nachname, vorname, geburtsdatum, judopassId: judopass_id, vereinId: verein_id, status, zeitraumVon: zeitraum_von, zeitraumBis: zeitraum_bis, limit: SUCHE_MAX + 1 });
    await daten.suchenProtokollieren(c, { benutzerId: ctx.benutzer.id, verbandId: verband_id, jetzt: ctx.jetzt, kriterien, treffer: Math.min(zeilen.length, SUCHE_MAX) });
    return { personen: zeilen.slice(0, SUCHE_MAX), mehr: zeilen.length > SUCHE_MAX };
  });
}

// Aufgaben des Landesverbands wie das Zusammenführen: nur Landesverband, auch nicht der Super-Admin
const AUFGABEN_RECHT = 'personen_zusammenfuehrung:AENDERN';
const aufgabenSicht = ({ id, art, status, erstellt_am, erledigt_am, person_id, vorname, nachname, geburtsdatum, heimatverein_id, judopass_hinweis }) =>
  ({ id, art, status, erstellt_am, erledigt_am, person: { id: person_id, vorname, nachname, geburtsdatum, heimatverein_id, judopass_hinweis } });

export async function aufgabenLesen(ctx, db, { status = null }) {
  const verband_id = verlangeVerband(ctx, AUFGABEN_RECHT);
  return { aufgaben: (await daten.aufgabenVon(db, { verbandIds: [verband_id], status })).map(aufgabenSicht) };
}

export const aufgabeErledigen = (ctx, db, { id }) => inTransaktion(db, async (c) => {
  const verband_id = verlangeVerband(ctx, AUFGABEN_RECHT);
  const a = await daten.aufgabeSperren(c, id);
  if (!a || a.verband_id !== verband_id) throw nichtGefundenFehler();
  if (a.status === 'erledigt') throw konfliktFehler('Die Aufgabe ist schon erledigt', 'status_unzulaessig');
  await daten.aufgabeErledigen(c, { id, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  return aufgabenSicht(await daten.aufgabeMitPerson(c, id));
});

// ---- Dubletten zusammenführen (FR-11, E37, E79, E100) ----
const STAMM = ['vorname', 'nachname', 'geburtsdatum', 'geschlecht', 'nationalitaet'];
const AUFFUELLEN = ['geburtsdatum', 'geschlecht', 'nationalitaet', 'strasse', 'plz', 'ort', 'email', 'telefon'];
const ZUSAMMEN = 'personen_zusammenfuehrung:AENDERN';
const zeit = (d) => (d instanceof Date ? d.getTime() : new Date(d).getTime());
const zusammenSicht = (p, ms) => ({
  id: p.id, vorname: p.vorname, nachname: p.nachname, geburtsdatum: p.geburtsdatum, erstellt_am: p.erstellt_am, heimatverein_id: p.heimatverein_id,
  hat_konto: !!p.benutzer_id, mitgliedschaften: ms.map((m) => ({ verein_id: m.verein_id, status: m.status })),
});

/**
 * Sperrt beide Personen und prüft Zuständigkeit und Sperren. Die ältere Person führt. Kontaktdaten sieht der Landesverband nie (E10):
 * sie erscheinen weder in der Vorschau noch als Konflikt; leere Felder der führenden Person werden still aus der Dublette gefüllt.
 */
async function zusammenVorbereiten(ctx, c, ids) {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  if (new Set(ids).size !== 2) throw ungueltigFehler('Zwei verschiedene Personen angeben');
  const zeilen = await daten.personenSperrenZusammen(c, ids);
  if (zeilen.length !== 2) throw nichtGefundenFehler();
  if (zeilen.some((p) => p.zusammengefuehrt_in)) throw konfliktFehler('Die Person ist schon zusammengeführt', 'schon_zusammengefuehrt');
  const [fuehrend, dublette] = [...zeilen].sort((a, b) => zeit(a.erstellt_am) - zeit(b.erstellt_am) || (a.id < b.id ? -1 : 1));
  // Zuständig ist der Landesverband, in dessen Gebiet der Heimatverein liegt: beide Personen müssen dazugehören, sonst gilt Meldeweg und E100 (folgt)
  const darfFuer = async (p) => darf(ctx, ZUSAMMEN, await ladeZiel(ctx, c, { heimatverein_id: p.heimatverein_id, judopassdaten: false }));
  const [okF, okD] = [await darfFuer(fuehrend), await darfFuer(dublette)];
  if (!okF && !okD) throw nichtGefundenFehler();
  if (!okF || !okD) throw fehler(422, 'Eine der Personen gehört nicht zu diesem Landesverband', 'fremder_landesverband');
  for (const p of [fuehrend, dublette]) if (await daten.offenerVereinswechsel(c, p.id)) throw konfliktFehler('Für eine der Personen läuft ein Vereinswechsel', 'vereinswechsel_offen');

  const msF = await daten.mitgliedschaftenAlle(c, fuehrend.id);
  const msD = await daten.mitgliedschaftenAlle(c, dublette.id);
  const blockiert = [];
  const doppelt = msD.filter((m) => msF.some((x) => x.verein_id === m.verein_id)).map((m) => m.verein_id);
  if (doppelt.length) blockiert.push({ code: 'doppelte_mitgliedschaft', text: 'Beide Personen sind im selben Verein Mitglied; dort zuerst eine Mitgliedschaft bereinigen', vereine: doppelt });
  if (fuehrend.benutzer_id && dublette.benutzer_id && fuehrend.benutzer_id !== dublette.benutzer_id) {
    blockiert.push({ code: 'konto_konflikt', text: 'Beide Personen haben verschiedene Benutzerkonten; die Zusammenführung der Konten folgt' });
  }
  const konflikte = [];
  for (const feld of STAMM) {
    if (fuehrend[feld] != null && dublette[feld] != null && fuehrend[feld] !== dublette[feld]) konflikte.push({ art: 'stammdaten', feld, fuehrend: fuehrend[feld], dublette: dublette[feld], standard: 'fuehrend' });
  }
  if (await daten.passfotoVon(c, fuehrend.id) && await daten.passfotoVon(c, dublette.id)) konflikte.push({ art: 'passfoto', standard: 'fuehrend' });
  // Hat die führende Person keine aktive Mitgliedschaft, übernimmt der anlegende Verein (Heimatverein der Dublette) den Pass
  if (!msF.some((m) => m.status === 'aktiv' && !m.geloescht_am) && dublette.heimatverein_id !== fuehrend.heimatverein_id) {
    konflikte.push({ art: 'heimatverein', fuehrend: fuehrend.heimatverein_id, dublette: dublette.heimatverein_id, standard: 'dublette' });
  }
  konflikte.push(...await lizenzen.zusammenfuehrenKonflikte(ctx, c, { fuehrend: fuehrend.id, dublette: dublette.id }));
  return { fuehrend, dublette, msF, msD, blockiert, konflikte };
}

/** Alle Konflikte mit der Standardregel; der Landesverband kann je Konflikt abweichen. Ändert nichts. */
export const zusammenfuehrenVorschau = (ctx, db, { person_ids }) => inTransaktion(db, async (c) => {
  const v = await zusammenVorbereiten(ctx, c, person_ids);
  return { fuehrend: zusammenSicht(v.fuehrend, v.msF), dublette: zusammenSicht(v.dublette, v.msD), konflikte: v.konflikte, blockiert: v.blockiert };
});

/** Ein Wert je Konflikt: 'fuehrend' oder 'dublette'; ohne Angabe gilt die Standardregel. Unbekannte Entscheidungen werden abgewiesen. */
function entscheidungenAuswerten(konflikte, e = {}) {
  const wahl = (art, feld = null) => {
    const k = konflikte.find((x) => x.art === art && (feld === null || x.feld === feld));
    return k ? (feld === null ? e[art] : e.stammdaten?.[feld]) ?? k.standard : null;
  };
  const bekannt = (art, feld = null) => konflikte.some((x) => x.art === art && (feld === null || x.feld === feld));
  const lizenzWahl = e.lizenzen ?? {};
  const unbekannt = (e.passfoto !== undefined && !bekannt('passfoto')) || (e.heimatverein !== undefined && !bekannt('heimatverein'))
    || Object.keys(e.stammdaten ?? {}).some((f) => !bekannt('stammdaten', f)) || Object.keys(lizenzWahl).some((l) => !konflikte.some((x) => x.art === 'lizenz' && x.lizenzart === l));
  if (unbekannt) throw fehler(422, 'Zu dieser Entscheidung gibt es keinen Konflikt', 'entscheidung_unbekannt');
  return { stamm: (f) => wahl('stammdaten', f), passfoto: wahl('passfoto'), heimatverein: wahl('heimatverein'), lizenzen: lizenzWahl };
}

/**
 * Vollzug in einer Transaktion: Die ältere Person führt. Mitgliedschaften (samt Gruppen, Lizenzen, Konten der Vereine), Zugriffe, Dokumente und
 * Anträge wandern zu ihr, die Dublette bleibt als Verweis. Zwei Konten und doppelte Mitgliedschaften im selben Verein weist der Server ab.
 */
export async function zusammenfuehren(ctx, db, { person_ids, entscheidungen, grund, konten, kek = null }) {
  return schreibe(db, async (c) => {
    const v = await zusammenVorbereiten(ctx, c, person_ids);
    if (v.blockiert.length) throw fehler(v.blockiert[0].code === 'konto_konflikt' ? 409 : 422, v.blockiert[0].text, v.blockiert[0].code);
    const wahl = entscheidungenAuswerten(v.konflikte, entscheidungen);
    const { fuehrend: f, dublette: d } = v;
    const von = ctx.benutzer.id;
    const neu = { ...f };
    for (const feld of STAMM) if (wahl.stamm(feld) === 'dublette') neu[feld] = d[feld];
    for (const feld of AUFFUELLEN) if (neu[feld] == null) neu[feld] = d[feld];
    await daten.personStammSetzen(c, { ...neu, von });
    if (d.benutzer_id) {
      if (!f.benutzer_id) {
        await daten.kontoUmhaengen(c, { von: d.id, nach: f.id, benutzerId: d.benutzer_id, unbestaetigtSeit: d.konto_unbestaetigt_seit, vergebenDurch: d.konto_vergeben_durch, vonBenutzer: von });
      } else await daten.kontoUmhaengen(c, { von: d.id, nach: f.id, benutzerId: f.benutzer_id, unbestaetigtSeit: f.konto_unbestaetigt_seit, vergebenDurch: f.konto_vergeben_durch, vonBenutzer: von });
    }
    if (wahl.passfoto) await daten.passfotoLoeschen(c, { personId: wahl.passfoto === 'dublette' ? f.id : d.id, jetzt: ctx.jetzt, von });
    await daten.dokumenteUmhaengen(c, { von: d.id, nach: f.id, vonBenutzer: von });
    const zugriffe = await daten.zugriffeUmhaengen(c, { von: d.id, nach: f.id, jetzt: ctx.jetzt, vonBenutzer: von });
    await graduierung.zusammenfuehren(ctx, c, { fuehrend: f.id, dublette: d.id });
    await lehrgaenge.zusammenfuehren(ctx, c, { fuehrend: f.id, dublette: d.id, kek });
    const mitgliedschaften = await daten.mitgliedschaftenUmhaengen(c, { von: d.id, nach: f.id, vonBenutzer: von });
    await daten.antraegeUmhaengen(c, { von: d.id, nach: f.id, jetzt: ctx.jetzt, vonBenutzer: von });
    if (wahl.heimatverein === 'dublette') await daten.heimatSetzenOhnePruefung(c, { id: f.id, vereinId: d.heimatverein_id, von });
    const lizenzKonflikte = v.konflikte.filter((k) => k.art === 'lizenz');
    const lizenzWiderrufen = await lizenzen.zusammenfuehrenLizenzen(ctx, c, { konflikte: lizenzKonflikte, wahl: wahl.lizenzen, fuehrend: f.id, dublette: d.id });
    if (kek) await judopass.zusammenfuehren(ctx, c, { fuehrend: f.id, dublette: d.id, kek });
    await daten.verweiseUmschreiben(c, { von: d.id, nach: f.id });
    await daten.verweisSetzen(c, { id: d.id, fuehrend: f.id, jetzt: ctx.jetzt, von });
    await daten.aufgabenErledigtDurchZusammenfuehren(c, { personIds: [d.id, f.id], verbandId: ctx.kontext.id, jetzt: ctx.jetzt, von });
    await audit.schreiben(ctx, c, {
      aktion: 'person_zusammengefuehrt', objekt_art: 'person', objekt_id: d.id,
      alt: { person_id: d.id, heimatverein_id: d.heimatverein_id, benutzer_id: d.benutzer_id, mitgliedschaften: v.msD.map((m) => m.id) },
      neu: { fuehrende_person_id: f.id, heimatverein_id: wahl.heimatverein === 'dublette' ? d.heimatverein_id : f.heimatverein_id, entscheidungen: entscheidungen ?? {}, mitgliedschaften, zugriffe, lizenzen_widerrufen: lizenzWiderrufen },
      grund,
    });
    // Die betroffenen Vereine erfahren es
    const vereine = [...new Set([...v.msF, ...v.msD].map((m) => m.verein_id))];
    const admins = new Map();
    for (const verein of vereine) for (const a of await konten.adminsVon(c, verein)) admins.set(a.benutzer_id, a);
    await benachrichtigung.senden(ctx, c, { empfaenger: [...admins.values()], art: 'person_zusammengefuehrt', daten: {} });
    return { fuehrende_person_id: f.id, dublette_id: d.id, mitgliedschaften, zugriffe };
  });
}

/**
 * FR-12: Der Landesverband des Heimatvereins löscht eine versehentlich angelegte, leere Person (Soft Delete, mit Grund auditiert, die Vereine erfahren es).
 * Hat die Person eigene Daten, verlangt das System das Zusammenführen.
 */
export const personLoeschen = (ctx, db, { id, grund, konten }) => schreibe(db, async (c) => {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  const p = await daten.personSperren(c, id);
  if (!p) throw nichtGefundenFehler();
  if (!darf(ctx, 'mitglieder:LOESCHEN', await ladeZiel(ctx, c, { heimatverein_id: p.heimatverein_id, judopassdaten: false }))) throw nichtGefundenFehler();
  const gruende = await daten.personDaten(c, id);
  if (gruende.length) throw fehler(409, 'Die Person hat eigene Daten; sie kann nur zusammengeführt werden', 'person_hat_daten', { gruende });
  const ms = await daten.mitgliedschaftenVon(c, id);
  await daten.personLoeschen(c, { id, jetzt: ctx.jetzt, von: ctx.benutzer.id, verbandId: ctx.kontext.id });
  await audit.schreiben(ctx, c, { aktion: 'geloescht', objekt_art: 'person', objekt_id: id, alt: { person_id: id, heimatverein_id: p.heimatverein_id, mitgliedschaften: ms.map((m) => m.id) }, grund });
  const admins = new Map();
  for (const verein of new Set(ms.map((m) => m.verein_id))) for (const a of await konten.adminsVon(c, verein)) admins.set(a.benutzer_id, a);
  await benachrichtigung.senden(ctx, c, { empfaenger: [...admins.values()], art: 'person_geloescht', daten: {} });
  return { id, geloescht: true };
});

// ---- Vereinsauflösung (FR-3) ----
const AUFLOESUNG_RECHT = 'vereinswechsel:ANLEGEN';
const AUFLOESUNG_MAX = 500;
/** Personen, deren Pass bei einem aufgelösten Verein im Teilbaum des Landesverbands liegt. Passdaten ergänzt Epic 9. */
export async function paesseAufgeloesterVereine(ctx, db) {
  const verband_id = verlangeVerband(ctx, AUFLOESUNG_RECHT);
  const vereine = new Map((await aufgeloesteVereineImTeilbaum(ctx, db, { verband_id })).map((v) => [v.id, v]));
  const zeilen = await daten.personenAufgeloesterVereine(db, { vereine: [...vereine.keys()], limit: AUFLOESUNG_MAX + 1 });
  const paesse = await judopass.passdatenFuer(ctx, db, { person_ids: zeilen.map((p) => p.id) });
  return { personen: zeilen.slice(0, AUFLOESUNG_MAX).map((p) => ({ ...p, verein: vereine.get(p.heimatverein_id).name, aufgeloest_am: vereine.get(p.heimatverein_id).aufgeloest_am, judopass: paesse[p.id] ?? null })), mehr: zeilen.length > AUFLOESUNG_MAX };
}

/**
 * Der Landesverband überträgt Personen eines aufgelösten Vereins an einen anderen Verein: der neue Verein wird Heimatverein (die Mitgliedschaft
 * entsteht oder lebt wieder auf), die alte Mitgliedschaft endet, bleibt aber als Historie. Ein Vereinswechsel ist dafür nicht nötig; jede Übertragung ist auditiert.
 */
export const aufloesungUebertragen = (ctx, db, { verein_id, nach_verein_id, person_ids, grund, konten }) => schreibe(db, async (c) => {
  const verband_id = verlangeVerband(ctx, AUFLOESUNG_RECHT);
  const imGebiet = await vereineImTeilbaum(ctx, c, { verband_id });
  if (!imGebiet.includes(verein_id)) throw nichtGefundenFehler();
  const alt = await vereinFuer(ctx, c, { id: verein_id });
  if (!alt) throw nichtGefundenFehler();
  if (!alt.aufgeloest_am) throw konfliktFehler('Der Verein ist nicht aufgelöst', 'verein_nicht_aufgeloest');
  if (nach_verein_id === verein_id) throw ungueltigFehler('Der Zielverein muss ein anderer Verein sein');
  await zielVerein(ctx, c, nach_verein_id);
  const von = ctx.benutzer.id;
  const tag = heute(ctx);
  const ergebnis = [];
  for (const person_id of [...new Set(person_ids)].sort()) {
    const person = await daten.personSperren(c, person_id);
    if (!person || person.zusammengefuehrt_in || person.heimatverein_id !== verein_id) throw fehler(422, 'Eine Person hat ihren Pass nicht in diesem Verein', 'person_nicht_im_verein', { person_id });
    const bisher = await daten.mitgliedschaftIn(c, { personId: person_id, vereinId: verein_id });
    const vorhanden = await daten.mitgliedschaftIn(c, { personId: person_id, vereinId: nach_verein_id });
    let neu = vorhanden;
    if (!vorhanden) neu = await daten.mitgliedschaftAnlegen(c, { personId: person_id, vereinId: nach_verein_id, vorname: person.vorname, nachname: person.nachname, eintritt: tag, von });
    else if (vorhanden.geloescht_am || vorhanden.status !== 'aktiv') await daten.mitgliedschaftReaktivieren(c, { id: vorhanden.id, eintritt: null, von });
    await daten.heimatSetzen(c, { personId: person_id, vereinId: nach_verein_id, von });
    if (bisher && !bisher.geloescht_am) {
      const m = await daten.mitgliedSperren(c, { id: bisher.id, vereinId: verein_id });
      if (m) {
        await daten.austrittBeiVereinswechsel(c, { id: m.id, tag, von });
        if (m.status !== 'ausgetreten') await vollzieheAustritt(ctx, c, m, konten);
      }
    }
    await audit.schreiben(ctx, c, {
      aktion: 'lv_direktaenderung', objekt_art: 'person', objekt_id: person_id,
      alt: { heimatverein_id: verein_id }, neu: { heimatverein_id: nach_verein_id, mitgliedschaft_id: neu.id }, grund,
    });
    ergebnis.push({ person_id, mitgliedschaft_id: neu.id });
  }
  return { heimatverein_id: nach_verein_id, personen: ergebnis };
});

// ---- DSGVO-Auskunft (NFR-7) ----
/** Alle zur Person gespeicherten Daten (auch Gelöschtes und Beendetes), maschinenlesbar. Jedes weitere Modul mit Personenbezug ergänzt seinen Teil hier. */
async function auskunftSammeln(ctx, db, person) {
  const id = person.id;
  return {
    person: await daten.auskunftStamm(db, id),
    mitgliedschaften: await daten.auskunftMitgliedschaften(db, id),
    dokumente: await daten.auskunftDokumente(db, id), // Metadaten; die Dateien selbst über die Dokument-Abrufe der Person
    zugriffe: await daten.auskunftZugriffe(db, id),
    mitgliedschaftsantraege: await daten.auskunftAntraege(db, id),
    vereinswechsel: await daten.auskunftVereinswechsel(db, id),
    ...(await daten.auskunftAltdaten(db, id)),
  };
}

/** Nur eigene Person und Personen mit wirksamem Zugriff (Eltern, Vormund); unabhängig vom Kontext. */
async function auskunftPersonen(ctx, db) {
  if (ctx.rechte.geraet) throw nichtGefundenFehler();
  const ps = [];
  for (const p of await daten.personenFuerBenutzer(db, ctx.benutzer.id)) {
    const z = await zieleFuer(ctx, db, p);
    if (z.lesen.eigen && darf(ctx, 'mitglieder:LESEN', z.lesen)) ps.push(p);
  }
  return ps;
}

export const auskunftLesen = (ctx, db, { id = null } = {}) => inTransaktion(db, async (c) => {
  const ps = await auskunftPersonen(ctx, c);
  const gewaehlt = id ? ps.filter((p) => p.id === id) : ps;
  if (id && !gewaehlt.length) throw nichtGefundenFehler();
  const personen = [];
  for (const p of gewaehlt) personen.push(await auskunftSammeln(ctx, c, p));
  return { erstellt_am: ctx.jetzt.toISOString(), personen };
});

// ---- Abgleich /v2 (Story 7.2): das Modul abgleich ruft das mit seiner Lesetransaktion ----
/** Änderungen seit `cursor` bis `grenze` (beide einschließlich) für die Vereine der App: Personen (samt Verweisen), Mitgliedschaften, Gruppen. Ohne Kontaktdaten. */
export async function aenderungenSeit(ctx, db, { cursor, grenze, limit, vereine, scopes }) {
  const p = { vereine, von: cursor, bis: grenze, limit };
  const s = new Set(scopes);
  const r = { personen: [], mitgliedschaften: [], gruppen: [], mitglied_gruppen: [] };
  if (s.has('mitglieder:lesen')) {
    const ausgetretene = s.has('mitglieder:ausgetretene');
    r.personen = (await daten.abgleichPersonen(db, { ...p, geburtsdatum: s.has('mitglieder:person') })).map(({ nur_ausgetreten: aus, ...z }) => (
      aus && !ausgetretene && !z.zusammengefuehrt_in ? { ...z, vorname: null, nachname: null, ...('geburtsdatum' in z ? { geburtsdatum: null } : {}), ausgetreten: true } : z));
    // E-Mail nur mit Scope mitglieder:email (Lernzugang im Kyu-Manager); ausgetretene ohne mitglieder:ausgetretene ohne Adresse
    r.mitgliedschaften = (await daten.abgleichMitgliedschaften(db, { ...p, email: s.has('mitglieder:email') })).map((m) => (
      'email' in m && (m.anonymisiert_am || (m.status === 'ausgetreten' && !ausgetretene)) ? { ...m, email: null } : m));
  }
  if (s.has('gruppen:lesen')) {
    r.gruppen = await daten.abgleichGruppen(db, p);
    r.mitglied_gruppen = await daten.abgleichMitgliedGruppen(db, p);
  }
  return r;
}

// ---- Migration der Bestandsdaten (FR-71, Story 8.2): über die Dienste, mit systemCtx('migration') ----
const MIGRATIONSQUELLEN = ['hajime-pro', 'dojo-master-pro', 'ist-stand'];

/**
 * Übernimmt Personen einer Quelle als Personen und Mitgliedschaften. Zeilen: { quelle_id, verein_id, vorname, nachname, geburtsdatum, djb_id?, email?, graduierungen?: [{ art, stufe, datum }] }.
 * Automatisch zusammengeführt wird nur über die DJB-ID; Treffer nach Name und Geburtsdatum landen auf der Konfliktliste (je Verein, damit je Landesverband sichtbar).
 * Wiederholbar ohne Doppeleinträge (Zuordnungstabelle). Der Trockenlauf läuft vollständig und rollt zurück; ein echter Lauf verlangt die Bestätigung des Snapshots.
 */
export async function migrationLaufen(ctx, db, { quelle, zeilen, trocken = true, abzug = false }) {
  if (!MIGRATIONSQUELLEN.includes(quelle)) throw fehler(422, 'Unbekannte Quelle', 'quelle_unbekannt');
  if (!trocken && !abzug) throw fehler(422, 'Vor einem produktiven Lauf muss der Abzug für den Rückweg vorliegen', 'abzug_fehlt');
  const ohneKreis = await vereineOhneKreis(ctx, db);
  if (ohneKreis.length) throw fehler(422, `Vereine ohne Kreis: ${ohneKreis.length}; sie sind vorab zuzuordnen`, 'vereine_ohne_kreis', { vereine: ohneKreis });
  const bericht = { quelle, trockenlauf: trocken, gelesen: zeilen.length, neu: 0, zugeordnet: 0, konflikte: 0, schon_migriert: 0, fehler: [] };
  class Trockenlauf extends Error {}
  try {
    await inTransaktion(db, async (c) => {
      verlangeTransaktion(c, 'migration');
      const vorher = { ...await daten.zaehlung(c), graduierungen: await graduierung.anzahlAktive(ctx, c) };
      const lauf = await daten.migrationLaufAnlegen(c, { quelle, trocken, abzug });
      for (const z of zeilen) {
        try {
          if (await daten.migrationZuordnung(c, { quelle, quelleId: String(z.quelle_id) })) { bericht.schon_migriert++; continue; }
          const treffer = z.djb_id ? await daten.mitgliedZuDjbId(c, z.djb_id) : null;
          if (treffer) {
            let mitglied = await daten.mitgliedschaftIn(c, { personId: treffer.person_id, vereinId: z.verein_id });
            if (!mitglied) mitglied = await daten.mitgliedschaftAnlegen(c, { personId: treffer.person_id, vereinId: z.verein_id, vorname: z.vorname, nachname: z.nachname, eintritt: z.eintritt ?? null, von: null });
            await daten.migrationZuordnen(c, { quelle, quelleId: String(z.quelle_id), personId: treffer.person_id, mitgliedId: mitglied.id, laufId: lauf.id });
            bericht.zugeordnet++;
            continue;
          }
          const aehnlich = z.geburtsdatum ? await daten.aehnlichesMitglied(c, { vereinId: z.verein_id, vorname: z.vorname, nachname: z.nachname, geburtsdatum: z.geburtsdatum }) : null;
          if (aehnlich) {
            await daten.importKonfliktAnlegen(c, { quelle, vereinId: z.verein_id, quelleReferenz: String(z.quelle_id), vorname: z.vorname, nachname: z.nachname, geburtsdatum: z.geburtsdatum, kandidat: aehnlich.id });
            bericht.konflikte++;
            continue;
          }
          const { id: person_id } = await daten.personAnlegen(c, { vorname: z.vorname, nachname: z.nachname, geburtsdatum: z.geburtsdatum ?? null, email: z.email ?? null, vereinId: z.verein_id, judopassId: null, von: null });
          const m = await daten.mitgliedschaftAnlegen(c, { personId: person_id, vereinId: z.verein_id, vorname: z.vorname, nachname: z.nachname, eintritt: z.eintritt ?? null, von: null });
          if (z.djb_id) await daten.djbIdSetzen(c, { mitgliedId: m.id, djbId: z.djb_id });
          const gesetzt = [];
          for (const g of z.graduierungen ?? []) {
            await graduierung.erfassen(ctx, c, { person_id, mitglied_id: m.id, verein_id: z.verein_id, art: g.art, stufe: g.stufe, datum: g.datum, quelle: 'migration' });
            gesetzt.push(`${g.art}${g.stufe}`);
          }
          // Personen ohne Graduierung erhalten den 9. Kyu
          if (!gesetzt.length) await graduierung.neunterKyu(ctx, c, { person_id, mitglied_id: m.id, verein_id: z.verein_id, datum: z.eintritt ?? heute(ctx) });
          await daten.migrationZuordnen(c, { quelle, quelleId: String(z.quelle_id), personId: person_id, mitgliedId: m.id, laufId: lauf.id });
          bericht.neu++;
        } catch (e) {
          if (e.status && e.status < 500) { bericht.fehler.push({ quelle_id: z.quelle_id, meldung: e.message }); continue; }
          throw e;
        }
      }
      const nachher = { ...await daten.zaehlung(c), graduierungen: await graduierung.anzahlAktive(ctx, c) };
      bericht.zaehlung = { vorher, nachher, personen_erwartet: vorher.personen + bericht.neu, personen_stimmen: nachher.personen === vorher.personen + bericht.neu };
      bericht.konfliktquote = bericht.gelesen ? Number(((bericht.konflikte / bericht.gelesen) * 100).toFixed(2)) : 0;
      bericht.konflikt_ziel_erreicht = bericht.konfliktquote < 2; // SM-1: Ziel unter 2 %
      if (trocken) { Object.defineProperty(bericht, 'lauf', { value: lauf.id, enumerable: false }); throw new Trockenlauf(); }
      await daten.migrationLaufBericht(c, { id: lauf.id, bericht });
    });
  } catch (e) {
    if (!(e instanceof Trockenlauf)) throw e;
  }
  return bericht;
}

/**
 * Kerndaten der Personen im Gebiet eines Verbands für Prüfungsverantwortliche (z. B. Bezirks-Dan-Beauftragte sehen Personen ab 1. Kyu, nur aktive, ohne Kontaktdaten).
 * Gilt nur im Verbandskontext; maßgeblich ist der Datenfilter der Quelle von mitglieder:LESEN.
 */
export async function personenImGebiet(ctx, db, { verband_id }) {
  if (ctx.kontext?.art !== 'verband' || ctx.kontext.id !== verband_id || ctx.rechte.geraet) throw nichtGefundenFehler();
  const b = listenbereich(ctx, 'mitglieder:LESEN');
  let minRang = null; let nurAktive = false;
  if (!(b.alle || b.verbaende.includes(verband_id))) {
    const q = b.gefiltert.filter((x) => x.bereich.art === 'verband' && x.bereich.id === verband_id);
    if (!q.length) throw nichtGefundenFehler();
    // mehrere Quellen: die weiteste gilt (niedrigster Mindestrang, aktiv nur, wenn alle es verlangen)
    minRang = Math.min(...q.map((x) => x.filter.subjekt_min_rang ?? 0));
    nurAktive = q.every((x) => x.filter.nur_aktive === true);
  }
  const vereine = await vereineImTeilbaum(ctx, db, { verband_id });
  return { personen: await daten.personenKerndaten(db, { vereine, minRang: minRang || null, nurAktive, limit: 500 }) };
}

/**
 * Personendaten aus Apps übernehmen (Client-Credentials, Scope mitglieder:abgleich): Kyu-Manager-Pro gleicht mit DokuMe ab.
 * Dieselben Felder wie der Mitglieder-Import; der Spiegel-Trigger (025_personen.sql) überträgt sie an die Person. geaendert_von bleibt leer.
 */
export function mitgliedAusAppAendern(ctx, db, { id, verein_id, ...b }) {
  if (ctx.benutzer || !ctx.rechte.app_scopes) throw nichtGefundenFehler();
  if (!ctx.rechte.app_scopes.includes('mitglieder:abgleich')) throw fehler(403, 'Dafür fehlt die Berechtigung', 'scope_fehlt');
  if (!ctx.rechte.anwendung_vereine.includes(verein_id)) throw fehler(403, 'Dieser Verein ist der Anwendung nicht freigegeben', 'verein_nicht_freigegeben');
  return inTransaktion(db, async (c) => {
    const m = await daten.mitgliedFuerApp(c, { id, verein_id });
    if (!m) throw fehler(404, 'Mitglied nicht im Verein', 'mitglied_unbekannt');
    const f = {}; const geaendert = [];
    for (const k of ['vorname', 'nachname', 'geburtsdatum', 'djb_id']) {
      if (b[k] === undefined) continue;
      const v = k === 'vorname' || k === 'nachname' ? b[k].trim() : b[k];
      if (v === m[k]) continue;
      f[k] = v; geaendert.push(k);
    }
    if (f.djb_id && await daten.djbIdBelegt(c, { verein_id, djb_id: f.djb_id, id })) throw konfliktFehler('Diese DJB-ID hat schon ein anderes Mitglied', 'djb_id_vergeben');
    if (geaendert.length) await daten.mitgliedAusAppSetzen(c, { id, f, jetzt: ctx.jetzt });
    if (b.judopass_nr !== undefined && await lizenzen.judopassNrSetzen(ctx, c, { verein_id, mitglied_id: id, nummer: b.judopass_nr.trim() })) geaendert.push('judopass_nr');
    return { id, geaendert };
  });
}

/** POST /v2/graduierungen (Apps): Rechte der App, dann das Mitglied, dann schreibt das Modul graduierung. */
export async function appGraduierungSchreiben(ctx, db, b) {
  graduierung.appSchreibrechtPruefen(ctx, b);
  if (!await daten.mitgliedAktivImVerein(db, { mitgliedId: b.mitglied_id, vereinId: b.verein_id })) throw fehler(404, 'Mitglied nicht im Verein', 'mitglied_unbekannt');
  return graduierung.appGraduierungSchreiben(ctx, db, b);
}

// ---- Super-Admin-Konsole (module/admin) ----
const abschn = ({ limit = 50, offset = 0, suche = null, ids = null }) => ({ limit, offset, suche, ids });
export async function adminPersonenLesen(ctx, db, p = {}) {
  konsolenCtx(ctx);
  return daten.adminPersonen(db, abschn(p));
}
export async function adminPersonenZaehlen(ctx, db) {
  konsolenCtx(ctx);
  return { personen: await daten.adminPersonenZaehlen(db), dubletten: await daten.adminOffeneDubletten(db) };
}
export async function adminMitgliederJeVerein(ctx, db, { verein_ids }) {
  konsolenCtx(ctx);
  return new Map((verein_ids.length ? await daten.adminMitgliederJeVerein(db, verein_ids) : []).map((r) => [r.verein_id, r.n]));
}
/** Personen mit aktueller Mitgliedschaft im Verein (Filter der Konsole für Graduierungen und Lizenzen). */
export async function adminPersonenImVerein(ctx, db, { verein_id }) {
  konsolenCtx(ctx);
  return daten.adminPersonenImVerein(db, verein_id);
}
export async function adminGruppenLesen(ctx, db, p = {}) {
  konsolenCtx(ctx);
  return daten.adminGruppen(db, abschn(p));
}
const PERSON_FELDER = ['vorname', 'nachname', 'geburtsdatum', 'geschlecht', 'nationalitaet', 'strasse', 'plz', 'ort', 'land', 'email', 'telefon'];
/** Stammdaten einer Person durch den Super-Admin (alle Personenfelder); das Audit schreibt der Aufrufer in derselben Transaktion. */
export async function adminPersonAendern(ctx, db, { id, version, aenderung }) {
  konsolenCtx(ctx);
  verlangeTransaktion(db, 'personen.adminPersonAendern');
  const unbekannt = Object.keys(aenderung).filter((k) => !PERSON_FELDER.includes(k));
  if (!Object.keys(aenderung).length || unbekannt.length) throw ungueltigFehler(unbekannt.length ? `Feld nicht änderbar: ${unbekannt[0]}` : 'Keine änderbaren Felder angegeben');
  const alt = await daten.personSperren(db, id);
  if (!alt) throw nichtGefundenFehler();
  if (alt.aenderungs_nr !== version) throw fehler(412, 'Der Datensatz wurde inzwischen geändert', 'version_veraltet');
  const n = { ...alt, ...aenderung };
  try {
    return await daten.adminPersonAendern(db, { ...n, id, von: ctx.benutzer.id });
  } catch (e) {
    if (['23514', '22007', '22008', '22001', '22P02'].includes(e.code)) throw fehler(422, 'Die Angaben sind ungültig', 'angaben_ungueltig');
    throw e;
  }
}
/** Anzahl aktueller Mitglieder eines Vereins für das Portal; null ohne mitglieder:LESEN im Verein. */
export async function mitgliederAnzahl(ctx, db, { verein_id }) {
  if (!darf(ctx, 'mitglieder:LESEN', { vereine: [verein_id] })) return null;
  return (await daten.adminMitgliederJeVerein(db, [verein_id]))[0]?.n ?? 0;
}
