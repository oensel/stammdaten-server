// Lernzugang für Schüler und Eltern ohne DokuMe-Konto (Plan: Kyu-Manager Pro docs/PLAN-dokume-abgleich.md „Lernzugang“).
//   einladen:  App (Client-Credentials, Scope lernzugang:einladen, Verein freigegeben) → Konto zur Adresse (ohne Passwort) oder bestehendes, Zugangslink per Mail: wiederverwendbar, ohne Ablauf bei
//              LERNZUGANG_TAGE=0 (Standard); eine neue Einladung desselben Kontos im Verein macht den alten Link ungültig.
//              Verknüpft wird erst beim Einlösen: der Link beweist den Zugriff auf das Postfach.
//   einloesen: öffentlich. Verknüpft Konto und Verein (Rolle mitglied), das eigene Mitglied (bei „direkt“) und die Kinder (erziehungsberechtigt, nur lesen).
//              Konten ohne Passwort bekommen dabei eine Sitzung wie bei /auth/login; Konten mit Passwort melden sich normal an.
// Kyu entscheidet, wer eingeladen werden darf (Recht lernzugang.einladen, Adresse, Anrede); hier gilt: die Adresse muss bei allen Mitgliedern stehen.
// `fremd` reicht die Pipeline herein (Mitglieder, Personen, Geräte, Sitzung, Mail liegen außerhalb dieses Moduls).
import { inTransaktion } from '../../db.js';
import { ungueltigFehler, konfliktFehler, fehler, verbotenFehler, nichtGefundenFehler, nichtAngemeldetFehler } from '../../errors.js';
import { neuesToken, sha256 } from '../../passwords.js';
import * as audit from '../audit/dienst.js';
import * as org from '../organisation/dienst.js';
import * as daten from './daten.js';

const SCOPE = 'lernzugang:einladen';
const UNGUELTIG = 'Link ungültig oder abgelaufen';

const liste = (n) => (n.length > 1 ? `${n.slice(0, -1).join(', ')} und ${n[n.length - 1]}` : n[0] || '');

/** Anrede und Einleitung – gleichlautend mit einladungstext() in Kyu-Manager Pro (shared/einladung.js) */
export function einladungstext({ anrede, empfaenger, kinder }) {
  if (anrede === 'direkt') {
    return {
      anrede: `Hallo ${empfaenger},`,
      text: kinder.length
        ? `mit diesem Link bekommen Sie Zugang zum Lernbereich von Training & Prüfung für ${liste(kinder)}. Dort sehen alle den nächsten Gürtel, die Module und den frühesten Prüfungstermin.`
        : 'du wurdest zum Lernen mit Training & Prüfung eingeladen. Dort findest du alle Techniken, Videos und ein Quiz für deinen nächsten Gürtel.',
    };
  }
  return {
    anrede: `Liebe Eltern von ${liste(kinder)},`,
    text: kinder.length > 1
      ? `mit diesem Link bekommen Sie Zugang zum Lernbereich von Training & Prüfung für ${liste(kinder)}.`
      : `${kinder[0]} wurde zum Lernen mit Training & Prüfung eingeladen. Mit diesem Link können Sie die Techniken, Videos und das Quiz gemeinsam nutzen.`,
  };
}

export async function einladen(ctx, db, b, { cfg, fremd }) {
  if (ctx.benutzer || !ctx.rechte.app_scopes) throw nichtGefundenFehler();
  if (!ctx.rechte.app_scopes.includes(SCOPE)) throw verbotenFehler(`Scope ${SCOPE} fehlt`, 'scope_fehlt');
  if (!(ctx.rechte.anwendung_vereine || []).includes(b.verein_id)) throw verbotenFehler('Verein nicht für diese Anwendung freigegeben', 'verein_nicht_freigegeben');
  const mail = b.email.trim().toLowerCase();
  const direkt = b.anrede === 'direkt';
  if (direkt && !b.empfaenger_id) throw ungueltigFehler('empfaenger_id fehlt', 'empfaenger_fehlt');
  if (!direkt && !b.kinder_ids.length) throw ungueltigFehler('kinder_ids fehlt', 'kinder_fehlen');
  if (direkt && b.kinder_ids.includes(b.empfaenger_id)) throw ungueltigFehler('Der Empfänger ist kein Kind der Einladung', 'empfaenger_ist_kind');
  const ids = [...(direkt ? [b.empfaenger_id] : []), ...b.kinder_ids];
  const ms = await fremd.mitglieder(db, b.verein_id, ids);
  if (ms.length !== ids.length) throw nichtGefundenFehler('Mitglied nicht gefunden');
  if (ms.some((m) => m.email !== mail)) throw fehler(422, 'Die E-Mail-Adresse gehört nicht zu allen Mitgliedern', 'email_abweichend');
  const vorname = (id) => ms.find((m) => m.id === id).vorname;
  const verein = await org.vereinFuer(ctx, db, { id: b.verein_id });
  const anw = await daten.anwendungLesen(db, ctx.anwendung);
  const appUrl = String(anw?.url || cfg.publicBaseUrl).replace(/\/+$/, '');
  const nutzlast = { selbst: direkt ? b.empfaenger_id : null, kinder: b.kinder_ids, anrede: b.anrede };

  // Ohne Ablauf (Standard): der Link ist der dauerhafte Zugang zum Lernen; widerrufen wird über eine neue Einladung oder das Sperren des Kontos
  const ablauf = cfg.lernzugangTage > 0 ? new Date(ctx.jetzt.getTime() + cfg.lernzugangTage * 86_400_000) : null;
  const gueltigBis = ablauf ? ablauf.toISOString() : null;
  const token = await inTransaktion(db, async (c) => {
    let u = await daten.kontoZurAdresse(c, mail);
    // Ein Konto mit Passwort, dessen Adresse nie bestätigt wurde, könnte jemand anderem gehören: nicht mit Kindern verknüpfen
    if (u?.passwort_hash && !u.email_bestaetigt_am) throw konfliktFehler('Zu dieser Adresse gibt es ein Konto mit unbestätigter E-Mail-Adresse', 'konto_unbestaetigt');
    if (!u) u = await daten.lernzugangKontoAnlegen(c, { benutzername: `lernzugang-${sha256(neuesToken()).slice(0, 8)}`, mail });
    await daten.lernzugangTokensWiderrufen(c, { benutzerId: u.id, vereinId: b.verein_id, jetzt: ctx.jetzt });
    const t = neuesToken();
    await daten.lernzugangTokenAnlegen(c, {
      benutzerId: u.id, vereinId: b.verein_id, hash: sha256(t), ablauf: ablauf || 'infinity', nutzlast,
    });
    return t;
  });
  const link = `${appUrl}/#lernzugang=${token}`;
  // versand 'link': keine Mail, die App zeigt Link und QR-Code (Direktzugang am Handy); der Link ist derselbe
  if (b.versand === 'link') return { ok: true, link, gueltig_bis: gueltigBis };
  const text = einladungstext({ anrede: b.anrede, empfaenger: direkt ? vorname(b.empfaenger_id) : null, kinder: b.kinder_ids.map(vorname) });
  await fremd.mail({
    to: mail, subject: `Einladung zum Lernen – ${verein.name}`,
    text: `${text.anrede}\n\n${text.text}\n\n${ablauf ? `Der Link gilt ${cfg.lernzugangTage} Tage.` : 'Den Link können Sie auf jedem Gerät immer wieder öffnen.'} Bitte geben Sie ihn nicht weiter, er ist Ihr persönlicher Zugang:\n\n${link}\n\nDein Trainer-Team von ${verein.name}\n`,
  });
  return { ok: true, link, gueltig_bis: gueltigBis };
}

export async function einloesen(ctx, db, { token, client_id: clientId, client_typ: clientTyp, geraet }, { cfg, fremd }) {
  const t = await daten.lernzugangTokenLesen(db, { hash: sha256(token), jetzt: ctx.jetzt });
  if (!t) throw nichtAngemeldetFehler(UNGUELTIG, 'link_ungueltig');
  const u = await daten.aktivesKonto(db, t.benutzer_id);
  if (!u) throw nichtAngemeldetFehler(UNGUELTIG, 'link_ungueltig');
  const n = t.nutzlast || { selbst: null, kinder: [] };
  const akteur = { ...ctx, benutzer: { id: u.id, person_id: null }, kontext: { art: 'verein', id: t.verein_id } };

  const sitzung = await inTransaktion(db, async (c) => {
    // Zugehörigkeit zuerst (gleiche Sperrreihenfolge wie bei Einladungen), dann das erste Einlösen markieren
    const alt = await daten.zugehoerigkeitSperren(c, { benutzerId: u.id, vereinId: t.verein_id });
    if (!await daten.lernzugangTokenVerbrauchen(c, { id: t.id, jetzt: ctx.jetzt })) {
      // Erneutes Öffnen: nur anmelden, nichts verknüpfen – was der Verein inzwischen entzogen hat (Zugehörigkeit, Kinder), bleibt entzogen
      if (!alt || alt.status !== 'freigegeben' || alt.geloescht_am) throw nichtAngemeldetFehler(UNGUELTIG, 'link_ungueltig');
      return u.passwort_hash ? null : fremd.sitzung(c, { benutzerId: u.id, vereinId: t.verein_id, clientId, geraet });
    }
    if (alt && alt.status !== 'freigegeben') throw konfliktFehler('Die Zugehörigkeit zu diesem Verein ist nicht freigegeben', 'zugang_gesperrt');
    await daten.zugehoerigkeitFreigeben(c, { benutzerId: u.id, vereinId: t.verein_id, jetzt: ctx.jetzt });
    const selbstVerknuepft = n.selbst ? await daten.mitgliedVerknuepfen(c, { benutzerId: u.id, vereinId: t.verein_id, mitgliedId: n.selbst }) : false;
    let kinder = 0;
    for (const m of await fremd.mitglieder(c, t.verein_id, n.kinder || [])) {
      if (m.id === n.selbst) continue;
      await daten.kindVerknuepfen(c, { benutzerId: u.id, vereinId: t.verein_id, mitgliedId: m.id, jetzt: ctx.jetzt });
      // Personenakte (Adresse, Telefon …) nur für Konten mit Passwort; ein Lernzugang sieht sie nie
      if (m.person_id && u.passwort_hash) await fremd.personZugriff(c, { personId: m.person_id, benutzerId: u.id });
      kinder++;
    }
    await daten.emailBestaetigen(c, { id: u.id, jetzt: ctx.jetzt });
    await audit.schreiben(akteur, c, {
      aktion: 'recht_vergeben', objekt_art: 'vereinszugehoerigkeit', objekt_id: u.id, alt: alt || null,
      neu: { verein_id: t.verein_id, rolle: 'mitglied', lernzugang: { selbst: selbstVerknuepft, kinder } }, grund: 'Einladung zum Lernzugang',
    });
    // Konto ohne Passwort: Sitzung wie bei /auth/login (kein Passwort-Login möglich, der Link war der Nachweis)
    return u.passwort_hash ? null : fremd.sitzung(c, { benutzerId: u.id, vereinId: t.verein_id, clientId, geraet });
  });
  if (!sitzung) return { ok: true, angemeldet: false };
  if (clientTyp === 'web') {
    const { refresh_token: rt, ...rest } = sitzung;
    return { antwort: { ok: true, angemeldet: true, ...rest }, sitzungsCookie: { wert: rt, tage: cfg.refreshTage } };
  }
  return { ok: true, angemeldet: true, ...sitzung };
}
