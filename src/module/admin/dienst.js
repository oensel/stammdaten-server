// Super-Admin-Konsole des ganzen Verbunds: orchestriert die Dienste der Fachmodule; eigene Tabelle nur für die Lebenszeichen der Hintergrunddienste.
import { inTransaktion } from '../../db.js';
import { fehler, konfliktFehler, nichtGefundenFehler, ungueltigFehler } from '../../errors.js';
import { sha256 } from '../../passwords.js';
import * as audit from '../audit/dienst.js';
import * as finanzen from '../finanzen/dienst.js';
import * as organisation from '../organisation/dienst.js';
import * as personen from '../personen/dienst.js';
import { adminKatalogLesen, adminRechteVon, adminRechtEntziehen, adminRechtVergeben, konsolenCtx } from '../rechte/dienst.js';
import * as zugang from '../zugang/dienst.js';
import { art as artLesen, ARTEN, felderPruefen } from './arten.js';
import * as daten from './daten.js';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const abschnitt = ({ suche = null, seite = 1, groesse = 50 } = {}) => ({ suche: suche?.trim() || null, limit: groesse, offset: (seite - 1) * groesse });
const verlangeGrund = (grund) => { if (!grund?.trim()) throw ungueltigFehler('Der Grund fehlt'); };
const liste = (eintraege, gesamt) => ({ eintraege, gesamt });

// ---- Übersicht ----
export async function uebersicht(ctx, db) {
  const k = konsolenCtx(ctx);
  const [vereine, benutzer, p, offen, apps] = await Promise.all([
    organisation.adminVereineZaehlen(k, db), zugang.adminZaehlen(k, db), personen.adminPersonenZaehlen(k, db), finanzen.adminOffeneForderungen(k, db), zugang.anwendungenLesen(k, db),
  ]);
  return {
    vereine, benutzer: benutzer.benutzer, personen: p.personen, offeneForderungen: { anzahl: offen.anzahl, summe_cent: offen.summe_cent },
    anwendungen: apps.anwendungen.map((a) => ({ schluessel: a.schluessel, name: a.name, aktiv: a.aktiv })),
    // abgleich_fehler_24h: der Abgleich führt noch kein Fehlerprotokoll
    aufgaben: { einladungen_offen: benutzer.einladungen_offen, dubletten: p.dubletten, abgleich_fehler_24h: null },
  };
}

// ---- Vereine ----
async function vereinsSicht(k, db, eintraege) {
  const ids = eintraege.map((v) => v.id);
  const [mitglieder, apps, admins] = await Promise.all([
    personen.adminMitgliederJeVerein(k, db, { verein_ids: ids }), zugang.adminAnwendungenJeVerein(k, db, { verein_ids: ids }), zugang.adminAdminsJeVerein(k, db, { verein_ids: ids }),
  ]);
  return eintraege.map((v) => ({
    id: v.id, name: v.name, kurzname: v.kurzname, vereinsnummer: v.vereinsnummer, ort: v.ort, verband_id: v.verband_id, verband_pfad: v.verband_pfad, aufgeloest_am: v.aufgeloest_am,
    registrierung_status: v.registrierung_status, mitglieder: mitglieder.get(v.id) ?? 0,
    anwendungen: apps.filter((a) => a.verein_id === v.id).map((a) => a.schluessel), admins: admins.filter((a) => a.verein_id === v.id).length,
  }));
}
export async function vereineLesen(ctx, db, q) {
  const k = konsolenCtx(ctx);
  const { eintraege, gesamt } = await organisation.adminVereineLesen(k, db, abschnitt(q));
  return liste(await vereinsSicht(k, db, eintraege), gesamt);
}
export async function vereinLesen(ctx, db, { id }) {
  const k = konsolenCtx(ctx);
  const v = (await organisation.adminVereineLesen(k, db, { ids: [id], limit: 1 })).eintraege[0];
  if (!v) throw nichtGefundenFehler();
  const [sicht] = await vereinsSicht(k, db, [v]);
  const alle = (await zugang.anwendungenLesen(k, db)).anwendungen;
  return {
    ...sicht, aenderungs_nr: v.aenderungs_nr,
    anwendungen_alle: alle.map((a) => ({ schluessel: a.schluessel, name: a.name, aktiv: a.aktiv, registriert: sicht.anwendungen.includes(a.schluessel) })),
    admin_liste: await zugang.adminAdminsJeVerein(k, db, { verein_ids: [id] }),
  };
}
async function anwendungSetzen(ctx, db, { id, schluessel, registrieren }) {
  const k = konsolenCtx(ctx);
  if (!(await organisation.adminVereineLesen(k, db, { ids: [id], limit: 1 })).eintraege.length) throw nichtGefundenFehler();
  const r = await zugang.freigabeSetzen(k, db, { schluessel, verein_id: id, freigeben: registrieren });
  return { verein_id: id, anwendung: r.anwendung, registriert: r.freigegeben };
}
export const anwendungRegistrieren = (ctx, db, a) => anwendungSetzen(ctx, db, { ...a, registrieren: true });
export const anwendungAbmelden = (ctx, db, a) => anwendungSetzen(ctx, db, { ...a, registrieren: false });

// ---- Benutzer und Rechte ----
async function benutzerSicht(ctx, k, db, eintraege) {
  const rechte = await adminRechteVon(k, db, { benutzer_ids: eintraege.map((b) => b.id) });
  const vereinIds = [...new Set(eintraege.flatMap((b) => b.zugehoerigkeiten.map((z) => z.verein_id)))];
  const verbandIds = [...new Set([...rechte.values()].flatMap((r) => r.verbaende.map((x) => x.verband_id)))];
  const vereine = new Map((vereinIds.length ? (await organisation.adminVereineLesen(k, db, { ids: vereinIds, limit: vereinIds.length })).eintraege : []).map((v) => [v.id, v.name]));
  const verbaende = new Map((verbandIds.length ? (await organisation.adminVerbaendeLesen(k, db, { ids: verbandIds, limit: verbandIds.length })).eintraege : []).map((v) => [v.id, v.name]));
  return eintraege.map((b) => {
    const r = rechte.get(b.id);
    return {
      id: b.id, name: b.name, benutzername: b.benutzername, email: b.email, aktiv: b.aktiv,
      kontexte: [
        ...b.zugehoerigkeiten.map((z) => ({ art: 'verein', id: z.verein_id, name: vereine.get(z.verein_id) ?? null, rolle: z.rolle, rechte: r.vereine.get(z.verein_id) ?? [] })),
        ...r.verbaende.map((x) => ({ art: 'verband', id: x.verband_id, name: verbaende.get(x.verband_id) ?? null, rolle: x.rolle, rechte: [] })),
      ],
      zwei_faktor: b.zwei_faktor, zuletzt_angemeldet: b.zuletzt_angemeldet, super_admin: b.super_admin,
    };
  });
}
export async function benutzerLesen(ctx, db, q) {
  const k = konsolenCtx(ctx);
  const { eintraege, gesamt } = await zugang.adminBenutzerLesen(k, db, abschnitt(q));
  return liste(await benutzerSicht(ctx, k, db, eintraege), gesamt);
}
async function einBenutzer(ctx, k, db, id) {
  const { eintraege } = await zugang.adminBenutzerLesen(k, db, { ids: [id], limit: 1 });
  if (!eintraege.length) throw nichtGefundenFehler('Benutzer nicht gefunden');
  return (await benutzerSicht(ctx, k, db, eintraege))[0];
}
export async function benutzerEinzeln(ctx, db, { id }) {
  return einBenutzer(ctx, konsolenCtx(ctx), db, id);
}
export const rechteKatalog = (ctx, db) => adminKatalogLesen(ctx, db);
export async function rechtVergeben(ctx, db, { benutzer_id, schluessel, kontext, grund, gueltig_von, gueltig_bis }) {
  await einBenutzer(ctx, konsolenCtx(ctx), db, benutzer_id);
  await adminRechtVergeben(ctx, db, { benutzer_id, kontext, schluessel, grund, gueltig_von, gueltig_bis });
  return einBenutzer(ctx, konsolenCtx(ctx), db, benutzer_id);
}
export async function rechtEntziehen(ctx, db, { benutzer_id, schluessel, kontext, grund }) {
  await einBenutzer(ctx, konsolenCtx(ctx), db, benutzer_id);
  await adminRechtEntziehen(ctx, db, { benutzer_id, kontext, schluessel, grund });
  return einBenutzer(ctx, konsolenCtx(ctx), db, benutzer_id);
}

// ---- Super-Admins ----
export async function superAdminsLesen(ctx, db) {
  const k = konsolenCtx(ctx);
  const { eintraege } = await zugang.superAdminsLesen(k, db);
  const eintrag = [];
  for (const b of eintraege) {
    // seit: letzte Ernennung im Audit, sonst die Anlage des Kontos (der erste Super-Admin entsteht direkt in der Datenbank)
    const e = (await audit.lesen(k, db, { aktion: 'super_admin_ernannt', objekt_id: b.id, limit: 1 })).eintraege[0];
    eintrag.push({ benutzer_id: b.id, id: b.id, name: b.name, email: b.email, seit: e?.zeitpunkt ?? b.erstellt_am, zwei_faktor: b.zwei_faktor, zuletzt_angemeldet: b.zuletzt_angemeldet });
  }
  return liste(eintrag, eintrag.length);
}
export async function superAdminErnennen(ctx, db, { benutzer_id, grund, cfg, admin }) {
  const k = konsolenCtx(ctx);
  verlangeGrund(grund);
  const ich = (await zugang.adminBenutzerLesen(k, db, { ids: [ctx.benutzer.id], limit: 1 })).eintraege[0];
  // Wer einen zweiten Faktor hat (oder ihn braucht), ernennt nur in einer Sitzung, die ihn durchlaufen hat
  if ((cfg.zweiFaktorPflicht || ich?.zwei_faktor) && !await admin.sitzungHatMfa(db, { benutzerId: ctx.benutzer.id, sid: ctx.benutzer.sid })) {
    throw fehler(403, 'Bitte mit zweitem Faktor neu anmelden', 'zweiter_faktor_noetig');
  }
  await zugang.superAdminErnennen(ctx, db, { benutzer_id, grund });
  return { benutzer_id, super_admin: true };
}
export async function superAdminEntziehen(ctx, db, { benutzer_id, grund }) {
  verlangeGrund(grund);
  await zugang.superAdminEntziehen(ctx, db, { benutzer_id, grund });
  return { benutzer_id, super_admin: false };
}

// ---- Abrechnung: je Verein, Monat und registrierter Anwendung der dort gültige Preis aus der Bepreisung ----
/** Anwendungen ohne Bepreisung: die Konsole selbst und das Portal */
export const NICHT_BEPREIST = ['stammdaten-konsole', 'hajime-portal'];
/** Ohne Monatspreis: die nicht bepreisten und die Anwendungen für alle (fuer_alle, Turniere & Events: Kosten je Turnier) */
const ohneMonatspreis = (a) => NICHT_BEPREIST.includes(a.schluessel) || a.fuer_alle;
const MONAT = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Feste, aus Verein und Monat abgeleitete Bezugs-ID: derselbe Lauf trifft dieselbe Forderung. */
const bezugVon = (vereinId, monat) => { const h = sha256(`plattformnutzung:${vereinId}:${monat}`); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
async function abrechnungsplan(k, db, { monat }) {
  if (!MONAT.test(monat ?? '')) throw ungueltigFehler('Monat muss JJJJ-MM sein');
  const [preise, apps] = await Promise.all([finanzen.adminAnwendungspreiseZum(k, db, { datum: `${monat}-01` }), zugang.anwendungenLesen(k, db)]);
  const ohne = new Set(apps.anwendungen.filter(ohneMonatspreis).map((a) => a.schluessel));
  const regs = (await zugang.adminAnwendungenJeVerein(k, db, { verein_ids: null })).filter((r) => !ohne.has(r.schluessel) && preise[r.schluessel] != null);
  const ids = [...new Set(regs.map((r) => r.verein_id))];
  const vereine = ids.length ? (await organisation.adminVereineLesen(k, db, { ids, limit: ids.length })).eintraege.filter((v) => !v.aufgeloest_am) : [];
  return vereine.map((v) => {
    const positionen = regs.filter((r) => r.verein_id === v.id).map((r) => ({ anwendung: r.schluessel, betrag_cent: preise[r.schluessel] }));
    return { verein_id: v.id, name: v.name, positionen, summe_cent: positionen.reduce((s, p) => s + p.betrag_cent, 0) };
  });
}
export async function abrechnungVorschau(ctx, db, { monat }) {
  const k = konsolenCtx(ctx);
  const plan = await abrechnungsplan(k, db, { monat });
  return { monat, eintraege: plan, gesamt: plan.length, summe_cent: plan.reduce((s, v) => s + v.summe_cent, 0) };
}
export async function abrechnungLauf(ctx, db, { monat, grund }) {
  const k = konsolenCtx(ctx);
  verlangeGrund(grund);
  const plan = await abrechnungsplan(k, db, { monat });
  const empfaenger = await organisation.adminWurzelverband(k, db);
  if (plan.length && !empfaenger) throw konfliktFehler('Es gibt keinen Dachverband als Empfänger', 'kein_dachverband');
  return inTransaktion(db, async (c) => {
    let erzeugt = 0; let vorhanden = 0;
    for (const v of plan) {
      const bezug_id = bezugVon(v.verein_id, monat);
      for (const p of v.positionen) {
        if ((await finanzen.forderungenVon(k, c, { bezug_art: 'plattform_monat', bezug_id })).some((f) => f.modul === p.anwendung)) { vorhanden++; continue; }
        const f = await finanzen.forderungErzeugen(k, c, {
          art: 'plattformnutzung', bezug_art: 'plattform_monat', bezug_id, zahler: { art: 'verein', id: v.verein_id }, verein_id: v.verein_id, datum: `${monat}-01`,
          modul: p.anwendung, betrag_cent: p.betrag_cent, veranstalter: { art: 'verband', id: empfaenger.id },
        });
        if (f) erzeugt++;
      }
    }
    const summe_cent = plan.reduce((s, v) => s + v.summe_cent, 0);
    await audit.schreiben(ctx, c, { aktion: 'plattform_abrechnung_gelaufen', objekt_art: 'abrechnung', neu: { monat, erzeugt, vorhanden, summe_cent }, grund });
    return { monat, erzeugt, vorhanden, vereine: plan.length, summe_cent };
  });
}

// ---- Turniere & Events: Preise je Stufe (Kosten je Turnier) ----
export async function turnierpreiseLesen(ctx, db) {
  const k = konsolenCtx(ctx);
  return { stufen: finanzen.TURNIER_STUFEN, eintraege: await finanzen.adminTurnierpreise(k, db) };
}
export async function turnierpreisSetzen(ctx, db, { grund, ...preis }) {
  const k = konsolenCtx(ctx);
  verlangeGrund(grund);
  return inTransaktion(db, async (c) => {
    const { alt, neu } = await finanzen.adminTurnierpreisSetzen(k, c, preis);
    await audit.schreiben(ctx, c, { aktion: 'turnierpreis_gesetzt', objekt_art: 'turnierpreis', objekt_id: neu.id, alt, neu, grund });
    return neu;
  });
}
export async function turnierpreisLoeschen(ctx, db, { id, grund }) {
  const k = konsolenCtx(ctx);
  verlangeGrund(grund);
  return inTransaktion(db, async (c) => {
    const alt = await finanzen.adminTurnierpreisLoeschen(k, c, { id });
    await audit.schreiben(ctx, c, { aktion: 'turnierpreis_geloescht', objekt_art: 'turnierpreis', objekt_id: id, alt, grund });
    return { geloescht: true };
  });
}

// ---- Systemstatus ----
/** Lebenszeichen eines Hintergrunddienstes (Worker), nach jeder Runde mit System-ctx. */
export const lebenszeichenSetzen = (ctx, db, { dienst, details = {} }) => daten.lebenszeichenSetzen(db, { dienst, jetzt: ctx.jetzt, details });
async function anwendungPruefen(a) {
  try {
    const r = await fetch(a.url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(2500) });
    return { schluessel: a.schluessel, name: a.name, url: a.url, status: r.status < 500 ? 'ok' : 'gestoert', http: r.status };
  } catch (e) {
    return { schluessel: a.schluessel, name: a.name, url: a.url, status: 'gestoert', fehler: e.name === 'TimeoutError' ? 'Zeitüberschreitung' : 'nicht erreichbar' };
  }
}
/** Status von Datenbank, API, Worker und den Backends der Fachanwendungen (die Konsole selbst und Ausgeblendetes nicht). */
export async function systemStatus(ctx, db, { cfg }) {
  const k = konsolenCtx(ctx);
  let datenbank;
  try { datenbank = { status: 'ok', ...(await daten.datenbankKennzahlen(db)) }; datenbank.groesse_bytes = Number(datenbank.groesse_bytes); } catch { datenbank = { status: 'gestoert', fehler: 'nicht erreichbar' }; }
  const api = { status: 'ok', laufzeit_s: Math.round(process.uptime()), node: process.version, speicher_mb: Math.round(process.memoryUsage().rss / 1048576) };
  const grenze = 3 * (cfg?.workerIntervallSek ?? 30);
  const zeichen = datenbank.status === 'ok' ? await daten.lebenszeichenLesen(db, ctx.jetzt) : [];
  const w = zeichen.find((z) => z.dienst === 'worker');
  const worker = !w ? { status: 'unbekannt', hinweis: 'Noch kein Lebenszeichen' }
    : { status: w.alter_s <= grenze ? 'ok' : 'gestoert', zuletzt: w.zuletzt, alter_s: w.alter_s, ...w.details };
  const apps = datenbank.status === 'ok' ? (await zugang.anwendungenLesen(k, db)).anwendungen.filter((a) => a.aktiv && a.url && !NICHT_BEPREIST.includes(a.schluessel)) : [];
  return { geprueft_am: ctx.jetzt, datenbank, api, worker, anwendungen: await Promise.all(apps.map(anwendungPruefen)) };
}

// ---- Bepreisung je Anwendung ----
export async function preiseLesen(ctx, db) {
  const k = konsolenCtx(ctx);
  const [apps, preise] = await Promise.all([zugang.anwendungenLesen(k, db), finanzen.adminAnwendungspreise(k, db)]);
  const bepreisbar = apps.anwendungen.filter((a) => !ohneMonatspreis(a));
  const schluessel = new Set(bepreisbar.map((a) => a.schluessel));
  return { anwendungen: bepreisbar.map((a) => ({ schluessel: a.schluessel, name: a.name })), eintraege: preise.filter((p) => schluessel.has(p.anwendung)) };
}
export async function preisSetzen(ctx, db, { anwendung, preis_cent, gueltig_ab, grund }) {
  const k = konsolenCtx(ctx);
  verlangeGrund(grund);
  const apps = (await zugang.anwendungenLesen(k, db)).anwendungen;
  const app = apps.find((a) => a.schluessel === anwendung);
  if (!app || ohneMonatspreis(app)) throw ungueltigFehler('Für diese Anwendung gibt es keine Bepreisung', 'nicht_bepreisbar');
  return inTransaktion(db, async (c) => {
    const { alt, neu } = await finanzen.adminAnwendungspreisSetzen(k, c, { anwendung, preis_cent, gueltig_ab });
    await audit.schreiben(ctx, c, { aktion: 'anwendungspreis_gesetzt', objekt_art: 'anwendungspreis', objekt_id: neu.id, alt, neu, grund });
    return neu;
  });
}
export async function preisLoeschen(ctx, db, { id, grund }) {
  const k = konsolenCtx(ctx);
  verlangeGrund(grund);
  return inTransaktion(db, async (c) => {
    const alt = await finanzen.adminAnwendungspreisLoeschen(k, c, { id });
    await audit.schreiben(ctx, c, { aktion: 'anwendungspreis_geloescht', objekt_art: 'anwendungspreis', objekt_id: id, alt, grund });
    return { geloescht: true };
  });
}

// ---- Stammdaten ----
export function stammdatenTabellen(ctx) {
  konsolenCtx(ctx);
  const eintraege = Object.entries(ARTEN).map(([schluessel, a]) => ({ art: schluessel, name: a.name, felder: a.felder, schreibgeschuetzt: !!a.quelle, ...(a.hinweis ? { hinweis: a.hinweis } : {}) }));
  return liste(eintraege, eintraege.length);
}
export async function stammdatenListe(ctx, db, { art, verein_id, ...q }) {
  const k = konsolenCtx(ctx);
  const { eintraege, gesamt } = await artLesen(art).lesen(k, db, { ...abschnitt(q), ...(verein_id ? { verein_id } : {}) });
  return liste(eintraege, gesamt);
}
async function objekt(k, db, a, id) {
  const o = (await a.lesen(k, db, { ids: [id], limit: 1 })).eintraege[0];
  if (!o) throw nichtGefundenFehler();
  return o;
}
export async function stammdatenLesen(ctx, db, { art, id }) {
  const k = konsolenCtx(ctx);
  return objekt(k, db, artLesen(art), id);
}
const geaendert = (o, felder) => Object.fromEntries(Object.keys(felder).map((n) => [n, o[n] ?? null]));
export async function stammdatenAendern(ctx, db, { art, id, version, felder, grund }) {
  const k = konsolenCtx(ctx);
  const a = artLesen(art);
  if (a.quelle === 'dokume') throw konfliktFehler(`${a.name}: ${a.hinweis}`, 'quelle_dokume');
  verlangeGrund(grund);
  felderPruefen(a, felder);
  return inTransaktion(db, async (c) => {
    const alt = await objekt(k, c, a, id);
    await a.aendern(k, c, { id, version, felder });
    const neu = await objekt(k, c, a, id);
    await audit.schreiben(ctx, c, { aktion: 'stammdaten_geaendert', objekt_art: a.objektArt, objekt_id: id, alt: geaendert(alt, felder), neu: geaendert(neu, felder), grund });
    return neu;
  });
}
const namenVon = (k, db, ids) => zugang.adminBenutzerNamen(k, db, { ids: [...new Set(ids.filter((x) => x && UUID.test(x)))] });
export async function stammdatenHistorie(ctx, db, { art, id, seite = 1, groesse = 100 }) {
  const k = konsolenCtx(ctx);
  await objekt(k, db, artLesen(art), id);
  // Eine Änderung schreibt zwei Einträge in derselben Transaktion (gleicher ctx.jetzt und Akteur): stammdaten_geaendert (Grund) und den des Fachmoduls (NFR-18).
  // Die Historie führt sie zu einem Eintrag zusammen: der Fachmodul-Eintrag bleibt, der Grund kommt aus stammdaten_geaendert. Daher erst alles holen, dann in Seiten schneiden.
  const alle = (await audit.lesen(k, db, { objekt_id: id, limit: 5000, offset: 0 })).eintraege;
  const fach = new Map();
  for (const e of alle) if (e.aktion !== 'stammdaten_geaendert') fach.set(`${+new Date(e.zeitpunkt)}|${e.akteur}`, e);
  const gemerged = alle.filter((e) => {
    const f = e.aktion === 'stammdaten_geaendert' && fach.get(`${+new Date(e.zeitpunkt)}|${e.akteur}`);
    if (!f) return true;
    f.grund ??= e.grund;
    return false;
  });
  const gesamt = gemerged.length;
  const eintraege = gemerged.slice((seite - 1) * groesse, seite * groesse);
  const namen = await namenVon(k, db, eintraege.flatMap((e) => [e.akteur, e.vertreten_durch]));
  return liste(eintraege.map((e) => ({
    zeitpunkt: e.zeitpunkt, akteur: namen.get(e.akteur) ?? e.akteur, grund: e.grund, aktion: e.aktion, alt: e.alt, neu: e.neu, vertreten_durch: e.vertreten_durch ? (namen.get(e.vertreten_durch) ?? e.vertreten_durch) : null,
  })), gesamt);
}

// ---- Audit ----
const zeit = (w, name) => { if (w && Number.isNaN(Date.parse(w))) throw ungueltigFehler(`${name} ist kein Zeitpunkt`); return w || null; };
export async function auditLesen(ctx, db, { akteur = null, aktion = null, von = null, bis = null, objekt_id = null, seite = 1, groesse = 50 }) {
  const k = konsolenCtx(ctx);
  let akteurId = akteur?.trim() || null;
  if (akteurId && !UUID.test(akteurId) && !akteurId.startsWith('system:')) {
    // Name oder Benutzername: auf das erste passende Konto auflösen
    akteurId = (await zugang.adminBenutzerLesen(k, db, { suche: akteurId, limit: 1 })).eintraege[0]?.id ?? '00000000-0000-0000-0000-000000000000';
  }
  const { eintraege, gesamt } = await audit.lesen(k, db, { akteur: akteurId, aktion: aktion || null, von: zeit(von, 'von'), bis: zeit(bis, 'bis'), objekt_id, ...abschnitt({ seite, groesse }) });
  const namen = await namenVon(k, db, eintraege.flatMap((e) => [e.akteur, e.vertreten_durch]));
  return liste(eintraege.map((e) => ({
    id: e.id, zeitpunkt: e.zeitpunkt, akteur: namen.get(e.akteur) ?? e.akteur, akteur_id: e.akteur, aktion: e.aktion, ziel: `${e.objekt_art}${e.objekt_id ? ` ${e.objekt_id}` : ''}`,
    objekt_art: e.objekt_art, objekt_id: e.objekt_id, grund: e.grund, anwendung: e.anwendung, alt: e.alt, neu: e.neu,
    vertreten_durch: e.vertreten_durch ? (namen.get(e.vertreten_durch) ?? e.vertreten_durch) : null,
  })), gesamt);
}

// ---- Ansicht als Benutzer (RFC 8693) ----
export async function ansichtAls(ctx, db, { benutzer_id, anwendung, grund, admin }) {
  const k = konsolenCtx(ctx);
  verlangeGrund(grund);
  await zugang.ansichtZielPruefen(k, db, { benutzer_id });
  const app = await zugang.anwendungsAdresse(k, db, { schluessel: anwendung });
  if (!app || !app.aktiv) throw nichtGefundenFehler('Anwendung nicht gefunden');
  const t = await admin.ansichtAls(db, { benutzerId: benutzer_id, adminId: ctx.benutzer.id, anwendung });
  const gueltig_bis = new Date(t.exp * 1000).toISOString();
  await inTransaktion(db, (c) => audit.schreiben(ctx, c, { aktion: 'ansicht_als_gestartet', objekt_art: 'benutzer', objekt_id: benutzer_id, neu: { anwendung, gueltig_bis }, grund }));
  return { zugangs_token: t.token, gueltig_bis, start_url: t.url ?? null };
}
