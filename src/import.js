// Mitglieder-Import aus dem DJB-Portal-Export (CSV mit „;“ oder xlsx, Blatt „Members“, gleiche Spalten).
// Übernommen werden Mitglieder, Graduierungen (Spalten „n. Kyu/Dan … Nr./Datum“) und Lizenzen. Bewusst NICHT übernommen
// (gehören dem Abrechnungs-Tool bzw. werden zentral nicht gebraucht): Kontoinhaber, IBAN, Abbuchungsintervall, Anmelde-Datum,
// Beitragsart, Bemerkung, führender Verein, Erste-Hilfe-Datum und -Scan, Führungszeugnis-Scan, Passfoto.
// Gemeinsamer Schlüssel zum Abrechnungs-Tool ist die DJB-ID (mitglieder.djb_id).
import readXlsx from 'read-excel-file/node';
import { badRequest, fehler } from './errors.js';

/* ---------- Einlesen ---------- */

/** CSV (Trenner „;“, Anführungszeichen mit "" als Escape, Zeilenumbrüche in Feldern erlaubt) → Array von Zeilen. */
export function parseCsv(text) {
  const t = text.replace(/^﻿/, '');
  const zeilen = []; let zeile = []; let feld = ''; let inQ = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (inQ) {
      if (c === '"') { if (t[i + 1] === '"') { feld += '"'; i++; } else inQ = false; } else feld += c;
    } else if (c === '"') inQ = true;
    else if (c === ';') { zeile.push(feld); feld = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      zeile.push(feld); feld = '';
      zeilen.push(zeile); zeile = [];
    } else feld += c;
  }
  if (feld !== '' || zeile.length) { zeile.push(feld); zeilen.push(zeile); }
  return zeilen;
}

export async function parseXlsx(buffer) {
  let blaetter;
  try { blaetter = await readXlsx(buffer); } catch { throw badRequest('Die Datei ist keine gültige xlsx-Datei', 'datei_ungueltig'); }
  // je nach Version: Array von Zeilen oder [{ sheet, data }]
  if (blaetter.length && !Array.isArray(blaetter[0])) {
    const b = blaetter.find((x) => x.sheet === 'Members') || blaetter[0];
    return b.data;
  }
  return blaetter;
}

/** Zeilen (erste = Kopf) → Objekte mit Kopfnamen. Leere Zeilen entfallen; `zeile` = Zeilennummer in der Datei (1 = Kopf). */
export function alsObjekte(zeilen) {
  if (!zeilen.length) throw badRequest('Die Datei ist leer', 'datei_leer');
  const kopf = zeilen[0].map((k) => String(k ?? '').trim());
  if (!kopf.includes('Nachname') || !kopf.includes('Vorname')) {
    throw badRequest('Das ist kein DJB-Mitgliederexport (Spalten „Nachname“ und „Vorname“ fehlen)', 'datei_ungueltig');
  }
  const out = [];
  zeilen.slice(1).forEach((z, i) => {
    if (z.every((c) => c === null || c === undefined || String(c).trim() === '')) return;
    const o = { _zeile: i + 2 };
    kopf.forEach((k, j) => { if (k) o[k] = z[j] ?? null; });
    out.push(o);
  });
  return { kopf, zeilen: out };
}

/* ---------- Umwandeln ---------- */

const text = (v) => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
};

function datum(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? undefined : v.toISOString().slice(0, 10);
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  let [j, mo, d] = m ? [m[1], m[2], m[3]] : [];
  if (!m && (m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s))) [d, mo, j] = [m[1].padStart(2, '0'), m[2].padStart(2, '0'), m[3]];
  if (!j) return undefined;
  const t = new Date(Date.UTC(+j, +mo - 1, +d));
  return t.getUTCFullYear() === +j && t.getUTCMonth() === +mo - 1 && t.getUTCDate() === +d ? `${j}-${mo}-${d}` : undefined;
}

const GESCHLECHT = { maennlich: 'm', männlich: 'm', m: 'm', weiblich: 'w', w: 'w', divers: 'd', d: 'd' };
const LAENDER = {
  deutschland: 'DE', deutsch: 'DE', d: 'DE', oesterreich: 'AT', österreich: 'AT', schweiz: 'CH', ukraine: 'UA', украина: 'UA',
  niederlande: 'NL', polen: 'PL', frankreich: 'FR', italien: 'IT', tuerkei: 'TR', türkei: 'TR',
};

const LIZENZEN = [
  { spalte: 'eFZ Prüfer', art: 'efz_pruefer', bezeichnung: 'eFZ Prüfer' },
  { spalte: 'Ehrenkodex des Deutschen Judo-Bund e.V.', art: 'ehrenkodex', bezeichnung: 'Ehrenkodex DJB' },
  { spalte: 'Erweitertes Führungszeugnis', art: 'sonstige', bezeichnung: 'Erweitertes Führungszeugnis' },
  { spalte: 'Graduierungslizenz - NW', art: 'graduierungslizenz', bezeichnung: 'Graduierungslizenz – NW' },
  { spalte: 'Judopass', art: 'judopass', bezeichnung: null },
  { spalte: 'Wettkampflizenz', art: 'wettkampflizenz', bezeichnung: null },
];
const GRAD_RE = /^(\d+)\. (Kyu|Dan)(?: - .+?)? (Nr\.|Datum)$/;

/** Eine Zeile → { mitglied, graduierungen, lizenzen, warnungen } oder { fehler, warnungen }. */
export function wandleZeile(o, kopf) {
  const warnungen = []; const fehler = [];
  const vorname = text(o.Vorname); const nachname = text(o.Nachname);
  if (!vorname || !nachname) fehler.push('Vor- oder Nachname fehlt');
  const geb = datum(o.Geburtsdatum);
  if (geb === undefined) fehler.push(`Geburtsdatum nicht lesbar: „${o.Geburtsdatum}“`);
  const g = text(o.Geschlecht);
  const geschlecht = g ? GESCHLECHT[g.toLowerCase()] : null;
  if (g && !geschlecht) warnungen.push(`Geschlecht „${g}“ unbekannt`);

  const landRoh = text(o.Land);
  let land = null;
  if (landRoh) {
    land = /^[A-Za-z]{2}$/.test(landRoh) ? landRoh.toUpperCase() : LAENDER[landRoh.toLowerCase()] || null;
    if (!land) warnungen.push(`Land „${landRoh}“ unbekannt – DE angenommen`);
  }
  let plz = text(o.PLZ);
  if (plz && /^\d{4}$/.test(plz) && (!land || land === 'DE')) plz = plz.padStart(5, '0'); // xlsx verliert führende Nullen
  const mail = text(o.Email)?.toLowerCase() || null;
  if (mail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) warnungen.push(`E-Mail-Adresse „${mail}“ ungültig – nicht übernommen`);

  const mitglied = {
    djb_id: text(o.ID), vorname, nachname, geburtsdatum: geb, geschlecht, nationalitaet: text(o.Nationalität),
    strasse: text(o['Straße']), plz, ort: text(o.Ort), land, email: mail && !warnungen.some((w) => w.startsWith('E-Mail')) ? mail : null,
    telefon: text(o.Telefon),
  };

  const grad = new Map();
  for (const k of kopf) {
    const m = GRAD_RE.exec(k);
    if (!m) continue;
    const art = m[1] && m[2] === 'Kyu' ? 'kyu' : 'dan'; const stufe = +m[1];
    if (!(art === 'kyu' ? stufe >= 1 && stufe <= 9 : stufe >= 1 && stufe <= 10)) continue;
    const key = `${art}${stufe}`;
    const e = grad.get(key) || { art, stufe, urkunden_nr: null, datum: null };
    if (m[3] === 'Nr.') e.urkunden_nr = text(o[k]);
    else {
      const d = datum(o[k]);
      if (d === undefined) warnungen.push(`${stufe}. ${m[2]}: Datum nicht lesbar`); else e.datum = d;
    }
    grad.set(key, e);
  }
  const graduierungen = [...grad.values()].filter((e) => e.urkunden_nr || e.datum);

  const lizenzen = [];
  for (const l of LIZENZEN) {
    const nummer = text(o[`${l.spalte} Nr.`]); const bis = datum(o[`${l.spalte} gültig bis`]);
    if (bis === undefined) warnungen.push(`${l.spalte}: Gültigkeit nicht lesbar`);
    if (nummer || bis) lizenzen.push({ art: l.art, bezeichnung: l.bezeichnung, nummer, gueltig_bis: bis || null, ausgestellt_am: null });
  }
  if (fehler.length) return { fehler, warnungen };
  return { mitglied, graduierungen, lizenzen, warnungen };
}

/* ---------- Schreiben ---------- */

/**
 * Importiert in einen Verein (innerhalb der Transaktion des Aufrufers). Vorhandene Mitglieder werden über die DJB-ID erkannt und
 * nur mit nicht-leeren Werten aktualisiert (nichts wird geleert). Liefert den Bericht.
 */
export async function importiere(db, vereinId, { kopf, zeilen }, benutzerId) {
  await db.query('select pg_advisory_xact_lock(hashtext($1))', [`import:${vereinId}`]);
  const bericht = {
    zeilen: zeilen.length,
    mitglieder: { neu: 0, aktualisiert: 0, fehler: 0 }, graduierungen: 0, lizenzen: 0,
    fehler: [], warnungen: [], konflikte: [],
  };
  let nr = (await db.query('select coalesce(max(mitgliedsnr), 0) as n from mitglieder where verein_id = $1', [vereinId])).rows[0].n;
  const gesehen = new Set();
  for (const o of zeilen) {
    const r = wandleZeile(o, kopf);
    for (const w of r.warnungen) bericht.warnungen.push({ zeile: o._zeile, meldung: w });
    if (r.fehler) { bericht.mitglieder.fehler++; for (const f of r.fehler) bericht.fehler.push({ zeile: o._zeile, meldung: f }); continue; }
    const m = r.mitglied;
    if (m.djb_id) {
      if (gesehen.has(m.djb_id)) { bericht.mitglieder.fehler++; bericht.fehler.push({ zeile: o._zeile, meldung: `ID ${m.djb_id} kommt mehrfach in der Datei vor` }); continue; }
      gesehen.add(m.djb_id);
    }
    const vorhanden = m.djb_id
      ? (await db.query('select id from mitglieder where verein_id = $1 and djb_id = $2 and geloescht_am is null', [vereinId, m.djb_id])).rows[0]
      : null;
    let mitgliedId;
    if (vorhanden) {
      mitgliedId = vorhanden.id;
      await db.query(
        `update mitglieder set vorname = $2, nachname = $3, geburtsdatum = coalesce($4, geburtsdatum), geschlecht = coalesce($5, geschlecht),
            nationalitaet = coalesce($6, nationalitaet), strasse = coalesce($7, strasse), plz = coalesce($8, plz), ort = coalesce($9, ort),
            land = coalesce($10, land), email = coalesce($11, email), telefon = coalesce($12, telefon), geaendert_am = now(), geaendert_von = $13
          where id = $1`,
        [mitgliedId, m.vorname, m.nachname, m.geburtsdatum, m.geschlecht, m.nationalitaet, m.strasse, m.plz, m.ort, m.land, m.email, m.telefon, benutzerId]);
      bericht.mitglieder.aktualisiert++;
    } else {
      // Treffer nur nach Name und Geburtsdatum: nie automatisch zusammenführen, sondern auf die Konfliktliste (FR-79)
      const aehnlich = m.geburtsdatum ? (await db.query(
        `select id from mitglieder where verein_id = $1 and lower(vorname) = lower($2) and lower(nachname) = lower($3) and geburtsdatum = $4
            and geloescht_am is null and anonymisiert_am is null and (djb_id is null or djb_id is distinct from $5) limit 1`,
        [vereinId, m.vorname, m.nachname, m.geburtsdatum, m.djb_id])).rows[0] : null;
      if (aehnlich) {
        await db.query(
          `insert into import_konflikte (quelle, verein_id, quelle_ref, zeile, vorname, nachname, geburtsdatum, kandidat_mitglied_id) values ('djb-import',$1,$2,$3,$4,$5,$6,$7)`,
          [vereinId, m.djb_id, o._zeile, m.vorname, m.nachname, m.geburtsdatum, aehnlich.id]);
        bericht.konflikte.push({ zeile: o._zeile, djb_id: m.djb_id, mitglied_id: aehnlich.id });
        continue;
      }
      nr += 1;
      mitgliedId = (await db.query(
        `insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, geburtsdatum, geschlecht, nationalitaet, strasse, plz, ort, land, email,
                                 telefon, djb_id, geaendert_von)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11,'DE'),$12,$13,$14,$15) returning id`,
        [vereinId, nr, m.vorname, m.nachname, m.geburtsdatum, m.geschlecht, m.nationalitaet, m.strasse, m.plz, m.ort, m.land, m.email, m.telefon,
          m.djb_id, benutzerId])).rows[0].id;
      bericht.mitglieder.neu++;
    }
    for (const gr of r.graduierungen) {
      await db.query(
        `insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, urkunden_nr, quelle, geaendert_von)
         values ($1,$2,$3,$4,$5,$6,'import',$7)
         on conflict (mitglied_id, art, stufe) where geloescht_am is null and zurueckgenommen_am is null do update set datum = coalesce(excluded.datum, graduierungen.datum),
           urkunden_nr = coalesce(excluded.urkunden_nr, graduierungen.urkunden_nr), geloescht_am = null, geaendert_am = now(), geaendert_von = excluded.geaendert_von`,
        [vereinId, mitgliedId, gr.art, gr.stufe, gr.datum, gr.urkunden_nr, benutzerId]);
      bericht.graduierungen++;
    }
    for (const l of r.lizenzen) {
      const alt = (await db.query(
        `select id from lizenzen where mitglied_id = $1 and art = $2 and coalesce(bezeichnung, '') = coalesce($3, '') and geloescht_am is null`,
        [mitgliedId, l.art, l.bezeichnung])).rows[0];
      if (alt) {
        await db.query(
          `update lizenzen set nummer = coalesce($2, nummer), gueltig_bis = coalesce($3, gueltig_bis), ausgestellt_am = coalesce($4, ausgestellt_am),
              geaendert_am = now(), geaendert_von = $5 where id = $1`,
          [alt.id, l.nummer, l.gueltig_bis, l.ausgestellt_am, benutzerId]);
      } else {
        await db.query(
          `insert into lizenzen (verein_id, mitglied_id, art, bezeichnung, nummer, gueltig_bis, ausgestellt_am, geaendert_von)
           values ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [vereinId, mitgliedId, l.art, l.bezeichnung, l.nummer, l.gueltig_bis, l.ausgestellt_am, benutzerId]);
      }
      bericht.lizenzen++;
    }
  }
  return bericht;
}

/* ---------- Direkt aus DokuMe (DJB-Portal) ----------
   Dieselben Daten wie der Export „Mitglieder“ im DJB-Portal, aber über die Aufrufe der DokuMe-Weboberfläche (inoffiziell; Entscheidung
   des Vereins 2026-12-03, siehe Kyu-Manager-Pro docs/PLAN-dokume-abgleich.md). Das Passwort wird nie gespeichert; statt Benutzer/Passwort
   kann eine App auch ihr DokuMe-Zugriffstoken der laufenden Sitzung übergeben. */
export const DOKUME_API = 'https://api.dokume.net';
const DOKUME_WEB_CLIENT = Buffer.from('dokume:dokumepasswort').toString('base64'); // eingebaut in der DokuMe-Weboberfläche
const DF = { vorname: 'field_10459', nachname: 'field_10461', geburtsdatum: 'field_10465', lizenzen: 'field_0_2_LICENSE' };

async function dokumeJson(res) {
  const j = await Promise.resolve(res.json()).catch(() => null);
  if (res.status === 401 || j?.MESSAGE === 'OAuth verification failed') throw fehler(401, 'DokuMe-Anmeldung abgelaufen oder ungültig', 'dokume_anmelden');
  if (!res.ok) throw fehler(502, `DokuMe antwortet mit Status ${res.status}`, 'dokume_fehler');
  return j;
}

/** Anmeldung → Zugriffstoken */
export async function dokumeAnmelden({ benutzer, passwort, fetch: f = fetch, url = DOKUME_API }) {
  let res;
  try {
    res = await f(`${url}/functions.php/oauth2/login`, {
      method: 'POST', headers: { authorization: `Basic ${DOKUME_WEB_CLIENT}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: benutzer, password: passwort, grant_type: 'password', LANG: 'de' }).toString(),
    });
  } catch (e) {
    throw fehler(502, `DokuMe nicht erreichbar (${e.message})`, 'dokume_fehler');
  }
  const j = await Promise.resolve(res.json()).catch(() => null);
  if (!res.ok || !j?.access_token) throw fehler(401, 'DokuMe-Anmeldung fehlgeschlagen (Benutzer oder Passwort falsch?)', 'dokume_login');
  return j.access_token;
}

async function dokumeAufruf({ token, profil, pfad, fetch: f = fetch, url = DOKUME_API }) {
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
  if (profil) headers['X-DOKUME-PROFILEID'] = String(profil);
  let res;
  try { res = await f(`${url}/${pfad}${pfad.includes('?') ? '&' : '?'}include_data=true`, { headers }); } catch (e) {
    throw fehler(502, `DokuMe nicht erreichbar (${e.message})`, 'dokume_fehler');
  }
  const j = await dokumeJson(res);
  if (j && j.SUCCESS === false) throw fehler(502, `DokuMe: ${typeof j.MESSAGE === 'string' ? j.MESSAGE : 'Fehler'}`, 'dokume_fehler');
  return j ? j.MESSAGE : null;
}

/** Vereine des DokuMe-Kontos (Profile mit Prüfungsverwaltung) → [{ profil, name }] */
export async function dokumeVereine({ token, fetch: f, url }) {
  const roh = await dokumeAufruf({ token, pfad: 'functions.php/groups', fetch: f, url });
  const out = [];
  for (const g of Array.isArray(roh) ? roh : Object.values(roh || {})) {
    const id = Number(typeof g.USERINTERFACE_ID === 'object' ? g.USERINTERFACE_ID?.ID : g.USERINTERFACE_ID);
    if (!id || out.some((v) => v.profil === id)) continue;
    const info = await dokumeAufruf({ token, profil: id, pfad: 'protected.php/general/access/info', fetch: f, url }).catch(() => null);
    if (!(info?.APPS || []).some((a) => a.LINK === 'licenses_reviews')) continue;
    out.push({ profil: id, name: text(g.NAME) || text(info?.NAME) || `Verein ${id}` });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

/**
 * Export „Mitglieder“ der DokuMe-Mitgliederverwaltung (wie Menü „Export XLSX“, aktive Mitglieder) → { kopf, zeilen } wie der Datei-Import.
 * Enthält je Graduierung Nr. und Datum (historische Prüfungsdaten) sowie die Lizenzen. Große Vereine bekommen von DokuMe statt der Datei
 * „queued“ (Download-Link später per Benachrichtigung) → null, ebenso bei Fehlern; der Aufrufer nimmt dann die Mitgliederliste ohne Daten.
 */
export async function dokumeExport({ token, profil, fetch: f = fetch, url = DOKUME_API }) {
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  if (profil) headers['X-DOKUME-PROFILEID'] = String(profil);
  let res;
  try {
    res = await f(`${url}/protected.php/club_management/member/export`, { method: 'POST', headers, body: JSON.stringify({ ACTIVE: 1, format: 'xlsx', lang: 'de' }) });
  } catch (e) {
    return null; // Export ist nur eine Verbesserung: ohne ihn weiter mit der Mitgliederliste
  }
  if (res.status === 401) throw fehler(401, 'DokuMe-Anmeldung abgelaufen oder ungültig', 'dokume_anmelden');
  if (!res.ok || (res.headers?.get?.('content-type') || '').includes('application/json')) return null; // Fehler oder „queued“
  const typ = res.headers?.get?.('content-type') || '';
  try {
    if (typ.includes('csv')) return alsObjekte(parseCsv(await res.text()));
    return alsObjekte(await parseXlsx(Buffer.from(await res.arrayBuffer())));
  } catch { return null; }
}

/** Profil des DJB als Anbieter: das Guthaben des Vereins liegt „bei“ diesem Kunden (fest in der DokuMe-Weboberfläche). */
const DJB_ANBIETER = 48958;

/**
 * Guthaben des DokuMe-Vereins (Menü „Guthaben“: Kyumarken, 8.-Kyu-Marken, Beitragsmarken je Jahr …) → [{ schluessel, produkt_id, name, zusatz, menge, roh }].
 * zusatz = Jahr bzw. Beschreibung, falls DokuMe eines mitliefert.
 */
export async function dokumeGuthaben({ token, profil, fetch: f, url }) {
  const liste = await dokumeAufruf({ token, profil, pfad: `protected.php/billing/finance/customer/balance/at/${DJB_ANBIETER}`, fetch: f, url });
  const out = new Map();
  for (const b of Array.isArray(liste) ? liste : Object.values(liste || {})) {
    const p = b && typeof b.PRODUCT_ID === 'object' ? b.PRODUCT_ID : {};
    const name = text(p.NAME) || text(b?.NAME);
    if (!name) continue;
    const produkt = text(p.ID) || text(typeof b?.PRODUCT_ID !== 'object' ? b?.PRODUCT_ID : '') || null;
    // Zusatz: Jahr/Beschreibung, wie es DokuMe unter dem Namen zeigt (Feldname nicht dokumentiert → bekannte Kandidaten)
    const kandidat = [b.YEAR, b.VALID_YEAR, p.YEAR, p.VALID_YEAR, b.DESCRIPTION, p.DESCRIPTION, b.SUBTITLE, p.SUBTITLE].map(text).find((x) => x && x !== name);
    const zusatz = kandidat || null;
    const schluessel = `${produkt || name}${zusatz ? `|${zusatz}` : ''}`;
    const alt = out.get(schluessel);
    const menge = Number(b.BALANCE) || 0;
    out.set(schluessel, { schluessel, produkt_id: produkt, name, zusatz, menge: (alt ? alt.menge : 0) + menge, roh: alt ? [].concat(alt.roh, b) : b });
  }
  return [...out.values()];
}

/** Guthaben des Vereins vollständig ersetzen (eine Transaktion des Aufrufers) → Anzahl Arten */
export async function guthabenSpeichern(db, vereinId, liste) {
  await db.query('delete from vereins_guthaben where verein_id = $1 and not (schluessel = any($2::text[]))', [vereinId, liste.map((g) => g.schluessel)]);
  for (const g of liste) {
    await db.query(
      `insert into vereins_guthaben (verein_id, schluessel, produkt_id, name, zusatz, menge, roh, stand_am) values ($1,$2,$3,$4,$5,$6,$7,now())
       on conflict (verein_id, schluessel) do update set produkt_id = excluded.produkt_id, name = excluded.name, zusatz = excluded.zusatz,
         menge = excluded.menge, roh = excluded.roh, stand_am = excluded.stand_am`,
      [vereinId, g.schluessel, g.produkt_id, g.name, g.zusatz, g.menge, JSON.stringify(g.roh ?? null)]);
  }
  return liste.length;
}

/** Mitgliederliste eines DokuMe-Vereins (Rohdaten) */
export async function dokumeMitglieder({ token, profil, fetch: f, url }) {
  const r = await dokumeAufruf({ token, profil, pfad: 'protected.php/club_management/member/all', fetch: f, url });
  return Array.isArray(r?.MEMBERS) ? r.MEMBERS : [];
}

/**
 * DokuMe-Mitglieder → dieselbe Form wie der DJB-Export ({ kopf, zeilen }), damit importiere() sie verarbeitet.
 * Lizenzliste je Mitglied, z. B. „Judopass (J-…)“, „5. Kyu - Orange (KYU-…)“, „Graduierungslizenz - NW (…)“ → Spalten „<Name> Nr.“.
 * Inaktive Mitglieder (ACTIVE = 0) entfallen.
 */
export function dokumeAlsExport(members) {
  const kopf = new Set(['ID', 'Vorname', 'Nachname', 'Geburtsdatum']);
  const zeilen = [];
  members.forEach((m, i) => {
    if (m.ACTIVE != null && String(m.ACTIVE) !== '1') return;
    const f = m.CLUB_MANAGEMENT_FIELD_VALUES || {};
    const o = { _zeile: i + 2, ID: text(m.ID), Vorname: text(f[DF.vorname]), Nachname: text(f[DF.nachname]), Geburtsdatum: text(f[DF.geburtsdatum]) };
    for (const l of (Array.isArray(f[DF.lizenzen]) ? f[DF.lizenzen] : []).map(String)) {
      const t = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(l.trim());
      const name = (t ? t[1] : l).trim(); const nr = t ? t[2].trim() : null;
      const g = /^(\d+)\. (Kyu|Dan)\b/.exec(name);
      const spalte = g ? `${g[1]}. ${g[2]} Nr.` : `${name} Nr.`;
      if (!nr) continue; // ohne Nummer übernimmt der Import weder Graduierung noch Lizenz
      kopf.add(spalte);
      o[spalte] = nr;
    }
    zeilen.push(o);
  });
  return { kopf: [...kopf], zeilen };
}

/**
 * Konten des Vereins ohne Mitgliedschaft mit dem Mitglied verbinden, das denselben Vor- und Nachnamen hat (nur bei genau einem Treffer).
 * So wird z. B. der erste Admin nach dem ersten Import zu „seinem“ Mitglied (Prüferlizenz, Graduierungen). → Anzahl
 */
export async function kontenVerknuepfen(db, vereinId) {
  const r = await db.query(
    `with kandidat as (
       select bv.id as bv_id, min(m.id::text)::uuid as mitglied_id, count(*) as n
         from benutzer_vereine bv join benutzer b on b.id = bv.benutzer_id
         join mitglieder m on m.verein_id = bv.verein_id and m.geloescht_am is null and m.anonymisiert_am is null
                          and lower(m.vorname) = lower(b.vorname) and lower(m.nachname) = lower(b.nachname)
        where bv.verein_id = $1 and bv.mitglied_id is null and bv.geloescht_am is null
          and not exists (select 1 from benutzer_vereine x where x.mitglied_id = m.id and x.geloescht_am is null)
        group by bv.id)
     update benutzer_vereine bv set mitglied_id = k.mitglied_id, geaendert_am = now() from kandidat k where bv.id = k.bv_id and k.n = 1
     returning bv.id`, [vereinId]);
  return r.rowCount;
}

export const vereinsname = async (db, vereinId) => (await db.query('select name from vereine where id = $1', [vereinId])).rows[0]?.name ?? '';

/**
 * Recht „pruefer“ hängt an der Prüferlizenz: Konten, deren Mitglied im Verein eine gültige Graduierungslizenz hat, bekommen es,
 * allen anderen wird es in diesem Verein entzogen (nach jedem DokuMe-Import). → { erteilt, entzogen }
 */
export async function prueferAusLizenz(db, vereinId) {
  const lizenziert = `select bv.benutzer_id from benutzer_vereine bv
      join lizenzen l on l.mitglied_id = bv.mitglied_id and l.art = 'graduierungslizenz' and l.geloescht_am is null
                     and (l.gueltig_bis is null or l.gueltig_bis >= current_date)
     where bv.verein_id = $1 and bv.geloescht_am is null`;
  const erteilt = await db.query(
    `insert into benutzer_rechte (benutzer_id, verein_id, recht_id)
     select distinct k.benutzer_id, $1::uuid, r.id from (${lizenziert}) k, rechte r where r.schluessel = 'pruefer'
     on conflict (benutzer_id, verein_id, recht_id) do update set geloescht_am = null, geaendert_am = now()
       where benutzer_rechte.geloescht_am is not null
     returning id`, [vereinId]);
  const entzogen = await db.query(
    `update benutzer_rechte br set geloescht_am = now(), geaendert_am = now() from rechte r
      where br.recht_id = r.id and r.schluessel = 'pruefer' and br.verein_id = $1 and br.geloescht_am is null
        and br.benutzer_id not in (${lizenziert})`, [vereinId]);
  return { erteilt: erteilt.rowCount, entzogen: entzogen.rowCount };
}
