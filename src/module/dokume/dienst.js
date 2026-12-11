// DokuMe-Tor: Der Stammdaten-Server ist der einzige Teil des Verbunds, der mit DokuMe (DJB-Portal) spricht.
// Apps (Client-Credentials, Scope mitglieder:abgleich, Verein freigegeben) melden ihre Benutzer hier an und lassen einzelne,
// fest freigegebene DokuMe-Aufrufe ausführen (Prüfung anlegen, Prüflinge, Prüfer, Prüfersuche). Das DokuMe-Token lebt nur im
// Speicher dieses Prozesses (45 Min. ohne Nutzung, weg nach Neustart) und verlässt ihn nie; das Passwort wird nie gespeichert.
// Nie freigegeben: …/pay (Bestellen/Bezahlen bleibt ein Klick in DokuMe) und alles außerhalb der Liste unten.
// Inoffizielle Aufrufe der DokuMe-Weboberfläche – Entscheidung des Vereins 2026-12-03 (Kyu-Manager-Pro docs/PLAN-dokume-abgleich.md).
import { fehler } from '../../errors.js';
import * as daten from './daten.js';

export const DOKUME_API = 'https://api.dokume.net';
const WEB_CLIENT = 'ZG9rdW1lOmRva3VtZXBhc3N3b3Jk'; // Base64 der Client-Daten, eingebaut in der DokuMe-Weboberfläche
const DJB_ANBIETER = 48958; // Profil des DJB: das Guthaben des Vereins liegt „bei“ diesem Kunden
const DAUER_MS = 45 * 60 * 1000;
const SCOPE = 'mitglieder:abgleich';

/** Freigegebene Aufrufe (Methode + Pfad unter protected.php/) */
const FREI = [
  ['GET', /^general\/access\/info$/],
  ['GET', /^licensemanager\/reviews\/host\/exams$/],
  ['POST', /^licensemanager\/reviews\/host\/exams$/],
  ['GET', /^licensemanager\/reviews\/host\/exams\/\d+$/],
  ['DELETE', /^licensemanager\/reviews\/host\/exams\/\d+$/],
  ['POST', /^licensemanager\/reviews\/host\/exams\/\d+\/positions$/],
  ['POST', /^licensemanager\/reviews\/host\/exams\/\d+\/examiner$/],
  ['GET', /^djb\/judoportal\/search\/examiner\/\[[\d,]*\]$/],
];
export const freigegeben = (methode, pfad) => !/(^|\/)pay(\/|$)/.test(pfad) && FREI.some(([m, re]) => m === methode && re.test(pfad));

const text = (v) => (v == null ? '' : String(v).trim());
const verbindung = (cfg) => ({ f: cfg?.dokumeFetch || fetch, url: (cfg?.dokumeUrl || DOKUME_API).replace(/\/+$/, '') });

/* ---------- Sitzungen (nur im Speicher) ---------- */
const sitzungen = new Map(); // sitzung → { token, anwendung, verein_id, bis }
const jetztMs = (ctx) => ctx.jetzt.getTime();

/** Token der Sitzung oder 401 dokume_anmelden; nur für dieselbe App und denselben Verein (auch für den Import, siehe app.js) */
export function sitzungsToken(sitzung, anwendung, vereinId, jetzt) {
  const s = sitzungen.get(sitzung);
  if (!s || s.bis < jetzt) { sitzungen.delete(sitzung); throw fehler(401, 'DokuMe-Anmeldung abgelaufen, bitte neu anmelden', 'dokume_anmelden'); }
  if (s.anwendung !== anwendung || s.verein_id !== vereinId) throw fehler(403, 'Diese DokuMe-Sitzung gehört nicht zu dieser Anwendung', 'dokume_fremde_sitzung');
  s.bis = jetzt + DAUER_MS;
  return s.token;
}

/** App darf DokuMe für diesen Verein nutzen (Scope + Freigabe) */
function pruefeApp(ctx, vereinId) {
  if (!(ctx.rechte.app_scopes || []).includes(SCOPE)) throw fehler(403, 'Dafür fehlt die Berechtigung', 'scope_fehlt');
  if (!(ctx.rechte.anwendung_vereine || []).includes(vereinId)) throw fehler(403, 'Dieser Verein ist der Anwendung nicht freigegeben', 'verein_nicht_freigegeben');
}

/* ---------- DokuMe-Aufrufe ---------- */
async function antwort(res) {
  const j = await Promise.resolve(res.json()).catch(() => null);
  if (res.status === 401 || j?.MESSAGE === 'OAuth verification failed') throw fehler(401, 'DokuMe-Anmeldung abgelaufen, bitte neu anmelden', 'dokume_anmelden');
  if (!res.ok) throw fehler(502, `DokuMe antwortet mit Status ${res.status}`, 'dokume_fehler');
  if (j && j.SUCCESS === false) throw fehler(502, `DokuMe: ${typeof j.MESSAGE === 'string' ? j.MESSAGE : 'Fehler'}`, 'dokume_abgelehnt');
  return j ? j.MESSAGE ?? null : null;
}

async function senden(cfg, token, { methode = 'GET', pfad, abfrage, body, profil }) {
  const { f, url } = verbindung(cfg);
  const u = new URL(`${url}/${pfad}`);
  for (const [k, v] of Object.entries({ ...(abfrage || {}), include_data: 'true' })) u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  if (profil) headers['X-DOKUME-PROFILEID'] = String(profil);
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try { res = await f(u.toString(), { method: methode, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }); }
  catch (e) { throw fehler(502, `DokuMe nicht erreichbar (${e.message})`, 'dokume_fehler'); }
  return antwort(res);
}

async function einloggen(cfg, benutzer, passwort) {
  const { f, url } = verbindung(cfg);
  let res;
  try {
    res = await f(`${url}/functions.php/oauth2/login`, {
      method: 'POST', headers: { authorization: `Basic ${WEB_CLIENT}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: benutzer, password: passwort, grant_type: 'password', LANG: 'de' }).toString(),
    });
  } catch (e) { throw fehler(502, `DokuMe nicht erreichbar (${e.message})`, 'dokume_fehler'); }
  const j = await Promise.resolve(res.json()).catch(() => null);
  if (!res.ok || !j?.access_token) throw fehler(401, 'DokuMe-Anmeldung fehlgeschlagen (Benutzer oder Passwort falsch?)', 'dokume_login');
  return j.access_token;
}

/** Vereine des DokuMe-Kontos mit Prüfungsverwaltung → [{ profil, name }] */
async function vereineVon(cfg, token) {
  const roh = await senden(cfg, token, { pfad: 'functions.php/groups' });
  const out = [];
  for (const g of Array.isArray(roh) ? roh : Object.values(roh || {})) {
    const id = Number(typeof g.USERINTERFACE_ID === 'object' ? g.USERINTERFACE_ID?.ID : g.USERINTERFACE_ID);
    if (!id || out.some((v) => v.profil === id)) continue;
    const info = await senden(cfg, token, { pfad: 'protected.php/general/access/info', profil: id }).catch(() => null);
    if (!(info?.APPS || []).some((a) => a.LINK === 'licenses_reviews')) continue;
    out.push({ profil: id, name: text(g.NAME) || text(info?.NAME) || `Verein ${id}` });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/* ---------- Dienste (Routen /v2/dokume/…) ---------- */
export async function anmelden(ctx, _db, { verein_id, benutzer, passwort, cfg }) {
  pruefeApp(ctx, verein_id);
  const token = await einloggen(cfg, benutzer.trim(), passwort);
  const sitzung = crypto.randomUUID();
  sitzungen.set(sitzung, { token, anwendung: ctx.anwendung, verein_id, bis: jetztMs(ctx) + DAUER_MS });
  return { sitzung };
}

export async function vereine(ctx, _db, { verein_id, sitzung, cfg }) {
  pruefeApp(ctx, verein_id);
  return { vereine: await vereineVon(cfg, sitzungsToken(sitzung, ctx.anwendung, verein_id, jetztMs(ctx))) };
}

export async function aufruf(ctx, _db, { verein_id, sitzung, profil, methode, pfad, abfrage, body, cfg }) {
  pruefeApp(ctx, verein_id);
  if (!freigegeben(methode, pfad)) throw fehler(403, 'Dieser DokuMe-Aufruf ist nicht freigegeben', 'dokume_nicht_freigegeben');
  const token = sitzungsToken(sitzung, ctx.anwendung, verein_id, jetztMs(ctx));
  try { return { ergebnis: await senden(cfg, token, { methode, pfad: `protected.php/${pfad}`, abfrage, body, profil }) }; }
  catch (e) { if (e.code === 'dokume_anmelden') sitzungen.delete(sitzung); throw e; }
}

export async function abmelden(ctx, _db, { verein_id, sitzung }) {
  pruefeApp(ctx, verein_id);
  sitzungen.delete(sitzung);
  return { abgemeldet: true };
}

/** Guthaben des Vereins aus dem letzten DokuMe-Import (alle Arten); jede App wählt selbst, was sie braucht */
export async function guthaben(ctx, db, { verein_id }) {
  if (!(ctx.rechte.anwendung_vereine || []).includes(verein_id)) throw fehler(403, 'Dieser Verein ist der Anwendung nicht freigegeben', 'verein_nicht_freigegeben');
  if (!(ctx.rechte.app_scopes || []).includes('vereine:lesen')) throw fehler(403, 'Dafür fehlt die Berechtigung', 'scope_fehlt');
  const zeilen = await daten.guthabenLesen(db, verein_id);
  return { stand_am: zeilen.reduce((a, z) => (!a || z.stand_am > a ? z.stand_am : a), null), guthaben: zeilen };
}

/**
 * Guthaben aus DokuMe lesen (Menü „Guthaben“: Kyumarken, 8.-Kyu-Marken, Beitragsmarken je Jahr …) und vollständig ersetzen.
 * Aufgerufen vom DokuMe-Import (routes/mitglieder.js über app.dokume) → Anzahl Arten. zusatz = Jahr/Beschreibung, falls DokuMe eines liefert.
 */
export async function guthabenAktualisieren(db, { verein_id, token, profil, cfg, jetzt }) {
  const liste = await senden(cfg, token, { pfad: `protected.php/billing/finance/customer/balance/at/${DJB_ANBIETER}`, profil });
  return guthabenSpeichern(db, { verein_id, liste, jetzt });
}

/** Guthaben-Liste aus DokuMe (Rohform von …/balance/at/48958, auch von der Browser-Erweiterung geliefert) speichern → Anzahl Arten */
export async function guthabenSpeichern(db, { verein_id, liste, jetzt }) {
  const out = new Map();
  for (const b of Array.isArray(liste) ? liste : Object.values(liste || {})) {
    const p = b && typeof b.PRODUCT_ID === 'object' ? b.PRODUCT_ID : {};
    const name = text(p.NAME) || text(b?.NAME);
    if (!name) continue;
    const produkt = text(p.ID) || text(typeof b?.PRODUCT_ID !== 'object' ? b?.PRODUCT_ID : '') || null;
    // Feldname des Jahres ist nicht dokumentiert → bekannte Kandidaten; Rohdaten bleiben gespeichert
    const zusatz = [b.YEAR, b.VALID_YEAR, p.YEAR, p.VALID_YEAR, b.DESCRIPTION, p.DESCRIPTION, b.SUBTITLE, p.SUBTITLE].map(text).find((x) => x && x !== name) || null;
    const schluessel = `${produkt || name}${zusatz ? `|${zusatz}` : ''}`;
    const alt = out.get(schluessel);
    out.set(schluessel, { schluessel, produkt_id: produkt, name, zusatz, menge: (alt ? alt.menge : 0) + (Number(b.BALANCE) || 0), roh: alt ? [].concat(alt.roh, b) : b });
  }
  await daten.guthabenErsetzen(db, verein_id, [...out.values()], jetzt);
  return out.size;
}

/* ---------- Prüfungen (Menü „Prüfungen“ in DokuMe) ---------- */
const PRUEFUNGEN = 'protected.php/licensemanager/reviews/host/exams';
const ABGESCHLOSSEN = 4; // DokuMe STATUS
const BEZAHLT = 4; // DokuMe PAYMENT_STATUS
/** DokuMe-Lizenzart der Kyu-Prüfung (LICENSE_TYPE_ID) → Ziel-Kyu */
const LIZENZ_KYU = { 56: 8, 62: 7, 63: 6, 64: 5, 65: 4, 66: 3, 67: 2, 68: 1 };
const zeit = (v) => (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(text(v)) ? text(v).replace(' ', 'T').slice(0, 19) : null);
const kopf = (e) => ({
  dokume_pruefung_nr: text(e.ID), pruefung_am: zeit(e.REVIEW_DATE), ort: text(e.LOCATION) || null,
  abgeschlossen: Number(e.STATUS) === ABGESCHLOSSEN, bezahlt: Number(e.PAYMENT_STATUS) === BEZAHLT,
  pruefer_dokume_nr: text(typeof e.EXAMINER_ID === 'object' ? e.EXAMINER_ID?.ID : e.EXAMINER_ID) || null, in_dokume_geaendert_am: zeit(e.LAST_UPDATE),
  roh: Object.fromEntries(Object.entries(e).filter(([k]) => k !== 'LICENSE_REVIEW_EVENT_PARTICIPATION')),
});
const prueflingeVon = (e) => (Array.isArray(e?.LICENSE_REVIEW_EVENT_PARTICIPATION) ? e.LICENSE_REVIEW_EVENT_PARTICIPATION : Object.values(e?.LICENSE_REVIEW_EVENT_PARTICIPATION || {}))
  .map((t) => ({ djb_id: text(t.MEMBER_ID), name: text(t.NAME) || null, ziel_kyu: LIZENZ_KYU[Number(t.LICENSE_TYPE_ID)] ?? null, bestanden: t.PASSED == null ? null : String(t.PASSED) === '1' }))
  .filter((t) => t.djb_id);

/**
 * Prüfungen des Vereins aus DokuMe lesen und speichern (beim DokuMe-Import, wie das Guthaben). Prüflinge nur für neue oder in DokuMe
 * geänderte Prüfungen (ein Aufruf je Prüfung). → { pruefungen, gelesen }
 */
export async function pruefungenAktualisieren(db, { verein_id, token, profil, cfg, jetzt }) {
  const roh = await senden(cfg, token, { pfad: PRUEFUNGEN, profil });
  const liste = (Array.isArray(roh) ? roh : Object.values(roh || {})).filter((e) => text(e?.ID));
  const stand = await daten.pruefungenStand(db, verein_id);
  let gelesen = 0;
  for (const e of liste) {
    const k = kopf(e);
    const alt = stand.get(k.dokume_pruefung_nr);
    const neuLesen = !alt || !k.in_dokume_geaendert_am || new Date(alt).getTime() !== new Date(k.in_dokume_geaendert_am).getTime();
    const prueflinge = neuLesen ? prueflingeVon(await senden(cfg, token, { pfad: `${PRUEFUNGEN}/${k.dokume_pruefung_nr}`, profil })) : null;
    if (neuLesen) gelesen++;
    await daten.pruefungSchreiben(db, verein_id, k, prueflinge, jetzt);
  }
  await daten.pruefungenAusserDiesen(db, verein_id, liste.map((e) => text(e.ID)));
  return { pruefungen: liste.length, gelesen };
}

/** Prüfungen mit Prüflingen, von der Browser-Erweiterung geliefert (Rohform von …/exams/{id}) → Anzahl */
export async function pruefungenSpeichern(db, { verein_id, liste, jetzt }) {
  const l = (Array.isArray(liste) ? liste : Object.values(liste || {})).filter((e) => text(e?.ID));
  for (const e of l) await daten.pruefungSchreiben(db, verein_id, kopf(e), prueflingeVon(e), jetzt);
  await daten.pruefungenAusserDiesen(db, verein_id, l.map((e) => text(e.ID)));
  return { pruefungen: l.length, gelesen: l.length };
}

/** Prüfungen mit Prüflingen und „mit Gürtel“ (vom Kyu-Manager) für eine App mit freigegebenem Verein */
export async function pruefungen(ctx, db, { verein_id }) {
  if (!(ctx.rechte.anwendung_vereine || []).includes(verein_id)) throw fehler(403, 'Dieser Verein ist der Anwendung nicht freigegeben', 'verein_nicht_freigegeben');
  if (!(ctx.rechte.app_scopes || []).includes('vereine:lesen')) throw fehler(403, 'Dafür fehlt die Berechtigung', 'scope_fehlt');
  return { pruefungen: await daten.pruefungenLesen(db, verein_id) };
}

/** „Mit Gürtel“ je Prüfling einer DokuMe-Prüfung melden (Kyu-Manager; dieselbe Freigabe wie das DokuMe-Tor) */
export async function guertelMelden(ctx, db, { verein_id, dokume_pruefung_nr, prueflinge }) {
  pruefeApp(ctx, verein_id);
  await daten.guertelSchreiben(db, verein_id, dokume_pruefung_nr, prueflinge, ctx.anwendung, ctx.jetzt);
  return { gemeldet: prueflinge.length };
}
