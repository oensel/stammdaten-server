import { inTransaktion } from '../../db.js';
import { ungueltigFehler, konfliktFehler, verbotenFehler, fehler, nichtGefundenFehler, zuVieleFehler, nichtAngemeldetFehler } from '../../errors.js';
import { geheimnisHashen, pkceS256, neueErsatzCodes, neuesGeheimnis, neuesToken, otpauthUri, pruefeCode, pruefeNeuesPasswort, sha256, startpasswort, attrappePruefen, geheimnisPruefen } from '../../passwords.js';
import * as audit from '../audit/dienst.js';
import * as benachrichtigung from '../benachrichtigung/dienst.js';
import { beendeDirektrechte, ladeVerbandsrollen, verlangeAuf, wirksameBerechtigungen } from '../rechte/dienst.js';
import * as daten from './daten.js';
import * as org from '../organisation/dienst.js';

const MAX_OFFEN = 100; // offene Anfragen je Verein: begrenzt Missbrauch eines weitergegebenen Codes

/** Prüft den QR-Code in der Transaktion; liefert die Verein-ID. Unbekannt, abgelaufen und widerrufen sehen gleich aus. */
async function pruefeQr(ctx, c, token) {
  const qr = await daten.qrGueltig(c, { hash: sha256(token), jetzt: ctx.jetzt });
  if (!qr) throw nichtGefundenFehler('QR-Code ungültig oder abgelaufen');
  if (await daten.offeneAnfragen(c, qr.verein_id) >= MAX_OFFEN) throw zuVieleFehler('Zu viele offene Anfragen in diesem Verein');
  return qr.verein_id;
}

async function anfrageAnlegen(ctx, c, { benutzer_id, verein_id }) {
  const neu = await daten.anfragen(c, { benutzerId: benutzer_id, vereinId: verein_id });
  if (!neu) throw konfliktFehler('Die Zugehörigkeit besteht oder ist schon angefragt', 'zugehoerigkeit_vorhanden');
  await beendeDirektrechte(ctx, c, { benutzer_id, verein_id });
  await daten.mitgliedsbezuegeBeenden(c, { benutzerId: benutzer_id, vereinId: verein_id, jetzt: ctx.jetzt });
  const n = await daten.benutzerName(c, benutzer_id);
  await benachrichtigung.senden(ctx, c, {
    empfaenger: await daten.vereinsAdmins(c, verein_id), art: 'zugehoerigkeit_angefragt',
    daten: { name: [n.vorname, n.nachname].filter(Boolean).join(' ') || n.benutzername },
  });
  return neu;
}

/** FR-14: ein bestehender Benutzer scannt den QR-Code eines Vereins. Rechte wirken erst nach der Freigabe. */
export const zugehoerigkeitAnfragen = (ctx, db, { token }) => inTransaktion(db, async (c) =>
  anfrageAnlegen(ctx, c, { benutzer_id: ctx.benutzer.id, verein_id: await pruefeQr(ctx, c, token) }));

/** Wie zugehoerigkeitAnfragen, für Konten ohne freigegebenen Verein: mit Passwort statt Token, stellt keine Sitzung aus. */
export async function anfragenMitPasswort(ctx, db, { token, benutzername, passwort, cfg }) {
  const falsch = () => nichtAngemeldetFehler('Benutzername oder Passwort falsch', 'anmeldung_fehlgeschlagen');
  await inTransaktion(db, (c) => pruefeQr(ctx, c, token));
  const konto = await daten.kontoFuerAnmeldung(db, { kennung: benutzername.trim(), jetzt: ctx.jetzt });
  // Super-Admins gehen nicht über diesen Weg: er kennt keinen zweiten Faktor und würde ihr Passwort bestätigen
  if (!konto || konto.ist_super_admin) { await attrappePruefen(passwort); throw falsch(); }
  if (konto.gesperrt) throw zuVieleFehler('Zu viele Fehlversuche – bitte später erneut versuchen');
  if (!await geheimnisPruefen(konto.passwort_hash, passwort)) {
    await daten.fehlversuch(db, { id: konto.id, max: cfg.maxFehlversuche, sperreBis: new Date(ctx.jetzt.getTime() + cfg.sperreMinuten * 60_000) });
    throw falsch();
  }
  return inTransaktion(db, async (c) => {
    await daten.fehlversucheZuruecksetzen(c, konto.id);
    const { verein_id, status } = await anfrageAnlegen(ctx, c, { benutzer_id: konto.id, verein_id: await pruefeQr(ctx, c, token) });
    return { verein_id, status };
  });
}

/**
 * Öffentliche Registrierung mit QR-Code. Ohne E-Mail: Eine ungeprüfte fremde Adresse würde dem Konto später deren Einladung
 * verschaffen. Die Anmeldung gelingt erst, wenn der Verein freigibt.
 */
export async function registrieren(ctx, db, { token, benutzername, vorname, nachname, passwort, nurDokume = false }) {
  if (nurDokume) throw fehler(410, 'Neue Konten entstehen nur über die Registrierung mit DokuMe', 'registrierung_nur_dokume');
  pruefeNeuesPasswort(passwort, benutzername);
  await inTransaktion(db, (c) => pruefeQr(ctx, c, token)); // vor dem teuren Hash
  const hash = await geheimnisHashen(passwort);
  try {
    return await inTransaktion(db, async (c) => {
      const verein_id = await pruefeQr(ctx, c, token);
      const { id } = await daten.benutzerAnlegen(c, { benutzername, vorname, nachname, hash });
      const { status } = await anfrageAnlegen(ctx, c, { benutzer_id: id, verein_id });
      return { benutzer_id: id, verein_id, status };
    });
  } catch (e) {
    if (e.constraint === 'benutzer_benutzername_uq') throw konfliktFehler('Benutzername schon vergeben', 'schon_vorhanden');
    throw e;
  }
}

export async function qrCodeAnlegen(ctx, db, { verein_id, gueltig_tage = 90 }) {
  await verlangeAuf(ctx, db, 'zugehoerigkeit:AENDERN', { vereine: [verein_id] });
  return inTransaktion(db, async (c) => {
    const token = neuesToken();
    const ablauf = new Date(ctx.jetzt.getTime() + gueltig_tage * 86_400_000);
    const qr = await daten.qrAnlegen(c, { vereinId: verein_id, hash: sha256(token), von: ctx.benutzer.id, jetzt: ctx.jetzt, ablauf }).catch((e) => {
      throw e.constraint === 'qr_verein_aufgeloest' ? konfliktFehler('Der Verein ist aufgelöst', 'verein_aufgeloest') : e;
    });
    return { ...qr, token }; // nur hier im Klartext; den QR-Code zeichnet die Oberfläche
  });
}

export async function qrCodesLesen(ctx, db, { verein_id }) {
  await verlangeAuf(ctx, db, 'zugehoerigkeit:LESEN', { vereine: [verein_id] });
  return { qr_codes: await daten.qrListe(db, verein_id) };
}

export async function qrCodeWiderrufen(ctx, db, { verein_id, id }) {
  await verlangeAuf(ctx, db, 'zugehoerigkeit:AENDERN', { vereine: [verein_id] });
  const qr = await daten.qrWiderrufen(db, { id, vereinId: verein_id, jetzt: ctx.jetzt });
  if (!qr) throw nichtGefundenFehler();
  return qr;
}

export async function zugehoerigkeitenLesen(ctx, db, { verein_id, status = null }) {
  await verlangeAuf(ctx, db, 'zugehoerigkeit:LESEN', { vereine: [verein_id] });
  return { zugehoerigkeiten: await daten.liste(db, { vereinId: verein_id, status }) };
}

// Entscheidung → [erlaubte Ausgangsstatus, neuer Status, Audit-Aktion]
const ENTSCHEIDUNGEN = {
  freigeben: [['angefragt', 'abgelehnt', 'gesperrt'], 'freigegeben', 'recht_vergeben'],
  ablehnen: [['angefragt'], 'abgelehnt', 'recht_entzogen'],
  entziehen: [['freigegeben'], 'gesperrt', 'recht_entzogen'],
};

export async function zugehoerigkeitEntscheiden(ctx, db, { verein_id, id, version, entscheidung, grund = null }) {
  await verlangeAuf(ctx, db, 'zugehoerigkeit:AENDERN', { vereine: [verein_id] });
  const [erlaubt, status, aktion] = ENTSCHEIDUNGEN[entscheidung];
  return inTransaktion(db, async (c) => {
    const alt = await daten.sperren(c, { id, vereinId: verein_id });
    if (!alt) throw nichtGefundenFehler();
    if (alt.aenderungs_nr !== version) throw fehler(412, 'Der Datensatz wurde inzwischen geändert', 'version_veraltet');
    if (alt.benutzer_id === ctx.benutzer.id || alt.ist_super_admin) throw konfliktFehler('Dieses Konto ist geschützt', 'konto_geschuetzt');
    if (!erlaubt.includes(alt.status)) throw konfliktFehler('In diesem Status nicht möglich', 'status_unzulaessig');
    // Freigabe gibt immer nur Mitglied; weitere Rechte vergibt der Admin danach ausdrücklich
    await beendeDirektrechte(ctx, c, { benutzer_id: alt.benutzer_id, verein_id });
    const neu = await daten.entscheiden(c, { id, status, rolle: 'mitglied', von: ctx.benutzer.id, jetzt: ctx.jetzt });
    // Eine ältere Einladung darf die Entscheidung nicht wieder aufheben; eine spätere ist ein neuer Entschluss des Vereins
    if (status !== 'freigegeben') {
      const ziel = { benutzerId: alt.benutzer_id, vereinId: verein_id, jetzt: ctx.jetzt };
      await daten.einladungenVerbrauchen(c, ziel);
      await daten.mitgliedsbezuegeBeenden(c, ziel);
    }
    const bild = ({ rolle, status: s }) => ({ benutzer_id: alt.benutzer_id, verein_id, rolle, status: s });
    await audit.schreiben(ctx, c, { aktion, objekt_art: 'vereinszugehoerigkeit', objekt_id: id, alt: bild(alt), neu: bild(neu), grund });
    return neu;
  });
}

/** FR-16: Rechtedetails des aktiven Kontexts und wählbare Kontexte; das Token trägt nur die Kurzform. */
export async function ichLesen(ctx, db) {
  const verbaende = {};
  for (const r of await ladeVerbandsrollen(ctx, db, { benutzer_id: ctx.benutzer.id })) (verbaende[r.verband_id] ??= []).push(r.rolle);
  return {
    benutzer_id: ctx.benutzer.id, kontext: ctx.kontext, super_admin: ctx.rechte.super_admin,
    ...wirksameBerechtigungen(ctx),
    kontexte: {
      vereine: await daten.freigegebeneVereine(db, ctx.benutzer.id),
      verbaende: Object.entries(verbaende).map(([id, rollen]) => ({ id, rollen: rollen.sort() })),
    },
  };
}

// ---- Zweiter Faktor des Super-Admins (Story 2.9, NFR-16) ----
export const mfaBenutzerLesen = (ctx, db, { id }) => daten.mfaBenutzer(db, { id, jetzt: ctx.jetzt });

/** Gültiger Code (TOTP, jeder Zeitschritt nur einmal) oder unbenutzter Ersatzcode, der dabei verbraucht wird. */
export async function zweitenFaktorPruefen(ctx, db, { id, eingabe, entschluesseln }) {
  const roh = eingabe ? await daten.totpGeheimnisLesen(db, id) : null;
  if (!roh) return false;
  const schritt = pruefeCode(entschluesseln(roh), eingabe, ctx.jetzt);
  if (schritt !== null) return daten.totpSchrittVerbrauchen(db, { id, schritt });
  return daten.ersatzCodeVerbrauchen(db, { id, hash: sha256(eingabe.trim().toLowerCase()), jetzt: ctx.jetzt });
}

/** Neue Ersatzcodes; die alten verfallen sofort. Nur im Klartext in der Antwort. */
export async function ersatzCodesErneuern(ctx, db, { id }) {
  const codes = neueErsatzCodes();
  await inTransaktion(db, async (c) => {
    await daten.ersatzCodesErsetzen(c, { id, hashes: codes.map(sha256) });
    await daten.sperreAufheben(c, id);
  });
  return codes;
}

export async function totpEinrichten(ctx, db, { id, benutzername, verschluesseln }) {
  const geheimnis = neuesGeheimnis();
  await daten.totpGeheimnisSetzen(db, { id, wert: verschluesseln(geheimnis) });
  return { geheimnis, otpauth_uri: otpauthUri(geheimnis, benutzername, 'Stammdaten') };
}

/** Prüft den Bestätigungscode; bei Erfolg aktiv, mit zehn Ersatzcodes (nur hier im Klartext). Sonst null (Aufrufer zählt den Fehlversuch). */
export async function totpBestaetigen(ctx, db, { id, eingabe, entschluesseln }) {
  const roh = await daten.totpGeheimnisLesen(db, id);
  if (!roh) throw konfliktFehler('Zuerst die Einrichtung starten', 'einrichtung_nicht_gestartet');
  const schritt = pruefeCode(entschluesseln(roh), eingabe, ctx.jetzt);
  if (schritt === null) return null;
  const codes = neueErsatzCodes();
  await inTransaktion(db, async (c) => {
    if (!await daten.totpAktivieren(c, { id, schritt, wert: roh, jetzt: ctx.jetzt })) throw konfliktFehler('Die Einrichtung wurde inzwischen geändert', 'zweiter_faktor_vorhanden');
    await daten.ersatzCodesErsetzen(c, { id, hashes: codes.map(sha256) });
    await daten.sperreAufheben(c, id);
  });
  return codes;
}

// ---- Konto für eine Person und Bestätigung (Story 3.5) ----
/** Legt ein Konto mit Startpasswort an; die Rechte prüft der Aufrufer. In dessen Transaktion. */
export async function kontoFuerPersonAnlegen(ctx, c, { benutzername, vorname, nachname, verein_id, mitglied_id }) {
  const start = startpasswort();
  try {
    const { id } = await daten.kontoAnlegen(c, { benutzername, vorname, nachname, hash: await geheimnisHashen(start), von: ctx.benutzer.id });
    const z = await daten.zugehoerigkeitAnlegen(c, { benutzerId: id, vereinId: verein_id, mitgliedId: mitglied_id, von: ctx.benutzer.id, jetzt: ctx.jetzt });
    await audit.schreiben(ctx, c, { aktion: 'recht_vergeben', objekt_art: 'vereinszugehoerigkeit', objekt_id: z.id, neu: { benutzer_id: id, verein_id, rolle: 'mitglied', status: 'freigegeben' } });
    return { benutzer_id: id, benutzername, startpasswort: start };
  } catch (e) {
    if (e.constraint === 'benutzer_benutzername_uq') throw konfliktFehler('Benutzername schon vergeben', 'schon_vorhanden');
    if (e.code === '23505') throw konfliktFehler('Diese Person hat schon ein Konto', 'konto_vorhanden');
    throw e;
  }
}

/** { fremd_durch, eigene }: alle Vergebenden und die vor der ersten Fremdvergabe bestätigte Adresse; sperrt das Konto bis zum Ende der Transaktion. */
export async function bestaetigungsAdresse(ctx, c, { benutzer_id }) {
  await daten.kontoSperren(c, benutzer_id);
  const u = await daten.fremdVergabe(c, benutzer_id);
  return u && { fremd_durch: u.fremd_vergeben_durch, eigene: u.eigene };
}
export const passwortVonElternGesetzt = (ctx, db, { benutzer_id }) => daten.passwortVonElternGesetzt(db, benutzer_id);
/** Bestätigte Adressen selbst bestätigter Konten. */
export const sichereAdressen = (ctx, c, { benutzer_ids }) => daten.sichereAdressen(c, benutzer_ids);

export async function bestaetigungAnlegen(ctx, c, { benutzer_id, person = null, adresse = null, ueber_eltern = false }) {
  const token = neuesToken();
  await daten.kontoSperren(c, benutzer_id);
  if (await daten.bestaetigungenSeit(c, { id: benutzer_id, seit: new Date(ctx.jetzt.getTime() - 3_600_000) }) >= 3) throw zuVieleFehler('Zu viele Bestätigungslinks – bitte später erneut');
  await daten.bestaetigungAnlegen(c, {
    id: benutzer_id, hash: sha256(token), jetzt: ctx.jetzt, ablauf: new Date(ctx.jetzt.getTime() + 48 * 3_600_000),
    personId: person?.id ?? null, personSeit: person?.seit ?? null, adresse, ueberEltern: ueber_eltern,
  });
  return token;
}

/** Öffentlich: der Link beweist den Zugang zur Adresse. Das neue Passwort löst das dem Vergebenden bekannte ab, alle Sitzungen enden. */
export async function kontoBestaetigen(ctx, db, { token, passwort_neu, sitzungenBeenden }) {
  const ungueltig = () => nichtGefundenFehler('Link ungültig oder abgelaufen');
  const hash = sha256(token);
  const konto = await daten.bestaetigungKonto(db, { hash, jetzt: ctx.jetzt });
  if (!konto) throw ungueltig();
  pruefeNeuesPasswort(passwort_neu, konto.benutzername); // vor dem Verbrauchen: Tippfehler kosten den Link nicht
  const passwort = await geheimnisHashen(passwort_neu);
  return inTransaktion(db, async (c) => {
    const b = await daten.bestaetigungVerbrauchen(c, { hash, jetzt: ctx.jetzt });
    if (!b || (b.person_id && !await daten.personEinloesen(c, { personId: b.person_id, seit: b.person_seit }))) throw ungueltig();
    if (!await daten.fremdVergabeAufheben(c, { id: b.id, passwort, jetzt: ctx.jetzt })) throw ungueltig();
    await daten.adresslinksVerbrauchen(c, { benutzerId: b.benutzer_id, jetzt: ctx.jetzt });
    await sitzungenBeenden(c, b.benutzer_id);
    await audit.schreiben(ctx, c, { aktion: 'recht_vergeben', objekt_art: 'konto', objekt_id: b.benutzer_id, neu: { bestaetigt: true } });
    return { ok: true };
  });
}

// ---- Anwendungsregister (FR-67, Story 7.1): nur der Super-Admin ----
const ANWENDUNG_VERSTOSS = {
  anwendungen_port_uq: [409, 'Dieser Port wird schon von einer anderen Anwendung genutzt', 'port_vergeben'],
  anwendungen_schluessel_key: [409, 'Diesen Schlüssel gibt es schon', 'schluessel_vorhanden'],
  anwendungen_check: [422, 'Die Client-Scopes müssen Teil der Scopes sein', 'client_scopes_ungueltig'],
  anwendung_vereine_verein_id_fkey: [404, 'Verein nicht gefunden', 'nicht_gefunden'],
};
async function schreibeA(db, fn) {
  try {
    return await inTransaktion(db, fn);
  } catch (e) {
    const v = Object.hasOwn(ANWENDUNG_VERSTOSS, e.constraint ?? '') && ANWENDUNG_VERSTOSS[e.constraint];
    throw v ? fehler(...v) : e;
  }
}
const nurSuperAdmin = (ctx) => { if (!ctx.rechte.super_admin || ctx.rechte.geraet) throw nichtGefundenFehler(); };
const anwendungSicht = (a) => { const { id, ...rest } = a; return rest; };

export async function anwendungenLesen(ctx, db) {
  nurSuperAdmin(ctx);
  return { anwendungen: await daten.anwendungenLesen(db) };
}

/** Das Client-Secret wird erzeugt und nur in dieser Antwort genannt; gespeichert ist nur der Hash. */
export const anwendungAnlegen = (ctx, db, { schluessel, name, scopes = [], client_scopes = [], lizenz_arten = null, redirect_uris = [], port = null, url = null }) => schreibeA(db, async (c) => {
  nurSuperAdmin(ctx);
  const secret = neuesToken();
  await daten.anwendungAnlegen(c, { schluessel, name, geheimnisHash: await geheimnisHashen(secret), scopes, clientScopes: client_scopes, lizenzArten: lizenz_arten, redirectUris: redirect_uris, port, url });
  const neu = anwendungSicht(await daten.anwendungLesen(c, schluessel));
  await audit.schreiben(ctx, c, { aktion: 'recht_vergeben', objekt_art: 'anwendung', neu });
  return { ...neu, client_geheimnis: secret };
});

export const anwendungAendern = (ctx, db, { schluessel, aenderung }) => schreibeA(db, async (c) => {
  nurSuperAdmin(ctx);
  const alt = await daten.anwendungSperren(c, schluessel);
  if (!alt) throw nichtGefundenFehler();
  const n = { ...alt, ...aenderung };
  await daten.anwendungAendern(c, { schluessel, name: n.name, scopes: n.scopes, clientScopes: n.client_scopes, lizenzArten: n.lizenz_arten, redirectUris: n.redirect_uris, port: n.port, url: n.url, aktiv: n.aktiv, jetzt: ctx.jetzt });
  const neu = anwendungSicht(await daten.anwendungLesen(c, schluessel));
  await audit.schreiben(ctx, c, { aktion: 'recht_vergeben', objekt_art: 'anwendung', alt: anwendungSicht(alt), neu });
  return neu;
});

/** Die Freigabe wirkt sofort: Client-Credentials-Tokens und Abgleich lesen anwendung_vereine bei jedem Aufruf. */
export const freigabeSetzen = (ctx, db, { schluessel, verein_id, freigeben }) => schreibeA(db, async (c) => {
  nurSuperAdmin(ctx);
  const a = await daten.anwendungSperren(c, schluessel);
  if (!a) throw nichtGefundenFehler();
  const geaendert = freigeben ? await daten.freigabeSetzen(c, { anwendungId: a.id, vereinId: verein_id }) : await daten.freigabeEntfernen(c, { anwendungId: a.id, vereinId: verein_id });
  if (geaendert) {
    await audit.schreiben(ctx, c, { aktion: freigeben ? 'recht_vergeben' : 'recht_entzogen', objekt_art: 'anwendung_freigabe', objekt_id: a.id, [freigeben ? 'neu' : 'alt']: { anwendung: schluessel, verein_id } });
  }
  return { anwendung: schluessel, verein_id, freigegeben: freigeben };
});

// ---- Registrierung über DokuMe (Kyu-Manager-Pro docs/PLAN-dokume-abgleich.md, Schritt 3) ----
// Die App (Registrierungsseite) holt mit Benutzername + Passwort einen Einmal-Auftrag; die Browser-Erweiterung liest in der
// DokuMe-Sitzung des Nutzers Person, Vereine des Kontos und die Rolle „Administrator“ und schickt sie mit dem Auftrag hierher.
// Keine Freigabe: Konto (und, nur für DokuMe-Administratoren, der Verein) entstehen sofort. Aufträge nur im Speicher, 15 Min.
const REG_MS = 15 * 60_000; const REG_MAX = 1000;
const registrierungen = new Map(); // sha256(auftrag) → { anwendung, benutzername, hash, bis, ergebnis? }
const regAufraeumen = (jetzt) => { for (const [k, r] of registrierungen) if (r.bis < jetzt) registrierungen.delete(k); };

export async function registrierungStarten(ctx, db, { anwendung, benutzername, passwort }) {
  const jetzt = ctx.jetzt.getTime();
  regAufraeumen(jetzt);
  if (registrierungen.size >= REG_MAX) throw zuVieleFehler('Zu viele offene Registrierungen – bitte später erneut');
  pruefeNeuesPasswort(passwort, benutzername);
  const anw = await daten.anwendungLesen(db, anwendung);
  if (!anw || anw.aktiv === false || NUR_SUPER_ADMIN.has(anw.schluessel ?? anwendung)) throw nichtGefundenFehler('Anwendung unbekannt');
  if (await daten.kontoFuerAnmeldung(db, { kennung: benutzername.trim(), jetzt: ctx.jetzt })) throw konfliktFehler('Benutzername schon vergeben', 'schon_vorhanden');
  const auftrag = neuesToken();
  registrierungen.set(sha256(auftrag), { anwendung, benutzername: benutzername.trim(), hash: await geheimnisHashen(passwort), bis: jetzt + REG_MS });
  return { auftrag, gueltig_bis: new Date(jetzt + REG_MS).toISOString() };
}

/** Stand für die wartende Registrierungsseite: offen | fertig (+ Ergebnis) | unbekannt */
export function registrierungStand(ctx, db, { auftrag }) {
  regAufraeumen(ctx.jetzt.getTime());
  const r = registrierungen.get(sha256(auftrag));
  if (!r) return { status: 'unbekannt' };
  return r.ergebnis ? { status: 'fertig', ...r.ergebnis } : { status: 'offen' };
}

/* Import-Aufträge der Registrierung: Die Erweiterung liest direkt danach die Vereinsdaten aus DokuMe und schickt sie mit diesem
   Einmal-Auftrag an POST /mitglieder/import-dokume (Kopf X-Dokume-Import). Nur für Vereine, in denen der Benutzer DokuMe-Administrator
   ist und deren letzter Import fehlt oder älter als IMPORT_ALTER_MS ist. Nur im Speicher, 30 Minuten gültig. */
const IMPORT_ALTER_MS = 7 * 24 * 3600 * 1000;
const IMPORT_GUELTIG_MS = 30 * 60 * 1000;
const importAuftraege = new Map(); // sha256(auftrag) → { verein_id, profil, benutzer_id, bis }

/** Import-Auftrag einlösen (einmal) → { verein_id, profil, benutzer_id } oder null */
export function importAuftragEinloesen(auftrag, jetzt) {
  for (const [k, a] of importAuftraege) if (a.bis < jetzt) importAuftraege.delete(k);
  const k = sha256(String(auftrag || ''));
  const a = importAuftraege.get(k);
  importAuftraege.delete(k);
  return a && a.bis >= jetzt ? a : null;
}

/**
 * Registrierung aus DokuMe: legt das Konto an und verknüpft es mit **allen** Vereinen des DokuMe-Kontos, die die Erweiterung mitschickt.
 * Unbekannte Vereine werden angelegt (Entscheidung 07.12.2026), die Rolle je Verein folgt DokuMe (Administrator → admin, sonst mitglied).
 * stammverein = Heimatverein des Kontos (Vorschlag beim Start der Apps). Altes Format { verein, administrator } = ein Verein.
 */
export async function registrierungAusDokume(ctx, db, { auftrag, person, vereine, stammverein, verein, administrator, konto_vereine }, umgebung = {}) {
  regAufraeumen(ctx.jetzt.getTime());
  const schluessel = sha256(auftrag);
  const r = registrierungen.get(schluessel);
  if (!r || r.ergebnis) throw fehler(403, 'Registrierung ungültig oder abgelaufen – bitte in der App neu starten', 'auftrag_ungueltig');
  if (r.art === 'passwort_zuruecksetzen') return dokumeZuruecksetzenBeantragen(ctx, db, { r, dokumeId: String(person.dokume_benutzer_id), ...umgebung });
  if (!vereine) {
    if (!verein || administrator === undefined) throw ungueltigFehler('Vereine fehlen', 'vereine_fehlen');
    vereine = [{ ...verein, administrator }];
  }
  const profile = new Set();
  vereine = vereine.filter((v) => !profile.has(v.profil) && profile.add(v.profil));
  stammverein ??= vereine[0].profil;
  if (!profile.has(stammverein)) throw ungueltigFehler('Der Stammverein muss einer der übernommenen Vereine sein', 'stammverein_ungueltig');
  const imKonto = new Set(konto_vereine.map((v) => v.profil));
  if (vereine.some((v) => !imKonto.has(v.profil))) throw konfliktFehler('Dieser DokuMe-Verein gehört nicht zu deinem DokuMe-Konto', 'dokume_verein_fremd');
  try {
    const ergebnis = await inTransaktion(db, async (c) => {
      if (await daten.kontoZuDokume(c, String(person.dokume_benutzer_id))) throw konfliktFehler('Für dieses DokuMe-Konto gibt es schon ein Konto – bitte anmelden', 'konto_vorhanden');
      const anw = await daten.anwendungLesen(c, r.anwendung);
      const liste = [];
      for (const dv of vereine) {
        let v = await org.vereinZuDokume(ctx, c, { dokume_profil: dv.profil });
        const neu = !v;
        if (neu) v = await org.vereinAusDokumeAnlegen(ctx, c, { name: dv.name, vereinsnummer: dv.vereinsnummer ?? null, dokume_profil: dv.profil, lv: dv.lv ?? null });
        const stand = neu ? null : await org.dokumeImportStand(ctx, c, { verein_id: v.id });
        const importNoetig = dv.administrator && (!stand || ctx.jetzt.getTime() - new Date(stand).getTime() > IMPORT_ALTER_MS);
        liste.push({ dv, v, neu, rolle: dv.administrator ? 'admin' : 'mitglied', importNoetig });
      }
      const stamm = liste.find((x) => x.dv.profil === stammverein);
      const { id } = await daten.kontoAusDokume(c, { benutzername: r.benutzername, vorname: person.vorname ?? null, nachname: person.nachname ?? null, hash: r.hash, dokumeId: String(person.dokume_benutzer_id), vereinId: stamm.v.id });
      for (const { v, rolle } of liste) {
        const z = await daten.zugehoerigkeitAusDokume(c, { benutzerId: id, vereinId: v.id, rolle, jetzt: ctx.jetzt });
        await audit.schreiben(ctx, c, { aktion: 'recht_vergeben', objekt_art: 'vereinszugehoerigkeit', objekt_id: z.id, neu: { benutzer_id: id, verein_id: v.id, rolle, status: 'freigegeben', quelle: 'dokume' } });
        if (anw && BUCHBARE_MODULE.includes(r.anwendung) && await daten.freigabeSetzen(c, { anwendungId: anw.id, vereinId: v.id })) {
          await audit.schreiben(ctx, c, { aktion: 'recht_vergeben', objekt_art: 'anwendung_freigabe', objekt_id: anw.id, neu: { anwendung: r.anwendung, verein_id: v.id, quelle: 'dokume' } });
        }
      }
      return {
        benutzer_id: id, benutzername: r.benutzername, verein_id: stamm.v.id, verein: stamm.v.name, verein_neu: stamm.neu, rolle: stamm.rolle,
        vereine: liste.map(({ dv, v, neu, rolle }) => ({ verein_id: v.id, verein: v.name, profil: dv.profil, neu, rolle, stammverein: v.id === stamm.v.id })),
        _liste: liste,
      };
    });
    const { _liste, ...oeffentlich } = ergebnis;
    r.ergebnis = oeffentlich; // für registrierungStand; der Auftrag ist damit verbraucht
    // Import-Aufträge nur in der Antwort an die Erweiterung (nicht in registrierungStand)
    const bis = ctx.jetzt.getTime() + IMPORT_GUELTIG_MS;
    return {
      ...oeffentlich,
      vereine: oeffentlich.vereine.map((x, n) => {
        const { dv, importNoetig } = _liste[n];
        if (!importNoetig) return x;
        const import_auftrag = neuesToken();
        importAuftraege.set(sha256(import_auftrag), { verein_id: x.verein_id, profil: dv.profil, benutzer_id: ergebnis.benutzer_id, bis });
        return { ...x, import_auftrag };
      }),
    };
  } catch (e) {
    if (e.constraint === 'benutzer_benutzername_uq') throw konfliktFehler('Benutzername schon vergeben', 'schon_vorhanden');
    if (e.constraint === 'benutzer_dokume_benutzer_id_uq') throw konfliktFehler('Für dieses DokuMe-Konto gibt es schon ein Konto – bitte anmelden', 'konto_vorhanden');
    if (e.constraint === 'vereine_dokume_profil_eindeutig') throw konfliktFehler('Ein Verein wurde gerade registriert – bitte erneut versuchen', 'erneut_versuchen');
    throw e;
  }
}

// ---- Passwort vergessen über DokuMe (zweiter Weg neben /auth/passwort-vergessen) ----
// Die DokuMe-Identität stellt dieselbe Strecke fest wie die Registrierung: Auftrag → Browser-Erweiterung → POST /v2/registrierung/dokume.
// Der Server kann sie nicht kryptografisch prüfen; deshalb wirkt das neue Passwort erst nach cfg.dokumeZuruecksetzenStunden, das alte gilt
// bis dahin, und der Besitzer bekommt sofort eine Mail mit Abbruch-Link. Antworten sind für jede DokuMe-ID gleich (verraten kein Konto).
const ZURUECKSETZEN_JE_TAG = 3; // Anträge je Konto in 24 h; darüber wird still nichts angelegt

/** Startet den DokuMe-Weg: prüft das neue Passwort, legt es gehasht im (Speicher-)Auftrag ab. Konto unbekannt bis zur Erweiterung. */
export async function passwortZuruecksetzenStarten(ctx, db, { passwort }) {
  const jetzt = ctx.jetzt.getTime();
  regAufraeumen(jetzt);
  if (registrierungen.size >= REG_MAX) throw zuVieleFehler('Zu viele offene Anfragen – bitte später erneut');
  pruefeNeuesPasswort(passwort, null);
  const auftrag = neuesToken();
  registrierungen.set(sha256(auftrag), { art: 'passwort_zuruecksetzen', hash: await geheimnisHashen(passwort), bis: jetzt + REG_MS });
  return { auftrag, gueltig_bis: new Date(jetzt + REG_MS).toISOString() };
}

const berlin = new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const zeitBerlin = (d) => `${berlin.format(d)} Uhr`;

async function dokumeZuruecksetzenBeantragen(ctx, db, { r, dokumeId, cfg, konten }) {
  const wirksamAb = new Date(ctx.jetzt.getTime() + cfg.dokumeZuruecksetzenStunden * 3600_000);
  const ergebnis = { passwort_zuruecksetzen: true, wirksam_ab: wirksamAb.toISOString() };
  r.ergebnis = ergebnis; // Auftrag verbraucht; gleiche Antwort mit und ohne passendes Konto
  const mail = await inTransaktion(db, async (c) => {
    const k = await daten.kontoFuerDokumeZuruecksetzen(c, dokumeId);
    if (!k) return null;
    if (await daten.dokumeAntraegeSeit(c, { id: k.id, seit: new Date(ctx.jetzt.getTime() - 24 * 3600_000) }) >= ZURUECKSETZEN_JE_TAG) return null;
    const a = await daten.dokumeAntragAnlegen(c, { id: k.id, hash: r.hash, jetzt: ctx.jetzt, wirksamAb });
    if (!k.email) return null;
    const token = neuesToken();
    await daten.abbruchLinkAnlegen(c, { id: k.id, hash: sha256(token), bis: wirksamAb });
    return { antrag: a.id, an: k.email, benutzername: k.benutzername, token };
  });
  if (mail) {
    try {
      await konten.mail({
        to: mail.an, subject: 'Neues Passwort über DokuMe angefordert',
        text: `Hallo,

für das Konto „${mail.benutzername}“ wurde über DokuMe ein neues Passwort angefordert. Es gilt ab ${zeitBerlin(wirksamAb)}; `
          + `bis dahin bleibt dein bisheriges Passwort gültig.

Warst du das nicht? Dann brich die Änderung hier ab:

${konten.link('dokume-zuruecksetzen-abbrechen', mail.token)}

`
          + 'Ändere danach am besten auch dein Passwort bei DokuMe.',
      });
    } catch (e) {
      // Ohne Warnung an den Besitzer kein Antrag: verwerfen (die Antwort bleibt gleich)
      await daten.dokumeAntragVerwerfen(db, { antrag: mail.antrag, jetzt: ctx.jetzt });
      throw fehler(503, 'Die Benachrichtigung konnte nicht verschickt werden – bitte später erneut', 'mail_fehlgeschlagen');
    }
  }
  return { ...ergebnis, vereine: [] };
}

/** Abbruch per Link aus der Mail: verwirft den offenen Antrag; das alte Passwort bleibt. */
export async function dokumeZuruecksetzenAbbrechen(ctx, db, { token }) {
  return inTransaktion(db, async (c) => {
    const id = await daten.abbruchLinkVerbrauchen(c, { hash: sha256(token), jetzt: ctx.jetzt });
    if (!id) throw nichtAngemeldetFehler('Link ungültig oder abgelaufen', 'link_ungueltig');
    return { ok: true, abgebrochen: (await daten.dokumeAntragAbbrechen(c, { id, jetzt: ctx.jetzt })) > 0 };
  });
}

/**
 * Aktiviert fällige DokuMe-Anträge (träge, vor jeder Passwort-Anmeldung; mit kennung nur für dieses Konto): Passwort setzen, Fehlversuche
 * zurück, alle Sitzungen beenden. Liefert [{ benutzer_id, sids }] für den Back-Channel. Läuft im Web-Prozess, weil nur dort der
 * Back-Channel-Logout an die Apps verschickt wird.
 */
export async function dokumeZuruecksetzenAktivieren(ctx, db, { kennung = null, sitzungenBeenden }) {
  return inTransaktion(db, async (c) => {
    const faellig = await daten.dokumeFaelligeAktivieren(c, { jetzt: ctx.jetzt, kennung });
    const aus = [];
    for (const a of faellig) {
      await daten.passwortAusDokumeSetzen(c, { id: a.benutzer_id, hash: a.passwort_hash, jetzt: ctx.jetzt });
      aus.push({ benutzer_id: a.benutzer_id, sids: await sitzungenBeenden(c, a.benutzer_id) });
    }
    return aus;
  });
}

/** Der Umschalter im Benutzermenü der Apps zeigt nur die drei Hajime-Pro-Module, in dieser Reihenfolge und unter
 *  ihrem Modulnamen; Portal, Admin-Konsole und weitere registrierte Anwendungen erscheinen dort nicht. */
export const UMSCHALTER_MODULE = Object.freeze([
  ['dojo-master-pro', 'Verwaltung & Finanzen'],
  ['hajime-pro', 'Turniere & Events'],
  ['kyu-manager-pro', 'Training & Prüfung'],
]);

/** App-Umschalter (öffentlich): aktive Module mit Startadresse → [{ schluessel, name, url, symbol }] (docs/sso-entscheidung.md 3). */
export async function umschalterLesen(_ctx, db) {
  const nachSchluessel = new Map((await daten.umschalterLesen(db)).map((a) => [a.schluessel, a]));
  return UMSCHALTER_MODULE.filter(([s]) => nachSchluessel.has(s))
    .map(([s, name]) => ({ ...nachSchluessel.get(s), name }));
}

/* ---------- Zentrale Anmeldung und Prüfer-PIN (docs/zentrale-anmeldung.md) ---------- */
export const PRUEFER_PIN_RE = /^\d{4,8}$/;
const CODE_MS = 60_000;

/** Anwendungen nur für Super-Admins: kein Anmelde-Code für andere Konten, keine Registrierung darüber. */
const NUR_SUPER_ADMIN = new Set(['stammdaten-konsole']);

/** Rücksprung-Adresse: genau eine der eingetragenen `redirect_uris` der App (kein Präfix, keine Muster). */
async function appFuerRuecksprung(db, { client, redirect_uri }) {
  const a = await daten.anwendungFuerAnmeldung(db, client);
  if (!a) throw ungueltigFehler('Unbekannte oder deaktivierte Anwendung', 'unbekannte_anwendung');
  if (!a.redirect_uris.includes(redirect_uri)) throw ungueltigFehler('Rücksprung-Adresse ist für diese Anwendung nicht eingetragen', 'redirect_uri_ungueltig');
  return a;
}

/** Öffentlich: Name und Symbol der App für die Anmeldeseite; prüft die Rücksprung-Adresse vorab. */
export async function anmeldeClientLesen(ctx, db, { client, redirect_uri }) {
  const a = await appFuerRuecksprung(db, { client, redirect_uri });
  return { schluessel: a.schluessel, name: a.name, symbol: a.symbol, url: a.url };
}

/**
 * Einmal-Code für den Rücksprung (60 s, einmal einlösbar). Nur aus einer normalen Sitzung (kein Gerät), und erst wenn eine
 * fällige Prüfer-PIN gesetzt ist. Ohne client_secret der App ist PKCE (S256) Pflicht beim Einlösen; die Challenge kommt hier mit.
 */
export async function anmeldeCodeErzeugen(ctx, db, { client, redirect_uri, code_challenge = null }, konten) {
  if (!ctx.benutzer.sid || ctx.rechte.geraet) throw verbotenFehler('Nur aus einer Anmeldung mit Passwort', 'nur_sitzung');
  const a = await appFuerRuecksprung(db, { client, redirect_uri });
  if (NUR_SUPER_ADMIN.has(a.schluessel) && !ctx.rechte.super_admin) throw verbotenFehler('Diese Oberfläche ist nur für Super-Admins', 'nur_super_admin');
  const konto = await konten.kontoLizenzen(db, ctx.benutzer.id, ctx.jetzt);
  // Apps ohne Lizenzauslieferung (lizenz_arten = leer, z. B. die Stammdaten-Konsole) brauchen keine Prüfer-PIN
  if (a.lizenz_arten?.length !== 0 && konto.lizenzen.includes('kyu_pruefer') && !konto.pinGesetzt) throw konfliktFehler('Bitte zuerst eine Prüfer-PIN festlegen', 'pin_pflicht');
  const code = neuesToken();
  await daten.codesAufraeumen(db, ctx.jetzt);
  await daten.codeAnlegen(db, {
    codeHash: sha256(code), benutzerId: ctx.benutzer.id, familieId: ctx.benutzer.sid, anwendungId: a.id, redirectUri: redirect_uri,
    codeChallenge: code_challenge, laeuftAbAm: new Date(ctx.jetzt.getTime() + CODE_MS), jetzt: ctx.jetzt,
  });
  return { code, laeuft_ab_in: CODE_MS / 1000 };
}

/** Öffentlich: Code gegen Tokens der App tauschen (Antwort wie POST /auth/login mit client_typ app). */
export async function anmeldeCodeEinloesen(ctx, db, { client, code, redirect_uri, code_verifier = null, client_secret = null }, konten) {
  const ungueltig = () => ungueltigFehler('Code ungültig, abgelaufen oder schon eingelöst', 'code_ungueltig');
  const a = await daten.anwendungFuerAnmeldung(db, client);
  if (!a) throw ungueltig();
  // Erst verbrauchen (eigene Anweisung, sofort wirksam): auch ein gescheiterter Versuch entwertet den Code
  const z = await daten.codeEinloesen(db, { codeHash: sha256(code), jetzt: ctx.jetzt });
  if (!z || z.anwendung_id !== a.id || z.redirect_uri !== redirect_uri) throw ungueltig();
  if (z.code_challenge && (!code_verifier || pkceS256(code_verifier) !== z.code_challenge)) throw ungueltig();
  if (client_secret) {
    if (!a.client_geheimnis_hash || !(await geheimnisPruefen(a.client_geheimnis_hash, client_secret))) throw nichtAngemeldetFehler('Client-Anmeldung fehlgeschlagen', 'client_ungueltig');
  } else if (!z.code_challenge) throw ungueltig();
  return inTransaktion(db, (c) => konten.ausstellen(c, { benutzerId: z.benutzer_id, familieId: z.familie_id, anwendung: a.schluessel }));
}

/** Eigener PIN-Stand: Lizenz, Pflicht, Hash (argon2id, PHC-Format) für die Offline-Prüfung in der App. */
export async function prueferPinLesen(ctx, db, _args, konten) {
  const konto = await konten.kontoLizenzen(db, ctx.benutzer.id, ctx.jetzt);
  const b = await daten.prueferPinLesen(db, ctx.benutzer.id);
  const lizenz = konto.lizenzen.includes('kyu_pruefer');
  return { kyu_pruefer: lizenz, pin_pflicht: lizenz && !b.pruefer_pin_hash, gesetzt: !!b.pruefer_pin_hash, pin_hash: b.pruefer_pin_hash, geaendert_am: b.pruefer_pin_geaendert_am };
}

/** PIN festlegen oder ändern: 4–8 Ziffern, nur mit dem Passwort des Kontos; gespeichert wird nur der Hash. */
export async function prueferPinSetzen(ctx, db, { pin, passwort }) {
  if (!ctx.benutzer.sid || ctx.rechte.geraet) throw verbotenFehler('Nur aus einer Anmeldung mit Passwort', 'nur_sitzung');
  if (!PRUEFER_PIN_RE.test(pin)) throw ungueltigFehler('Die PIN besteht aus 4 bis 8 Ziffern', 'pin_ungueltig');
  const b = await daten.prueferPinLesen(db, ctx.benutzer.id);
  if (!b || !(await geheimnisPruefen(b.passwort_hash, passwort))) throw nichtAngemeldetFehler('Passwort falsch', 'passwort_falsch');
  await daten.prueferPinSetzen(db, { id: ctx.benutzer.id, hash: await geheimnisHashen(pin), jetzt: ctx.jetzt });
  return { gesetzt: true, geaendert_am: ctx.jetzt };
}

/** Prüfer des Vereins mit PIN-Hash für den Offline-Betrieb des Kyu-Managers (wer die Mitglieder des Vereins lesen darf). */
export async function prueferDesVereins(ctx, db, { verein_id }, konten) {
  await verlangeAuf(ctx, db, 'mitglieder:LESEN', { vereine: [verein_id], person: { aktiv: true, rang: null, lizenzen: [] } });
  return { pruefer: await konten.prueferImVerein(db, verein_id, ctx.jetzt) };
}

/* Import-Auftrag auf Abruf (Hajime Pro, Bereich Teilnehmer): Trainer und Admins des Vereins holen einen Einmal-Auftrag für die
   Browser-Erweiterung, die DokuMe liest und die Daten mit dem Kopf X-Dokume-Import an POST /mitglieder/import-dokume schickt. */
const importZiel = (verein_id) => ({ vereine: [verein_id], person: { aktiv: true, rang: null, lizenzen: [] } });

export async function dokumeImportAuftrag(ctx, db, { verein_id }) {
  if (ctx.kontext?.art !== 'verein' || ctx.kontext.id !== verein_id || !ctx.benutzer?.id) throw nichtGefundenFehler();
  await verlangeAuf(ctx, db, 'mitglieder:LESEN', importZiel(verein_id));
  const profil = await org.dokumeProfilLesen(db, verein_id);
  if (!profil) throw konfliktFehler('Der Verein ist noch nicht mit DokuMe verknüpft – bitte zuerst in Kyu-Manager oder Dojo abgleichen', 'dokume_verein_unbekannt');
  const jetzt = ctx.jetzt.getTime();
  for (const [k, a] of importAuftraege) if (a.bis < jetzt) importAuftraege.delete(k);
  if (importAuftraege.size >= REG_MAX) throw zuVieleFehler('Zu viele offene Aufträge – bitte später erneut');
  const auftrag = neuesToken();
  const bis = jetzt + IMPORT_GUELTIG_MS;
  importAuftraege.set(sha256(auftrag), { verein_id, profil, benutzer_id: ctx.benutzer.id, bis });
  return { import_auftrag: auftrag, gueltig_bis: new Date(bis).toISOString(), profil };
}

/** Zeitpunkt des letzten DokuMe-Imports (die wartende App erkennt daran, dass der Abgleich durch ist) */
export async function dokumeImportStand(ctx, db, { verein_id }) {
  if (ctx.kontext?.art !== 'verein' || ctx.kontext.id !== verein_id) throw nichtGefundenFehler();
  await verlangeAuf(ctx, db, 'mitglieder:LESEN', importZiel(verein_id));
  const am = await org.dokumeImportStand(ctx, db, { verein_id });
  return { dokume_import_am: am ? new Date(am).toISOString() : null };
}

// ---- Super-Admin-Konsole (module/admin): Benutzer, Super-Admins, Anwendungen je Verein ----
const namenVon = (b) => [b.vorname, b.nachname].filter(Boolean).join(' ') || b.benutzername;
const adminSicht = (b, z = []) => ({
  id: b.id, benutzername: b.benutzername, name: namenVon(b), email: b.email, aktiv: b.aktiv, super_admin: b.ist_super_admin, zwei_faktor: b.zwei_faktor,
  zuletzt_angemeldet: b.letzte_anmeldung_am, erstellt_am: b.erstellt_am, zugehoerigkeiten: z.map((x) => ({ verein_id: x.verein_id, rolle: x.rolle })),
});

/** Benutzer mit freigegebenen Vereinszugehörigkeiten; `ids` begrenzt auf bestimmte Benutzer. */
export async function adminBenutzerLesen(ctx, db, { suche = null, ids = null, limit = 50, offset = 0 }) {
  nurSuperAdmin(ctx);
  const { eintraege, gesamt } = await daten.adminBenutzer(db, { suche, ids, limit, offset });
  const z = eintraege.length ? await daten.adminZugehoerigkeiten(db, eintraege.map((b) => b.id)) : [];
  return { eintraege: eintraege.map((b) => adminSicht(b, z.filter((x) => x.benutzer_id === b.id))), gesamt };
}
export const adminAdminsJeVerein = async (ctx, db, { verein_ids }) => {
  nurSuperAdmin(ctx);
  return verein_ids.length ? (await daten.adminsJeVerein(db, verein_ids)).map((a) => ({ verein_id: a.verein_id, id: a.benutzer_id, name: namenVon(a) })) : [];
};
export async function adminZaehlen(ctx, db) {
  nurSuperAdmin(ctx);
  return { benutzer: await daten.benutzerZaehlen(db), einladungen_offen: await daten.offeneEinladungen(db, ctx.jetzt) };
}
/** Registrierte (aktive) Anwendungen je Verein: [{ verein_id, schluessel }]; ohne verein_ids alle. */
export async function adminAnwendungenJeVerein(ctx, db, { verein_ids = null }) {
  nurSuperAdmin(ctx);
  return daten.anwendungenJeVerein(db, verein_ids);
}
export async function adminBenutzerNamen(ctx, db, { ids }) {
  nurSuperAdmin(ctx);
  return new Map((ids.length ? await daten.benutzerNamen(db, ids) : []).map((b) => [b.id, namenVon(b)]));
}

export async function superAdminsLesen(ctx, db) {
  nurSuperAdmin(ctx);
  const liste = await daten.superAdmins(db);
  return { eintraege: liste.map((b) => adminSicht(b)), gesamt: liste.length };
}

/** Ernennen: der Aufrufer (Modul admin) hat die Sitzung auf den zweiten Faktor geprüft. */
export const superAdminErnennen = (ctx, db, { benutzer_id, grund }) => inTransaktion(db, async (c) => {
  nurSuperAdmin(ctx);
  if (!grund?.trim()) throw ungueltigFehler('Der Grund fehlt');
  await daten.superAdminsSperren(c);
  const b = await daten.benutzerFuerAdmin(c, benutzer_id);
  if (!b || !b.aktiv) throw nichtGefundenFehler('Benutzer nicht gefunden');
  if (b.ist_super_admin) throw konfliktFehler('Der Benutzer ist schon Super-Admin', 'schon_super_admin');
  await daten.superAdminSetzen(c, { id: benutzer_id, wert: true, von: ctx.benutzer.id });
  await audit.schreiben(ctx, c, { aktion: 'super_admin_ernannt', objekt_art: 'benutzer', objekt_id: benutzer_id, alt: { super_admin: false }, neu: { super_admin: true }, grund });
  return adminSicht({ ...b, ist_super_admin: true });
});

/** Der letzte Super-Admin bleibt (409); sich selbst entzieht man nur, wenn noch ein weiterer aktiver existiert. */
export const superAdminEntziehen = (ctx, db, { benutzer_id, grund }) => inTransaktion(db, async (c) => {
  nurSuperAdmin(ctx);
  if (!grund?.trim()) throw ungueltigFehler('Der Grund fehlt');
  // Sich selbst entzieht niemand das Recht: das erledigt immer ein anderer Super-Admin
  if (benutzer_id === ctx.benutzer.id) throw konfliktFehler('Das eigene Super-Admin-Recht kann nicht entzogen werden', 'selbst_entziehen');
  const alle = await daten.superAdminsSperren(c);
  const b = await daten.benutzerFuerAdmin(c, benutzer_id);
  if (!b || !b.ist_super_admin) throw nichtGefundenFehler('Benutzer ist kein Super-Admin');
  if (!alle.some((x) => x.id !== benutzer_id && x.aktiv)) throw konfliktFehler('Der letzte Super-Admin kann nicht entzogen werden', 'letzter_super_admin');
  await daten.superAdminSetzen(c, { id: benutzer_id, wert: false, von: ctx.benutzer.id });
  await audit.schreiben(ctx, c, { aktion: 'super_admin_entzogen', objekt_art: 'benutzer', objekt_id: benutzer_id, alt: { super_admin: true }, neu: { super_admin: false }, grund });
  return adminSicht({ ...b, ist_super_admin: false });
});

/** Ziel der Ansicht als Benutzer: aktives Konto, kein Super-Admin. */
export async function ansichtZielPruefen(ctx, db, { benutzer_id }) {
  nurSuperAdmin(ctx);
  const { eintraege } = await daten.adminBenutzer(db, { suche: null, ids: [benutzer_id], limit: 1, offset: 0 });
  const b = eintraege[0];
  if (!b || !b.aktiv) throw nichtGefundenFehler('Benutzer nicht gefunden');
  if (b.ist_super_admin) throw verbotenFehler('Super-Admins lassen sich nicht ansehen', 'konto_geschuetzt');
  return adminSicht(b);
}
export async function anwendungsAdresse(ctx, db, { schluessel }) {
  nurSuperAdmin(ctx);
  return (await daten.anwendungLesen(db, schluessel)) ?? null;
}

/** Anzahl der Konten mit gültigem Lernzugang im Verein (Portal-Kachel Training & Prüfung); Recht mitglieder:LESEN (Lernzugänge gehören zu Mitgliedern). */
export async function lernzugaengeAnzahl(ctx, db, { verein_id }) {
  await verlangeAuf(ctx, db, 'mitglieder:LESEN', { vereine: [verein_id] });
  return daten.lernzugaengeZaehlen(db, { vereinId: verein_id, jetzt: ctx.jetzt });
}

// ---- Portal (hajime-pro.de): Module des Vereins buchen und abbestellen ----
/** Anwendungen, die ein Verein im Portal selbst buchen kann (Dan-Manager und Konsole nicht). */
export const BUCHBARE_MODULE = Object.freeze(['dojo-master-pro', 'hajime-pro', 'kyu-manager-pro']);

/** Herkünfte (Origin) der buchbaren Anwendungen: das Portal fragt deren Übersichten direkt im Browser ab (CSP connect-src). */
export async function moduleHerkuenfte(db) {
  const alle = await daten.anwendungenLesen(db);
  const h = new Set();
  for (const a of alle) if (BUCHBARE_MODULE.includes(a.schluessel) && a.aktiv && a.url) { try { h.add(new URL(a.url).origin); } catch { /* keine gültige Adresse */ } }
  return [...h].sort();
}

/** Freigegebene Vereine des angemeldeten Kontos mit Rolle. */
export async function eigeneVereine(ctx, db) {
  if (!ctx.benutzer) throw nichtGefundenFehler();
  return daten.eigeneVereine(db, ctx.benutzer.id);
}
/**
 * Gebuchte Module (Freigaben) und Adressen der buchbaren Anwendungen eines Vereins, dem das Konto angehört.
 * Eine Anwendung für alle (anwendungen.fuer_alle, heute Turniere & Events) ist immer aktiv: nicht buchbar, ohne Monatspreis.
 */
export async function vereinsModuleLesen(ctx, db, { verein_id }) {
  if (!ctx.benutzer || !(await daten.freigegebeneVereine(db, ctx.benutzer.id)).includes(verein_id)) throw nichtGefundenFehler();
  const gebucht = new Set((await daten.anwendungenJeVerein(db, [verein_id])).map((a) => a.schluessel));
  const alle = await daten.anwendungenLesen(db);
  return BUCHBARE_MODULE.map((s) => alle.find((a) => a.schluessel === s)).filter((a) => a?.aktiv)
    .map((a) => ({ schluessel: a.schluessel, url: a.url ?? null, gebucht: a.fuer_alle || gebucht.has(a.schluessel), immer_aktiv: a.fuer_alle }));
}
/** Setzt die gebuchten Module eines Vereins (Recht vereine:AENDERN im Verein); jede Änderung mit Audit. Immer aktive Module bleiben unberührt. */
export async function vereinsModuleSetzen(ctx, db, { verein_id, module }) {
  if (module.some((m) => !BUCHBARE_MODULE.includes(m))) throw ungueltigFehler('Unbekanntes Modul', 'modul_unbekannt');
  await verlangeAuf(ctx, db, 'vereine:AENDERN', { vereine: [verein_id] });
  return schreibeA(db, async (c) => {
    const aenderungen = [];
    for (const schluessel of BUCHBARE_MODULE) {
      const a = await daten.anwendungSperren(c, schluessel);
      if (!a || !a.aktiv || a.fuer_alle) continue;
      const buchen = module.includes(schluessel);
      const geaendert = buchen ? await daten.freigabeSetzen(c, { anwendungId: a.id, vereinId: verein_id }) : await daten.freigabeEntfernen(c, { anwendungId: a.id, vereinId: verein_id });
      if (!geaendert) continue;
      aenderungen.push({ anwendung: schluessel, gebucht: buchen });
      await audit.schreiben(ctx, c, { aktion: buchen ? 'recht_vergeben' : 'recht_entzogen', objekt_art: 'anwendung_freigabe', objekt_id: a.id, [buchen ? 'neu' : 'alt']: { anwendung: schluessel, verein_id, quelle: 'portal' } });
    }
    return { verein_id, aenderungen };
  });
}
