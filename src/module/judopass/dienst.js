import { inTransaktion } from '../../db.js';
import { ungueltigFehler, konfliktFehler, fehler, nichtGefundenFehler } from '../../errors.js';
import { codeErzeugen, kekEntschluesseln, kekVerschluesseln, neuesSignaturPaar, sha256 } from '../../passwords.js';
import * as audit from '../audit/dienst.js';
import { forderungenKorrigieren, forderungErzeugen } from '../finanzen/dienst.js';
import * as lizenzen from '../lizenzen/dienst.js';
import { darf, ladeZiel, listenbereich } from '../rechte/dienst.js';
import * as daten from './daten.js';

const VERSTOSS = {
  lizenzen_judopass_einmal_uq: [409, 'Die Person hat schon einen wirksamen Judopass', 'pass_vorhanden'],
  judopass_antrag_offen_uq: [409, 'Für diese Person liegt schon ein offener Antrag dieser Art vor', 'antrag_vorhanden'],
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
const PASSFELDER = ['vorname', 'nachname', 'geburtsdatum', 'nationalitaet'];
const standVon = (passdaten) => sha256(JSON.stringify(PASSFELDER.map((f) => passdaten?.[f] ?? null)));

// ---- Schlüssel (AD-14, Story 9.1): eigene Ed25519-Reihe, getrennt von den Token-Schlüsseln ----
async function aktiverSchluessel(ctx, db, kek) {
  let s = await daten.schluesselAktiv(db);
  if (!s) {
    const p = neuesSignaturPaar();
    const kid = `jp-${ctx.jetzt.getUTCFullYear()}-${String(await daten.schluesselAnzahl(db) + 1).padStart(3, '0')}`;
    await daten.schluesselAnlegen(db, { kid, oeffentlich: p.oeffentlich, privatEnc: kekVerschluesseln(p.privat, kek), symEnc: kekVerschluesseln(p.symmetrisch, kek) });
    s = await daten.schluesselAktiv(db);
  }
  return { kid: s.kid, privat: kekEntschluesseln(s.privat_verschluesselt, kek), symmetrisch: kekEntschluesseln(s.symmetrisch_verschluesselt, kek) };
}

/** Rotation: der neue Schlüssel signiert ab jetzt; alte öffentliche Schlüssel bleiben abrufbar, damit ältere Pässe gültig bleiben. Nur der Super-Admin. */
export const schluesselRotieren = (ctx, db, { kek }) => inTransaktion(db, async (c) => {
  if (!ctx.rechte.super_admin || ctx.rechte.geraet) throw nichtGefundenFehler();
  await daten.schluesselRotieren(c);
  const s = await aktiverSchluessel(ctx, c, kek);
  await audit.schreiben(ctx, c, { aktion: 'recht_vergeben', objekt_art: 'judopass_schluessel', neu: { kid: s.kid } });
  return { kid: s.kid };
});

/** Für die JudoPass-App (Scope lizenzen:judopass): alle öffentlichen Schlüssel samt Schlüssel für den Code-Inhalt und die Sperrliste, damit sie offline prüft. */
export async function pruefdaten(ctx, db, { kek }) {
  if (ctx.benutzer || !ctx.rechte.app_scopes?.includes('lizenzen:judopass')) throw nichtGefundenFehler();
  await inTransaktion(db, (c) => aktiverSchluessel(ctx, c, kek));
  const schluessel = (await daten.schluesselAlle(db)).map((s) => ({ kid: s.kid, status: s.status, oeffentlich: s.oeffentlich, symmetrisch: kekEntschluesseln(s.symmetrisch_verschluesselt, kek) }));
  return { schluessel, sperrliste: (await daten.sperrliste(db)).map((x) => ({ ...x, seit: x.seit })) };
}

// ---- Codes ----
async function codeNeu(ctx, c, { pass, kek, alterStatus = 'ersetzt' }) {
  const p = await daten.passdaten(c, pass.person_id);
  const s = await aktiverSchluessel(ctx, c, kek);
  const code = codeErzeugen({ n: pass.nummer, v: p.vorname, nn: p.nachname, g: p.geburtsdatum, na: p.nationalitaet, b: pass.gueltig_bis }, s);
  await daten.codeBeenden(c, { lizenzId: pass.id, status: alterStatus, jetzt: ctx.jetzt });
  await daten.codeAnlegen(c, { lizenzId: pass.id, kid: s.kid, code });
  return code;
}

// ---- Anträge (FR-30) ----
const antragSicht = ({ stand, ...a }) => a;
const zielFuer = (ctx, c, antragOderVerein) => ladeZiel(ctx, c, { vereine: [antragOderVerein], heimatverein_id: antragOderVerein });

/**
 * Der Heimatverein beantragt Erteilung, Änderung (Vorname, Nachname, Geburtsdatum, Nationalität) oder Verlängerung (bis 31.12. des laufenden oder folgenden Jahres).
 * Der Antrag liegt in der Eingangsbox des Landesverbands; zurückziehen geht bis zur Entscheidung.
 */
export const antragStellen = (ctx, db, { person_id, art, daten: angaben = {}, jahr = null }) => schreibe(db, async (c) => {
  if (ctx.rechte.geraet) throw nichtGefundenFehler();
  const verein = await daten.heimatverein(c, person_id);
  if (!verein) throw nichtGefundenFehler();
  if (!darf(ctx, 'judopass_antrag:ANLEGEN', await zielFuer(ctx, c, verein))) throw nichtGefundenFehler();
  const pass = await lizenzen.judopassVon(ctx, c, { person_id });
  if (art === 'erteilung' && pass) throw konfliktFehler('Die Person hat schon einen Judopass', 'pass_vorhanden');
  if (art !== 'erteilung' && !pass) throw fehler(422, 'Die Person hat keinen Judopass', 'kein_pass');
  const heuer = ctx.jetzt.getUTCFullYear();
  if (art === 'verlaengerung' && ![heuer, heuer + 1].includes(jahr)) throw fehler(422, 'Verlängert wird für das laufende oder das folgende Jahr', 'jahr_ungueltig');
  if (art !== 'verlaengerung' && jahr !== null) throw ungueltigFehler('Das Jahr gilt nur für die Verlängerung');
  if (art === 'aenderung' && !Object.keys(angaben).length) throw ungueltigFehler('Keine Änderung angegeben');
  const stand = standVon(await daten.passdaten(c, person_id));
  const { id } = await daten.antragAnlegen(c, { personId: person_id, vereinId: verein, art, daten: angaben, stand, jahr, von: ctx.benutzer.id });
  return antragSicht(await daten.antragLesen(c, id));
});

export const antragZurueckziehen = (ctx, db, { id }) => schreibe(db, async (c) => {
  const a = await daten.antragSperren(c, id);
  if (!a) throw nichtGefundenFehler();
  if (!darf(ctx, 'judopass_antrag:AENDERN', await zielFuer(ctx, c, a.verein_id))) throw nichtGefundenFehler();
  if (a.status !== 'offen') throw konfliktFehler('Der Antrag ist schon entschieden', 'status_unzulaessig');
  await daten.antragEntscheiden(c, { id, status: 'zurueckgezogen', grund: null, von: ctx.benutzer.id, jetzt: ctx.jetzt });
  return antragSicht(await daten.antragLesen(c, id));
});

export async function antraegeLesen(ctx, db, { verein_id, status = null }) {
  if (!darf(ctx, 'judopass_antrag:LESEN', await zielFuer(ctx, db, verein_id))) throw nichtGefundenFehler();
  return { antraege: (await daten.antraegeDesVereins(db, { vereinId: verein_id, status })).map(antragSicht) };
}

/** Eingangsbox des Landesverbands (Verbandskontext). */
export async function eingangLesen(ctx, db, { status = 'offen' }) {
  const b = listenbereich(ctx, 'judopass_antrag:LESEN');
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet || !(b.alle || b.verbaende.includes(ctx.kontext.id))) throw nichtGefundenFehler();
  return { antraege: (await daten.antraegeImGebiet(db, { verbandId: ctx.kontext.id, status })).map(antragSicht) };
}

async function sichtmarkeBuchen(ctx, c, { pass, jahr, verein }) {
  const vorher = pass.gueltig_bis ?? `${jahr - 1}-12-31`;
  const m = await daten.sichtmarkeBuchen(c, { lizenzId: pass.id, jahr, vorher });
  if (!m) return null; // je Pass und Jahr genau eine Marke und eine Forderung
  await forderungErzeugen(ctx, c, { art: 'jahressichtmarke', bezug_art: 'sichtmarke', bezug_id: m.id, verein_id: verein, datum: tagVon(ctx.jetzt), person_id: pass.person_id });
  return m.id;
}

/**
 * Genehmigung (nur der Landesverband, Verbandskontext): übernimmt die Daten, erzeugt atomar einen neuen Code; bei Erteilung legt das System den Pass an (gültig bis 31.12.),
 * bucht die Jahressichtmarke und über finanzen die Forderungen Judopass und Jahressichtmarke, auch im Dezember. Hat sich der Stand seit der Antragstellung geändert: abgewiesen.
 */
export const antragEntscheiden = (ctx, db, { id, entscheidung, grund = null, kek }) => schreibe(db, async (c) => {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  const a = await daten.antragSperren(c, id);
  if (!a || !await daten.verbandImPfad(c, { verbandId: ctx.kontext.id, vereinId: a.verein_id })) throw nichtGefundenFehler();
  if (!darf(ctx, 'judopass_antrag:AENDERN', await ladeZiel(ctx, c, { verbaende: [ctx.kontext.id], heimatverein_id: a.verein_id }))) throw nichtGefundenFehler();
  if (a.status !== 'offen') throw konfliktFehler('Der Antrag ist schon entschieden', 'status_unzulaessig');
  const von = ctx.benutzer.id;
  if (entscheidung === 'ablehnen') {
    if (!grund) throw fehler(422, 'Eine Ablehnung braucht einen Grund', 'grund_fehlt');
    await daten.antragEntscheiden(c, { id, status: 'abgelehnt', grund, von, jetzt: ctx.jetzt });
    return antragSicht(await daten.antragLesen(c, id));
  }
  if (standVon(await daten.passdaten(c, a.person_id)) !== a.stand) throw konfliktFehler('Die Daten haben sich seit der Antragstellung geändert; ein neuer Antrag ist nötig', 'daten_geaendert');
  const heuer = ctx.jetzt.getUTCFullYear();
  let pass; let code;
  if (a.art === 'erteilung') {
    if (Object.keys(a.daten).length) await daten.passdatenSetzen(c, { personId: a.person_id, daten: a.daten, von });
    pass = await lizenzen.judopassAnlegen(ctx, c, { person_id: a.person_id, jahr: heuer, verband_id: ctx.kontext.id });
    await forderungErzeugen(ctx, c, { art: 'judopass', bezug_art: 'judopass_antrag', bezug_id: a.id, verein_id: a.verein_id, datum: tagVon(ctx.jetzt), person_id: a.person_id });
    await sichtmarkeBuchen(ctx, c, { pass, jahr: heuer, verein: a.verein_id });
    await audit.schreiben(ctx, c, { aktion: 'lizenz_ausgestellt', objekt_art: 'judopass', objekt_id: pass.id, neu: { person_id: a.person_id, nummer: pass.nummer, gueltig_bis: pass.gueltig_bis } });
  } else {
    pass = await lizenzen.judopassVon(ctx, c, { person_id: a.person_id });
    if (!pass) throw fehler(422, 'Die Person hat keinen Judopass mehr', 'kein_pass');
    if (a.art === 'aenderung') await daten.passdatenSetzen(c, { personId: a.person_id, daten: a.daten, von });
    else {
      const alt = pass.gueltig_bis;
      pass = await lizenzen.judopassVerlaengern(ctx, c, { lizenz_id: pass.id, jahr: a.jahr });
      await sichtmarkeBuchen(ctx, c, { pass: { ...pass, gueltig_bis: alt }, jahr: a.jahr, verein: a.verein_id });
      await audit.schreiben(ctx, c, { aktion: 'lizenz_verlaengert', objekt_art: 'judopass', objekt_id: pass.id, alt: { gueltig_bis: alt }, neu: { gueltig_bis: pass.gueltig_bis } });
    }
  }
  code = await codeNeu(ctx, c, { pass, kek });
  await daten.antragEntscheiden(c, { id, status: 'genehmigt', grund: null, von, jetzt: ctx.jetzt });
  return { ...antragSicht(await daten.antragLesen(c, id)), pass: { id: pass.id, nummer: pass.nummer, gueltig_bis: pass.gueltig_bis }, code };
});

/** Ausnahme: der Landesverband ändert Passdaten direkt, mit Grund, neuem Code und Audit. */
export const direktAendern = (ctx, db, { person_id, daten: angaben, grund, kek }) => schreibe(db, async (c) => {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  const verein = await daten.heimatverein(c, person_id);
  if (!verein || !darf(ctx, 'judopass_antrag:AENDERN', await ladeZiel(ctx, c, { verbaende: [ctx.kontext.id], heimatverein_id: verein }))) throw nichtGefundenFehler();
  const pass = await lizenzen.judopassVon(ctx, c, { person_id });
  if (!pass) throw fehler(422, 'Die Person hat keinen Judopass', 'kein_pass');
  const alt = await daten.passdaten(c, person_id);
  await daten.passdatenSetzen(c, { personId: person_id, daten: angaben, von: ctx.benutzer.id });
  const code = await codeNeu(ctx, c, { pass, kek });
  await audit.schreiben(ctx, c, { aktion: 'lv_direktaenderung', objekt_art: 'judopass', objekt_id: pass.id, alt, neu: await daten.passdaten(c, person_id), grund });
  return { pass: { id: pass.id, nummer: pass.nummer, gueltig_bis: pass.gueltig_bis }, code };
});

// ---- Verlängerung (FR-33) ----
/** Sammelverlängerung: Anträge für alle Pässe des Vereins außer den abgewählten Personen. */
export const sammelverlaengerung = (ctx, db, { verein_id, jahr, abgewaehlt = [] }) => schreibe(db, async (c) => {
  if (ctx.rechte.geraet || !darf(ctx, 'judopass_antrag:ANLEGEN', await zielFuer(ctx, c, verein_id))) throw nichtGefundenFehler();
  const heuer = ctx.jetzt.getUTCFullYear();
  if (![heuer, heuer + 1].includes(jahr)) throw fehler(422, 'Verlängert wird für das laufende oder das folgende Jahr', 'jahr_ungueltig');
  const paesse = await lizenzen.judopassListe(ctx, c);
  const imVerein = new Set(await daten.personenImVerein(c, { personIds: paesse.map((p) => p.person_id), vereinId: verein_id }));
  const ausgenommen = new Set(abgewaehlt);
  const angelegt = []; const uebersprungen = [];
  for (const p of paesse.filter((x) => imVerein.has(x.person_id) && !ausgenommen.has(x.person_id))) {
    const stand = standVon(await daten.passdaten(c, p.person_id));
    try {
      await daten.sicherungspunkt(c);
      const { id } = await daten.antragAnlegen(c, { personId: p.person_id, vereinId: verein_id, art: 'verlaengerung', daten: {}, stand, jahr, von: ctx.benutzer.id });
      angelegt.push(id);
    } catch (e) {
      await daten.zurueckZumSicherungspunkt(c);
      if (e.constraint === 'judopass_antrag_offen_uq') uebersprungen.push(p.person_id); else throw e;
    }
  }
  return { angelegt: angelegt.length, uebersprungen };
});

/** Der Landesverband storniert eine Jahressichtmarke: Gutschrift über finanzen, die Gültigkeit wird zurückgesetzt, ein neuer Code entsteht. */
export const sichtmarkeStornieren = (ctx, db, { lizenz_id, jahr, grund, kek }) => schreibe(db, async (c) => {
  if (ctx.kontext?.art !== 'verband' || ctx.rechte.geraet) throw nichtGefundenFehler();
  const pass = await lizenzen.judopassSperren(ctx, c, { lizenz_id });
  if (!pass) throw nichtGefundenFehler();
  const verein = await daten.heimatverein(c, pass.person_id);
  if (!verein || !darf(ctx, 'judopass_antrag:AENDERN', await ladeZiel(ctx, c, { verbaende: [ctx.kontext.id], heimatverein_id: verein }))) throw nichtGefundenFehler();
  const m = await daten.sichtmarkeLesen(c, { lizenzId: lizenz_id, jahr });
  if (!m) throw nichtGefundenFehler();
  if (m.status === 'storniert') throw konfliktFehler('Die Sichtmarke ist schon storniert', 'status_unzulaessig');
  const korrektur = await forderungenKorrigieren(ctx, c, { bezug_art: 'sichtmarke', bezug_ids: [m.id], grund });
  await daten.sichtmarkeStornieren(c, m.id);
  const neu = await lizenzen.judopassGueltigBisSetzen(ctx, c, { lizenz_id, bis: m.gueltig_bis_vorher });
  const code = await codeNeu(ctx, c, { pass: neu, kek });
  await audit.schreiben(ctx, c, { aktion: 'lizenz_verlaengert', objekt_art: 'judopass', objekt_id: lizenz_id, alt: { gueltig_bis: pass.gueltig_bis }, neu: { gueltig_bis: neu.gueltig_bis, sichtmarke_storniert: jahr }, grund });
  return { pass: { id: neu.id, nummer: neu.nummer, gueltig_bis: neu.gueltig_bis }, forderungen: korrektur, code };
});

// ---- Anzeige (FR-32) ----
/** Der Pass mit aktuellem Code; wer die Person lesen darf (Person, Zugriffsberechtigte), ruft ihn ab. Die Prüfung des Zugriffs liegt im Modul personen. */
export async function passLesen(ctx, db, { person_id }) {
  const pass = await lizenzen.judopassVon(ctx, db, { person_id });
  if (!pass) return { pass: null };
  const code = await daten.codeAktuell(db, pass.id);
  return { pass: { id: pass.id, nummer: pass.nummer, gueltig_bis: pass.gueltig_bis, code: code?.code ?? null, kid: code?.kid ?? null }, sichtmarken: await daten.sichtmarkenVon(db, pass.id), historie: await daten.codeHistorie(db, pass.id) };
}

/** Passdaten (Nummer, gültig bis) für Listen, z. B. „Pässe aufgelöster Vereine“. */
export async function passdatenFuer(ctx, db, { person_ids }) {
  const paesse = await lizenzen.paesseVonPersonen(ctx, db, { person_ids });
  return Object.fromEntries(paesse.filter((p) => !p.widerrufen_am).map((p) => [p.person_id, { nummer: p.nummer, gueltig_bis: p.gueltig_bis }]));
}

// ---- Folgen für den Pass (Story 9.6) ----
/** Ein vollzogener Vereinswechsel nimmt offene Judopass-Anträge zum neuen Heimatverein (und damit zum neuen LV) mit; der Pass selbst bleibt gültig. */
export const vereinswechselUebernehmen = (_ctx, db, { person_id, nach_verein_id }) => daten.antraegeUmziehen(db, { personId: person_id, nachVerein: nach_verein_id });

/**
 * Nach dem Zusammenführen: Anträge der Dublette gehören der führenden Person; der Code jedes widerrufenen Passes kommt auf die Sperrliste, der bleibende erhält einen neuen;
 * Sichtmarken: gleiche Jahre nur einmal (die der Dublette wird storniert, mit Gutschrift an den zahlenden Verein), andere Jahre wandern mit.
 */
export async function zusammenfuehren(ctx, db, { fuehrend, dublette, kek }) {
  await daten.antraegeUmhaengen(db, { von: dublette, nach: fuehrend });
  const paesse = await lizenzen.paesseVonPersonen(ctx, db, { person_ids: [fuehrend, dublette] });
  const bleibend = paesse.find((p) => !p.widerrufen_am);
  const weg = paesse.filter((p) => p.widerrufen_am);
  if (!bleibend || !weg.length) return { codes_gesperrt: 0 };
  for (const p of weg) {
    await daten.codesWiderrufen(db, { lizenzId: p.id, jetzt: ctx.jetzt });
    const eigene = new Set((await daten.sichtmarkenVon(db, bleibend.id)).map((m) => m.jahr));
    for (const m of await daten.sichtmarkenVon(db, p.id)) {
      if (eigene.has(m.jahr) && m.status === 'gebucht') {
        await forderungenKorrigieren(ctx, db, { bezug_art: 'sichtmarke', bezug_ids: [m.id], grund: 'Zusammengeführt: doppelte Sichtmarke' });
        await daten.sichtmarkeStornieren(db, m.id);
      }
    }
    await daten.sichtmarkenUmhaengen(db, { von: p.id, nach: bleibend.id });
  }
  await codeNeu(ctx, db, { pass: { ...bleibend, person_id: fuehrend }, kek });
  return { codes_gesperrt: weg.length };
}

/** Signiert einen Inhalt (z. B. einen Lehrgangsnachweis) mit dem aktiven Schlüssel; Prüfung wie beim Judopass-Code mit den Prüfdaten. */
export const signieren = (ctx, db, { inhalt, kek }) => aktiverSchluessel(ctx, db, kek).then((s) => ({ code: codeErzeugen(inhalt, s), kid: s.kid }));
