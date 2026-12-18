// Anmelde-Kern: Kontext (Verein, Rolle, Rechte, Mitglieder) laden, Access-/Refresh-Token ausstellen, rotieren, widerrufen.
import { randomUUID } from 'node:crypto';
import { inTransaktion } from './db.js';
import { konfliktFehler, fehler, verbotenFehler, nichtAngemeldetFehler } from './errors.js';
import { jwtSignieren, jwtPruefen } from './jwt.js';
import * as audit from './module/audit/dienst.js';
import { baueCtx } from './pipeline/ctx.js';
import { beendeKonto, hatVereinssonderrechte, ladeVerbandsrollen } from './module/rechte/dienst.js';
import { neuesToken, sha256 } from './passwords.js';
import { wirksameScopes } from './scopes.js';

export const HEADER_RE = /^Bearer (.+)$/;

export async function ladeAnwendung(db, schluessel) {
  const r = await db.query('select id, schluessel, scopes from anwendungen where schluessel = $1 and aktiv', [schluessel]);
  if (!r.rows[0]) throw nichtAngemeldetFehler('Unbekannte oder deaktivierte Anwendung', 'unbekannte_anwendung');
  return r.rows[0];
}

/**
 * Vereinskontext eines Benutzers: freigegebene Zugehörigkeit, Rolle, wirksame Rechte, eigenes Mitglied (`mitglied_id`)
 * und eigenes Mitglied + Kinder (`mitglied_ids`). Ohne vereinId: bei genau einer Zugehörigkeit diese, sonst der Heimatverein,
 * sonst bei mehreren 409 (mit `ohneWahl`: der erste Verein).
 */
export async function ladeKontext(db, benutzer, vereinId, { ohneWahl = false } = {}) {
  const z = (await db.query(
    `select bv.verein_id, bv.rolle, bv.mitglied_id, v.name as verein_name
       from benutzer_vereine bv join vereine v on v.id = bv.verein_id
      where bv.benutzer_id = $1 and bv.status = 'freigegeben' and bv.geloescht_am is null and v.geloescht_am is null
      order by v.name`, [benutzer.id])).rows;
  let wahl;
  if (vereinId) {
    wahl = z.find((x) => x.verein_id === vereinId);
    if (!wahl) throw verbotenFehler('Keine freigegebene Zugehörigkeit zu diesem Verein', 'kein_zugang_zum_verein');
  } else if (z.length === 1) wahl = z[0];
  else if (z.length > 1 && benutzer.heimatverein_id && z.some((x) => x.verein_id === benutzer.heimatverein_id)) {
    wahl = z.find((x) => x.verein_id === benutzer.heimatverein_id); // Heimatverein: Standard bei der Anmeldung
  } else if (z.length > 1 && ohneWahl) {
    wahl = z[0]; // SSO (Web): keine Pflicht-Vereinswahl, die App wählt den aktiven Verein selbst aus dem Token
  } else if (z.length > 1) {
    throw konfliktFehler('Bitte einen Verein wählen', 'verein_waehlen', { vereine: z.map((x) => ({ id: x.verein_id, name: x.verein_name })) });
  } else if (!benutzer.ist_super_admin) {
    throw verbotenFehler('Kein freigegebener Verein – bitte beim Verein freischalten lassen', 'kein_verein');
  }
  if (!wahl) {
    return { verein_id: null, rolle: null, rechte: [], mitglied_id: null, mitglied_ids: [], super_admin: true };
  }
  const rechte = (await db.query(
    `select distinct recht from benutzer_wirksame_rechte where benutzer_id = $1 and verein_id = $2 order by 1`,
    [benutzer.id, wahl.verein_id])).rows.map((r) => r.recht);
  const kinder = (await db.query(
    `select e.mitglied_id from erziehungsberechtigte e
       join mitglieder m on m.id = e.mitglied_id and m.geloescht_am is null
      where e.benutzer_id = $1 and e.verein_id = $2 and e.geloescht_am is null`, [benutzer.id, wahl.verein_id])).rows.map((r) => r.mitglied_id);
  const ids = [...new Set([...(wahl.mitglied_id ? [wahl.mitglied_id] : []), ...kinder])];
  return {
    verein_id: wahl.verein_id, rolle: wahl.rolle, rechte, mitglied_id: wahl.mitglied_id || null, mitglied_ids: ids,
    super_admin: benutzer.ist_super_admin,
  };
}

/** Lernzugang-Konto: ohne Passwort angelegt (Einmal-Link, module/zugang/lernzugang.js), kein Super-Admin. Wer später ein Passwort setzt, ist ein normales Konto. */
export const istLernzugang = async (db, benutzer) => !benutzer.ist_super_admin
  && !!(await db.query('select 1 from benutzer where id = $1 and passwort_hash is null', [benutzer.id])).rowCount;

/** Benutzerzeile, wie sie ladeKontext braucht. */
export const ladeBenutzerFuerKontext = async (db, id) =>
  (await db.query('select id, ist_super_admin, muss_passwort_aendern, heimatverein_id, fremd_vergeben_am is not null as unbestaetigt, (passwort_hash is null and not ist_super_admin) as lernzugang, (select p.id from personen p where p.benutzer_id = benutzer.id order by p.id limit 1) as person_id, (select person_rang(p.id) from personen p where p.benutzer_id = benutzer.id order by p.id limit 1) as eigener_rang from benutzer where id = $1', [id])).rows[0];

/**
 * Verbandskontext (FR-15): nur wählbar, wenn der Benutzer dort eine aktive Rolle hat und einem Verein angehört (FR-14), sonst null. Vereinsrechte wirken darin nicht;
 * die alten Claims bleiben leer.
 */
export async function ladeVerbandskontext(db, benutzer, verbandId) {
  const imVerein = benutzer.ist_super_admin || (await db.query(
    `select 1 from benutzer_vereine bv join vereine v on v.id = bv.verein_id and v.geloescht_am is null
      where bv.benutzer_id = $1 and bv.status = 'freigegeben' and bv.geloescht_am is null limit 1`, [benutzer.id])).rowCount;
  if (!imVerein) return null;
  const rollen = (await ladeVerbandsrollen(null, db, { benutzer_id: benutzer.id })).filter((r) => r.verband_id === verbandId).map((r) => r.rolle).sort();
  if (!rollen.length) return null;
  return { verein_id: null, verband_id: verbandId, verbandsrollen: rollen, rolle: null, rechte: [], mitglied_id: null, mitglied_ids: [], super_admin: benutzer.ist_super_admin };
}

/** Hat der Benutzer eine aktive Verbandsrolle? Solche Konten darf ein Verein nicht zurücksetzen. */
export const hatVerbandsrolle = async (db, id) => (await ladeVerbandsrollen(null, db, { benutzer_id: id })).length > 0
  || hatVereinssonderrechte({ jetzt: new Date() }, db, { benutzer_id: id, nur_verband: true });
/** Eigene Vereinsrolle oder wirksame Delegation: kein reiner Schüler-Zugang mehr. */
export const hatSonderrechte = (db, id) => hatVereinssonderrechte({ jetzt: new Date() }, db, { benutzer_id: id });
/** Kontolöschung: Ämter, Vereinsrollen und Delegationen enden mit. */
export const beendeKontorechte = (db, claims) => beendeKonto(altCtx(claims), db, { benutzer_id: claims.sub });

/** Audit der Altwege (NFR-18): Akteur, Rolle und Verein aus den Claims. Immer in der Transaktion der Änderung. */
const altCtx = (claims) => baueCtx({
  benutzer: { id: claims.sub }, kontext: claims.verein_id ? { art: 'verein', id: claims.verein_id } : null,
  rechte: { rolle: claims.rolle ?? null, super_admin: !!claims.super_admin, vertreten_durch: claims.act?.sub ?? null }, anwendung: claims.azp || claims.aud, jetzt: new Date(),
});
export const auditiere = (db, claims, eintrag) => audit.schreiben(altCtx(claims), db, eintrag);

/** Aktuelle Mail-Adresse eines aktiven Benutzers, sonst null. */
export const ladeMailAdresse = async (db, id) =>
  (await db.query('select email from benutzer where id = $1 and aktiv and geloescht_am is null', [id])).rows[0]?.email || null;

/** Alle freigegebenen Zugehörigkeiten: Verein, Rolle, wirksame Rechte, Mitglied und Kinder. */
async function ladeZugehoerigkeiten(db, benutzerId) {
  return (await db.query(
    `select bv.verein_id, v.name, bv.rolle, bv.mitglied_id,
            coalesce((select array_agg(w.recht order by w.recht) from benutzer_wirksame_rechte w
                       where w.benutzer_id = bv.benutzer_id and w.verein_id = bv.verein_id), '{}') as rechte,
            coalesce((select array_agg(e.mitglied_id) from erziehungsberechtigte e
                       join mitglieder m on m.id = e.mitglied_id and m.geloescht_am is null
                      where e.benutzer_id = bv.benutzer_id and e.verein_id = bv.verein_id and e.geloescht_am is null), '{}') as kinder
       from benutzer_vereine bv join vereine v on v.id = bv.verein_id
      where bv.benutzer_id = $1 and bv.status = 'freigegeben' and bv.geloescht_am is null and v.geloescht_am is null
      order by v.name`, [benutzerId])).rows;
}
const mitgliedIds = (x) => [...new Set([...(x.mitglied_id ? [x.mitglied_id] : []), ...x.kinder])];

/**
 * Benutzer-Objekt für die App: Stammdaten + ALLE freigegebenen Vereine mit Rolle, Rechten, wirksamen Scopes (für diese App)
 * und Mitgliedern. Die App entscheidet damit selbst (z. B. Vereinswahl, Menüs); der Server prüft weiterhin nur das Token.
 */
export async function ladeBenutzerObjekt(db, benutzerId, anwendung, aktivVereinId = null) {
  const u = (await db.query(
    `select id, benutzername, email, vorname, nachname, ist_super_admin, heimatverein_id, passwort_hash is null as lernzugang from benutzer where id = $1`, [benutzerId])).rows[0];
  const z = await ladeZugehoerigkeiten(db, benutzerId);
  return {
    id: u.id, benutzername: u.benutzername, email: u.email, vorname: u.vorname, nachname: u.nachname, super_admin: u.ist_super_admin, heimatverein_id: u.heimatverein_id, lernzugang: !u.ist_super_admin && u.lernzugang,
    aktiver_verein_id: aktivVereinId,
    vereine: z.map((x) => ({
      id: x.verein_id, name: x.name, rolle: x.rolle, rechte: x.rechte,
      scope: wirksameScopes({ rolle: x.rolle, rechte: x.rechte, superAdmin: u.ist_super_admin }, anwendung.scopes),
      mitglied_id: x.mitglied_id || null,
      mitglied_ids: mitgliedIds(x),
    })),
  };
}

/**
 * SSO-Claim `vereine` (docs/sso-entscheidung.md 2): Map verein_id → { name, rolle, rechte, mitglied_id, mitglied_ids, apps: { schluessel: scope } }.
 * apps = aktive Apps aus anwendung_vereine für den Verein (plus die anfragende App, wenn sie anwendungen.fuer_alle hat: sie gilt dann in jedem Verein der Person – nur in Tokens, die sie selbst anfordert, damit sich die Tokens der anderen Apps nicht ändern), scope = Benutzer-Scopes ∩ anwendungen.scopes. Vereine ohne freigegebene App fehlen.
 * Liefert { vereine, aud } (aud = alle Apps, die die Person in mindestens einem Verein nutzen darf).
 */
export async function ladeVereineMap(db, benutzer, anfragendeApp = null) {
  const z = await ladeZugehoerigkeiten(db, benutzer.id);
  const apps = z.length ? (await db.query(
    `select v.verein_id, a.schluessel, a.scopes from unnest($1::uuid[]) as v(verein_id)
       join anwendungen a on a.aktiv and ((a.fuer_alle and a.schluessel = $2) or exists (select 1 from anwendung_vereine av where av.anwendung_id = a.id and av.verein_id = v.verein_id))
      order by a.schluessel`, [z.map((x) => x.verein_id), anfragendeApp])).rows : [];
  const vereine = {}; const aud = new Set();
  for (const x of z) {
    const meine = apps.filter((a) => a.verein_id === x.verein_id);
    if (!meine.length) continue;
    const eintrag = { name: x.name, rolle: x.rolle, rechte: x.rechte, mitglied_id: x.mitglied_id || null, mitglied_ids: mitgliedIds(x), apps: {} };
    for (const a of meine) {
      eintrag.apps[a.schluessel] = wirksameScopes({ rolle: x.rolle, rechte: x.rechte, superAdmin: benutzer.ist_super_admin }, a.scopes).join(' ');
      aud.add(a.schluessel);
    }
    vereine[x.verein_id] = eintrag;
  }
  return { vereine, aud: [...aud].sort() };
}

/**
 * Access-Token (docs/sso-entscheidung.md 2). Neu: `aud`-Array, `azp` (App, die das Token angefordert hat), `heimatverein_id`, `vereine`.
 * Übergang: die alten Claims (verein_id, rolle, rechte, scope, mitglied_id/-ids) gelten weiter für den aktiven Verein der Anmeldung.
 * Geräte-Tokens (geraetId) bleiben an eine App und einen Verein gebunden: `aud` ist ein String, `vereine` enthält nur diesen Verein.
 * Bei Passwortwechsel-Pflicht: keine Vereine, leerer Scope, nur /ich nutzbar.
 */
export function baueAccessToken(app, { benutzer, kontext, anwendung, geraetId, sid, vereineInfo = { vereine: {}, aud: [] }, lernzugang = false, konto = { lizenzen: [], pinGesetzt: false }, ttlSek = null, extra = {} }) {
  const cfg = app.cfg;
  const jetzt = Math.floor(Date.now() / 1000);
  const muss = benutzer.muss_passwort_aendern;
  const scope = muss || (kontext.verband_id && !kontext.super_admin) ? [] : wirksameScopes(
    { rolle: kontext.rolle, rechte: kontext.rechte, superAdmin: kontext.super_admin }, anwendung.scopes);
  let vereine = muss ? {} : vereineInfo.vereine;
  let aud = muss ? [anwendung.schluessel] : vereineInfo.aud;
  if (geraetId) {
    vereine = kontext.verein_id && vereine[kontext.verein_id] ? { [kontext.verein_id]: vereine[kontext.verein_id] } : {};
    aud = anwendung.schluessel;
  }
  const ids = Object.keys(vereine);
  const heimat = benutzer.heimatverein_id && vereine[benutzer.heimatverein_id] ? benutzer.heimatverein_id : (ids[0] ?? null);
  const gekuerzt = ids.length > 20;
  if (gekuerzt) vereine = Object.fromEntries(ids.map((id) => { const { mitglied_ids: _weg, ...rest } = vereine[id]; return [id, rest]; }));
  const claims = {
    iss: cfg.issuer, sub: benutzer.id, aud, azp: anwendung.schluessel, iat: jetzt, exp: jetzt + (ttlSek ?? cfg.accessTtlSek), jti: randomUUID(),
    sid, super_admin: kontext.super_admin, heimatverein_id: heimat, vereine, ...(gekuerzt ? { mitglied_ids_gekuerzt: true } : {}),
    verein_id: kontext.verein_id, rolle: kontext.rolle, rechte: kontext.rechte,
    scope: scope.join(' '), mitglied_id: kontext.mitglied_id, mitglied_ids: kontext.mitglied_ids,
    ...(kontext.verband_id ? { kontext: { art: 'verband', id: kontext.verband_id }, verbandsrollen: kontext.verbandsrollen } : {}),
    ...(geraetId ? { geraet_id: geraetId } : {}), ...(muss ? { muss_passwort_aendern: true } : {}), ...(lernzugang ? { lernzugang: true } : {}),
    // Zentrale Anmeldung (docs/zentrale-anmeldung.md): nur gesetzt, wenn vorhanden (Form der alten Tokens bleibt gleich)
    ...(konto.lizenzen.length ? { lizenzen: konto.lizenzen } : {}), ...(konto.lizenzen.includes('kyu_pruefer') && !konto.pinGesetzt ? { pin_pflicht: true } : {}),
    ...extra,
  };
  return { token: jwtSignieren(claims, app.keys), claims };
}

/** Lizenzen, die das Konto für die Apps trägt (Claim `lizenzen`); die PIN-Pflicht folgt aus kyu_pruefer. */
export const KONTO_LIZENZEN = ['kyu_pruefer'];
/* Die Graduierungslizenz aus DokuMe ist die Kyu-Prüferlizenz des DJB: für Claim, PIN-Pflicht und Prüferliste zählt sie als kyu_pruefer */
const ALS_KYU_PRUEFER = ['kyu_pruefer', 'graduierungslizenz'];
const WIRKSAM_AM = `l.geloescht_am is null and l.widerrufen_am is null and (l.gueltig_von is null or l.gueltig_von <= $2::date)
  and (l.gueltig_bis is null or l.gueltig_bis >= $2::date) and not exists (select 1 from lizenz_aussetzungen s where s.lizenz_id = l.id and s.von <= $2::date and (s.bis is null or s.bis >= $2::date))`;
const tagVon = (d) => d.toISOString().slice(0, 10);

/** Wirksame Konto-Lizenzen (über die verknüpfte Person) und ob eine Prüfer-PIN gesetzt ist. */
export async function ladeKontoLizenzen(db, benutzerId, jetzt) {
  const r = (await db.query(
    `select coalesce((select array_agg(distinct a.schluessel order by a.schluessel) from personen p join lizenzen l on l.person_id = p.id join lizenzarten a on a.id = l.lizenzart_id
              where p.benutzer_id = b.id and a.schluessel = any($3) and ${WIRKSAM_AM}), '{}') as lizenzen,
            exists (select 1 from personen p join lizenzen l on l.person_id = p.id join lizenzarten a on a.id = l.lizenzart_id
              where p.benutzer_id = b.id and a.schluessel = any($4) and ${WIRKSAM_AM}) as kyu_pruefer,
            b.pruefer_pin_hash is not null as pin_gesetzt
       from benutzer b where b.id = $1`, [benutzerId, tagVon(jetzt), KONTO_LIZENZEN, ALS_KYU_PRUEFER])).rows[0];
  const lizenzen = [...new Set([...(r?.lizenzen ?? []), ...(r?.kyu_pruefer ? ['kyu_pruefer'] : [])])].sort();
  return { lizenzen, pinGesetzt: !!r?.pin_gesetzt };
}

/** Konten mit wirksamer Kyu-Prüfer-Lizenz und freigegebener Zugehörigkeit zum Verein, mit PIN-Hash (Offline-Prüferauswahl im Kyu-Manager). */
export const ladePrueferImVerein = async (db, vereinId, jetzt) => (await db.query(
  `select b.id as benutzer_id, b.vorname, b.nachname, bv.mitglied_id, b.pruefer_pin_hash as pin_hash, b.pruefer_pin_geaendert_am as pin_geaendert_am
     from benutzer_vereine bv join benutzer b on b.id = bv.benutzer_id
    where bv.verein_id = $1 and bv.status = 'freigegeben' and bv.geloescht_am is null and b.aktiv and b.geloescht_am is null
      and (exists (select 1 from personen p join lizenzen l on l.person_id = p.id join lizenzarten a on a.id = l.lizenzart_id
                   where p.benutzer_id = b.id and a.schluessel = 'kyu_pruefer' and ${WIRKSAM_AM})
        /* Recht pruefer im Verein: Graduierungslizenz aus DokuMe, auch aus einem Verein desselben Landesverbands (import.js prueferAusLizenz) */
        or exists (select 1 from benutzer_wirksame_rechte w where w.benutzer_id = b.id and w.verein_id = bv.verein_id and w.recht = 'pruefer'))
    order by b.nachname, b.vorname, b.id`, [vereinId, tagVon(jetzt)])).rows;

/**
 * Rücksprung der zentralen Anmeldung: Tokens für eine App in derselben Anmeldesitzung (sid) wie die zentrale Seite ausstellen,
 * damit Abmelden und Back-Channel für alle Apps gelten. Eine widerrufene oder abgelaufene Sitzung gibt keinen Code mehr her.
 */
export async function ausstellenFuerCode(app, db, { benutzerId, familieId, anwendung: schluessel }) {
  const lebt = (await db.query(
    `select 1 from erneuerungs_tokens where familie_id = $1 and benutzer_id = $2 and art = 'normal' and widerrufen_am is null and laeuft_ab_am > now() limit 1`,
    [familieId, benutzerId])).rows[0];
  if (!lebt) throw nichtAngemeldetFehler('Anmeldung abgelaufen – bitte neu anmelden', 'sitzung_beendet');
  const benutzer = (await db.query(
    `select id, benutzername, ist_super_admin, heimatverein_id, muss_passwort_aendern from benutzer where id = $1 and aktiv and geloescht_am is null`, [benutzerId])).rows[0];
  if (!benutzer) throw nichtAngemeldetFehler('Anmeldung abgelaufen – bitte neu anmelden', 'sitzung_beendet');
  const anwendung = await ladeAnwendung(db, schluessel);
  const kontext = await ladeKontext(db, benutzer, null, { ohneWahl: true });
  return stelleAus(app, db, { benutzer, kontext, anwendung, familieId });
}

/** Refresh-Token speichern + Antwort bauen. prev = bisheriges Token derselben Familie (Rotation). */
export async function stelleAus(app, db, { benutzer, kontext, anwendung, sitzungAnwendungId = anwendung.id, geraetId = null, art = 'normal', familieId = randomUUID(), prevId = null, mfa = false }) {
  const cfg = app.cfg;
  const rt = neuesToken();
  const tage = art === 'geraet' ? cfg.geraetTokenTage : cfg.refreshTage;
  const ins = await db.query(
    `insert into erneuerungs_tokens (benutzer_id, anwendung_id, verein_id, geraet_id, familie_id, art, token_hash, laeuft_ab_am, verband_id, mfa)
     values ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(days => $8), $9, $10 or exists (select 1 from erneuerungs_tokens where familie_id = $5 and mfa)) returning id, mfa`,
    [benutzer.id, sitzungAnwendungId, kontext.verein_id, geraetId, familieId, art, sha256(rt), tage, kontext.verband_id ?? null, mfa]);
  // Anmeldungen ohne zweiten Faktor (vor der Pflicht, vor der Ernennung) lassen sich weder erneuern noch in einen Kontext wechseln
  if (benutzer.ist_super_admin && cfg.zweiFaktorPflicht && !ins.rows[0].mfa) throw nichtAngemeldetFehler('Bitte mit zweitem Faktor neu anmelden', 'zweiter_faktor_noetig');
  if (prevId) await db.query('update erneuerungs_tokens set ersetzt_durch = $2 where id = $1', [prevId, ins.rows[0].id]);
  const vereineInfo = benutzer.muss_passwort_aendern ? undefined : await ladeVereineMap(db, benutzer, anwendung.schluessel);
  const lernzugang = await istLernzugang(db, benutzer);
  const konto = await ladeKontoLizenzen(db, benutzer.id, new Date(cfg.uhr()));
  const { token, claims } = baueAccessToken(app, { benutzer, kontext, anwendung, geraetId, sid: familieId, vereineInfo, lernzugang, konto });
  const benutzerObjekt = await ladeBenutzerObjekt(db, benutzer.id, anwendung, kontext.verein_id);
  return {
    benutzer: benutzerObjekt,
    access_token: token, token_type: 'Bearer', expires_in: cfg.accessTtlSek, refresh_token: rt,
    scope: claims.scope, verein_id: kontext.verein_id, muss_passwort_aendern: !!benutzer.muss_passwort_aendern,
    ...(art === 'geraet' ? { geraet_id: geraetId } : {}),
  };
}

// Rotation und Widerruf eines Benutzers laufen nacheinander; sonst übersähe ein Widerruf das gerade entstehende Refresh-Token.
const sperreSitzungen = (db, benutzerId) => db.query('select pg_advisory_xact_lock(hashtextextended($1, 1))', [`sitzungen:${benutzerId}`]);

export const widerrufeFamilie = (db, familieId) => inTransaktion(db, async (c) => {
  const b = (await c.query('select benutzer_id from erneuerungs_tokens where familie_id = $1 limit 1', [familieId])).rows[0];
  if (b) await sperreSitzungen(c, b.benutzer_id);
  return c.query('update erneuerungs_tokens set widerrufen_am = now() where familie_id = $1 and widerrufen_am is null', [familieId]);
});
/** Alle Anmeldungen des Benutzers beenden; liefert die Sitzungen (familie_id), die dabei neu widerrufen wurden (ohne Geräte-Anmeldungen). */
export const widerrufeAlle = (db, benutzerId, ausserFamilie = null) => inTransaktion(db, async (c) => {
  await sperreSitzungen(c, benutzerId);
  return [...new Set((await c.query(
    `update erneuerungs_tokens set widerrufen_am = now() where benutzer_id = $1 and widerrufen_am is null and ($2::uuid is null or familie_id <> $2)
      returning familie_id, art`,
    [benutzerId, ausserFamilie])).rows.filter((r) => r.art !== 'geraet').map((r) => r.familie_id))];
});

/**
 * Refresh mit Rotation. Wiederverwendung eines schon rotierten Tokens widerruft die ganze Familie.
 * SSO: Web-/App-Sitzungen (art normal) gehören zur Sitzung, nicht zur App – jede App darf mit dem Cookie erneuern (`clientId` bestimmt nur
 * die App im Token, `azp`/alte Claims). Geräte-Tokens bleiben an ihre App gebunden. `vereinId` (?verein=) wählt den Verein für die alten Claims.
 */
export async function rotiere(app, refreshToken, { clientId = null, vereinId = null } = {}) {
  const cfg = app.cfg;
  const pool = app.pool;
  const rt = (await pool.query('select * from erneuerungs_tokens where token_hash = $1', [sha256(refreshToken)])).rows[0];
  if (!rt) throw nichtAngemeldetFehler('Ungültiges Refresh-Token', 'ungueltiges_token');
  const sitzungsApp = (await pool.query('select id, schluessel, scopes, aktiv from anwendungen where id = $1', [rt.anwendung_id])).rows[0];
  if (!sitzungsApp?.aktiv) throw nichtAngemeldetFehler('Ungültiges Refresh-Token', 'ungueltiges_token');
  let anw = sitzungsApp;
  if (clientId && clientId !== sitzungsApp.schluessel) {
    if (rt.art === 'geraet') throw nichtAngemeldetFehler('Ungültiges Refresh-Token', 'ungueltiges_token');
    anw = (await pool.query('select id, schluessel, scopes, aktiv from anwendungen where schluessel = $1 and aktiv', [clientId])).rows[0];
    if (!anw) throw nichtAngemeldetFehler('Unbekannte oder deaktivierte Anwendung', 'unbekannte_anwendung');
  }

  if (rt.geraet_id && vereinId && vereinId.toLowerCase() !== rt.verein_id) {
    throw fehler(400, 'Geräte-Anmeldungen sind an einen Verein gebunden – am Gerät neu anmelden', 'geraet_gebunden');
  }

  if (rt.widerrufen_am) {
    if (rt.ersetzt_durch) {
      const sek = (Date.now() - new Date(rt.widerrufen_am).getTime()) / 1000;
      if (sek <= cfg.wiederverwendungSek) throw nichtAngemeldetFehler('Token wurde gerade erneuert', 'token_ersetzt'); // z. B. zwei Tabs oder zwei Apps
      await widerrufeFamilie(pool, rt.familie_id); // Diebstahl-Verdacht: ganze Anmeldung beenden
      if (rt.art !== 'geraet') app.sitzungBeendet(rt.benutzer_id, [rt.familie_id]);
      throw nichtAngemeldetFehler('Token wiederverwendet – Anmeldung beendet', 'token_wiederverwendet');
    }
    throw nichtAngemeldetFehler('Abgemeldet', 'abgemeldet');
  }
  if (new Date(rt.laeuft_ab_am) <= new Date()) throw nichtAngemeldetFehler('Refresh-Token abgelaufen', 'token_abgelaufen');

  const benutzer = (await pool.query(
    `select id, ist_super_admin, muss_passwort_aendern, heimatverein_id from benutzer where id = $1 and aktiv and geloescht_am is null`, [rt.benutzer_id])).rows[0];
  const beenden = async (msg, code) => {
    await widerrufeFamilie(pool, rt.familie_id);
    if (rt.art !== 'geraet') app.sitzungBeendet(rt.benutzer_id, [rt.familie_id]);
    return nichtAngemeldetFehler(msg, code);
  };
  if (!benutzer) throw await beenden('Konto nicht mehr aktiv', 'konto_inaktiv');
  if (rt.geraet_id) {
    const g = (await pool.query('select gesperrt, verein_id from geraete where id = $1', [rt.geraet_id])).rows[0];
    if (!g || g.gesperrt || g.verein_id !== rt.verein_id) { await widerrufeFamilie(pool, rt.familie_id); throw nichtAngemeldetFehler('Gerät gesperrt', 'geraet_gesperrt'); }
  }
  let kontext;
  const ohneWahl = !rt.geraet_id; // Web: kein Pflicht-Verein, die App wählt aus dem Token
  try {
    // Verbandskontext: bleibt, solange die Rolle besteht; sonst zurück zum Startkontext
    kontext = (!vereinId && rt.verband_id && await ladeVerbandskontext(pool, benutzer, rt.verband_id))
      || await ladeKontext(pool, benutzer, vereinId || rt.verein_id, { ohneWahl });
  } catch (e) {
    if (e.status !== 403 && e.status !== 409) throw e;
    if (vereinId) throw e; // ?verein= gehört der Person nicht: Anfrage ablehnen, Anmeldung bleibt bestehen
    if (!rt.geraet_id) { // gemerkter Verein nicht mehr gültig → Heimatverein/erster Verein
      try { kontext = await ladeKontext(pool, benutzer, null, { ohneWahl }); } catch { /* unten */ }
    }
    if (!kontext) throw await beenden('Zugang zum Verein nicht mehr gültig', 'kein_zugang_zum_verein');
  }
  // atomar „beanspruchen“: nur eine von zwei gleichzeitigen Anfragen gewinnt
  const client = await pool.connect();
  try {
    await client.query('begin');
    await sperreSitzungen(client, rt.benutzer_id);
    const claim = await client.query('update erneuerungs_tokens set widerrufen_am = now() where id = $1 and widerrufen_am is null returning id', [rt.id]);
    if (!claim.rows[0]) { await client.query('rollback'); throw nichtAngemeldetFehler('Token wurde gerade erneuert', 'token_ersetzt'); }
    const out = await stelleAus(app, client, {
      benutzer, kontext, anwendung: anw, sitzungAnwendungId: sitzungsApp.id, geraetId: rt.geraet_id, art: rt.art, familieId: rt.familie_id, prevId: rt.id,
    });
    await client.query('commit');
    return out;
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Bearer-Token prüfen (Signatur, Ablauf, iss); Konto muss noch existieren. Liefert die Claims. */
export async function pruefeBearer(app, req, { erlaubeMussPasswort = false, erlaubeAnsicht = false } = {}) {
  const m = HEADER_RE.exec(req.headers.authorization || '');
  const claims = m && jwtPruefen(m[1], app.keys, { iss: app.cfg.issuer });
  if (!claims) throw nichtAngemeldetFehler();
  if (claims.client) throw verbotenFehler('Dieser Endpunkt gilt nur für Benutzer-Tokens', 'nur_benutzer');
  // Ansicht als Benutzer (act.sub): nur dort erlaubt, wo die Route es ausdrücklich zulässt; Konto-, Sicherheits- und Tokenrouten nie
  if (claims.act && !erlaubeAnsicht) throw verbotenFehler('Mit einer Ansicht als Benutzer nicht erlaubt', 'ansicht_als_nicht_erlaubt');
  const ok = (await app.pool.query('select 1 from benutzer where id = $1 and aktiv and geloescht_am is null', [claims.sub])).rows[0];
  if (!ok) throw nichtAngemeldetFehler();
  if (claims.muss_passwort_aendern && !erlaubeMussPasswort) {
    throw fehler(403, 'Bitte zuerst ein eigenes Passwort festlegen', 'passwort_aendern');
  }
  return claims;
}

/**
 * Client-Credentials-Token einer App prüfen (Abgleich, Rückschreiben): Benutzer-Tokens → 403 nur_anwendung; optional Scope aus
 * anwendungen.client_scopes (403 scope_fehlt); der Verein muss der App in anwendung_vereine zugeordnet sein (403 verein_nicht_freigegeben).
 */
export async function pruefeAnwendungsToken(app, req, { vereinId, scope = null }) {
  const m = HEADER_RE.exec(req.headers.authorization || '');
  const claims = m && jwtPruefen(m[1], app.keys, { iss: app.cfg.issuer });
  if (!claims) throw nichtAngemeldetFehler();
  if (!claims.client) throw verbotenFehler('Dieser Endpunkt ist nur für Anwendungen (client_credentials) gedacht', 'nur_anwendung');
  const anw = (await app.pool.query(
    'select id, schluessel, client_scopes, lizenz_arten from anwendungen where schluessel = $1 and aktiv', [claims.aud])).rows[0];
  if (!anw) throw nichtAngemeldetFehler();
  if (scope && !anw.client_scopes.includes(scope)) throw verbotenFehler('Dafür fehlt die Berechtigung', 'scope_fehlt');
  const frei = (await app.pool.query('select 1 from anwendung_vereine where anwendung_id = $1 and verein_id = $2', [anw.id, vereinId])).rows[0];
  if (!frei) throw verbotenFehler('Dieser Verein ist der Anwendung nicht freigegeben', 'verein_nicht_freigegeben');
  return { anw, claims };
}

/** Client-Credentials-Token einer App für /v2: Anwendung, Obergrenze und alle freigegebenen Vereine. */
export async function ladeAnwendungsKontext(app, req) {
  const m = HEADER_RE.exec(req.headers.authorization || '');
  const claims = m && jwtPruefen(m[1], app.keys, { iss: app.cfg.issuer });
  if (!claims) throw nichtAngemeldetFehler();
  if (!claims.client) throw verbotenFehler('Dieser Endpunkt ist nur für Anwendungen (client_credentials) gedacht', 'nur_anwendung');
  const anw = (await app.pool.query('select id, schluessel, client_scopes, lizenz_arten from anwendungen where schluessel = $1 and aktiv', [claims.aud])).rows[0];
  if (!anw) throw nichtAngemeldetFehler();
  const vereine = (await app.pool.query('select verein_id from anwendung_vereine where anwendung_id = $1 order by 1', [anw.id])).rows.map((r) => r.verein_id);
  return { anw, vereine };
}

/** Freigegebene Vereins-Admins: [{ benutzer_id }], als Empfänger von Benachrichtigungen (Worker und Pipeline reichen sie hinein). */
/** Empfänger für Hinweise zu einer Person: ihr Konto und die Admins ihres Heimatvereins. */
export const ladePersonEmpfaenger = async (db, personId) => (await db.query(
  `select benutzer_id from personen where id = $1 and benutzer_id is not null
   union
   select bv.benutzer_id from personen p join benutzer_vereine bv on bv.verein_id = p.heimatverein_id and bv.rolle = 'admin' and bv.status = 'freigegeben' and bv.geloescht_am is null
    where p.id = $1`, [personId])).rows;
export const ladeVereinsAdmins = async (db, vereinId) => (await db.query(
  `select benutzer_id from benutzer_vereine where verein_id = $1 and rolle = 'admin' and status = 'freigegeben' and geloescht_am is null`, [vereinId])).rows;

/** Zugehörigkeit des Benutzers, der in diesem Verein mit dieser Mitgliedschaft verknüpft ist; gesperrt bis zum Ende der Transaktion. */
export const zugehoerigkeitZuMitglied = async (db, { verein_id, mitglied_id, benutzer_id }) => (await db.query(
  `select id, benutzer_id, rolle, status from benutzer_vereine
    where verein_id = $1 and (mitglied_id = $2 or benutzer_id = $3) and geloescht_am is null order by (mitglied_id = $2) desc nulls last limit 1 for update`,
  [verein_id, mitglied_id, benutzer_id])).rows[0];
/** Offene Einladungen eines Benutzers bzw. für ein Mitglied in diesem Verein verfallen (Austritt). */
export const verbraucheEinladungen = (db, { verein_id, mitglied_id, benutzer_id = null, jetzt }) => db.query(
  `update einmal_tokens set benutzt_am = $4 where verein_id = $1 and (mitglied_id = $2 or benutzer_id = $3) and zweck = 'einladung' and benutzt_am is null`,
  [verein_id, mitglied_id, benutzer_id, jetzt]);
export const kontoAktiv = async (db, id) => !!(await db.query('select 1 from benutzer where id = $1 and aktiv and geloescht_am is null', [id])).rows[0];
export const aufMitgliedsrolle = (db, id, von) => db.query(`update benutzer_vereine set rolle = 'mitglied', geaendert_von = $2 where id = $1`, [id, von]);

/* ---------- Lernzugang (module/zugang/lernzugang.js): Tabellen anderer Module und die Sitzung, die der Dienst nicht selbst anfassen darf ---------- */
export const lernzugangMitglieder = async (db, vereinId, ids) => (await db.query(
  'select id, person_id, vorname, lower(email) as email from mitglieder where verein_id = $1 and geloescht_am is null and id = any($2::uuid[]) order by id', [vereinId, ids])).rows;

/** Lesezugriff der Person für das Konto; eine Person ohne Geburtsdatum scheitert an der Prüfung, der Zugriff über erziehungsberechtigte (Claims) genügt dann für Kyu. */
export async function lernzugangPersonZugriff(db, { personId, benutzerId }) {
  await db.query('savepoint zugriff');
  try {
    await db.query(
      `insert into personen_zugriffe (person_id, benutzer_id, art, umfang, erteilt_am) values ($1,$2,'erziehungsberechtigt','lesen', now())
       on conflict (person_id, benutzer_id) where widerrufen_am is null do nothing`, [personId, benutzerId]);
    await db.query('release savepoint zugriff');
  } catch (e) {
    await db.query('rollback to savepoint zugriff');
    if (e.code !== '23514') throw e;
  }
}

/** Sitzung wie bei /auth/login (ohne Passwort); optional mit Gerät. */
export async function lernzugangSitzung(app, db, { benutzerId, vereinId, clientId, geraet }) {
  const anwendung = await ladeAnwendung(app.pool, clientId);
  const benutzer = await ladeBenutzerFuerKontext(db, benutzerId);
  const kontext = await ladeKontext(db, benutzer, vereinId);
  let geraetId = null;
  if (geraet) {
    geraetId = (await db.query(
      'insert into geraete (verein_id, anwendung_id, benutzer_id, name, typ) values ($1,$2,$3,$4,$5) returning id',
      [vereinId, anwendung.id, benutzerId, (geraet.name || '').trim() || { pc: 'Browser', phone: 'Handy', tablet: 'Tablet' }[geraet.typ || 'pc'], geraet.typ || 'pc'])).rows[0].id;
  }
  await db.query('update benutzer set letzte_anmeldung_am = now() where id = $1', [benutzerId]);
  return stelleAus(app, db, { benutzer, kontext, anwendung, geraetId, art: 'normal' });
}

/* ---------- Super-Admin-Konsole (module/admin): Ansicht als Benutzer und Sitzungsprüfung ---------- */
export const ANSICHT_ALS_TTL_SEK = 30 * 60;

/** Hat die Anmeldesitzung (sid) den zweiten Faktor durchlaufen? */
export const sitzungHatMfa = async (db, { benutzerId, sid }) => !!sid && !!(await db.query(
  'select 1 from erneuerungs_tokens where familie_id = $1 and benutzer_id = $2 and mfa limit 1', [sid, benutzerId])).rowCount;

/**
 * Kurzlebiges Zugangs-Token für einen Benutzer im Namen eines Super-Admins (RFC 8693, Claim act.sub): höchstens 30 Minuten, kein Refresh-Token,
 * eigene Sitzungs-ID ohne Eintrag in erneuerungs_tokens (nicht erneuerbar). Der Aufrufer hat Super-Admin und Ziel schon geprüft.
 */
export async function ausstellenAnsichtAls(app, db, { benutzerId, adminId, anwendung: schluessel }) {
  const benutzer = (await db.query(
    'select id, benutzername, ist_super_admin, heimatverein_id, muss_passwort_aendern from benutzer where id = $1 and aktiv and geloescht_am is null', [benutzerId])).rows[0];
  if (!benutzer || benutzer.ist_super_admin) throw fehler(404, 'Benutzer nicht gefunden', 'nicht_gefunden');
  const anwendung = await ladeAnwendung(db, schluessel);
  let kontext;
  try { kontext = await ladeKontext(db, benutzer, null, { ohneWahl: true }); } catch (e) {
    if (e.status === 403 || e.status === 409) throw fehler(409, 'Der Benutzer hat keinen freigegebenen Verein', 'kein_verein');
    throw e;
  }
  const vereineInfo = benutzer.muss_passwort_aendern ? undefined : await ladeVereineMap(db, benutzer, anwendung.schluessel);
  const konto = await ladeKontoLizenzen(db, benutzer.id, new Date(app.cfg.uhr()));
  const { token, claims } = baueAccessToken(app, {
    benutzer, kontext, anwendung, sid: randomUUID(), vereineInfo, lernzugang: await istLernzugang(db, benutzer), konto,
    ttlSek: ANSICHT_ALS_TTL_SEK, extra: { act: { sub: adminId } },
  });
  return { token, exp: claims.exp, kontext_verein_id: kontext.verein_id, url: (await db.query('select url from anwendungen where id = $1', [anwendung.id])).rows[0]?.url ?? null };
}
