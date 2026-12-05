// Story 8.1 (R-05): Anonymisierung eines Abzugs aus Hajime Pro. Reine Funktionen: gleiche Eingabe ergibt gleiche Ausgabe, damit Dubletten Dubletten bleiben
// und Mengen und Strukturen echt sind. Namen, Kontaktdaten und IBAN werden ersetzt, Geburtsdaten verschoben (das Alter am Bezugstag bleibt).
import { createHash } from 'node:crypto';

const hash = (salz, wert) => createHash('sha256').update(`${salz}|${wert}`).digest();
const zahl = (salz, wert, max) => hash(salz, wert).readUInt32BE(0) % max;

const VORNAMEN = ['Anna', 'Ben', 'Clara', 'David', 'Elif', 'Felix', 'Greta', 'Hannes', 'Ida', 'Jonas', 'Katja', 'Leon', 'Mara', 'Niko', 'Olga', 'Paul', 'Rosa', 'Sven', 'Tina', 'Uwe'];
const NACHNAMEN = ['Adler', 'Bauer', 'Conrad', 'Dietz', 'Engel', 'Fuchs', 'Graf', 'Hahn', 'Ibsen', 'Jung', 'Koch', 'Lang', 'Maier', 'Neumann', 'Otto', 'Pohl', 'Quast', 'Roth', 'Specht', 'Thiel'];
const ORTE = ['Musterstadt', 'Beispielheim', 'Testdorf', 'Probenau', 'Demberg'];

export const vorname = (salz, wert) => (wert == null ? wert : VORNAMEN[zahl(`${salz}v`, wert, VORNAMEN.length)]);
export const nachname = (salz, wert) => (wert == null ? wert : `${NACHNAMEN[zahl(`${salz}n`, wert, NACHNAMEN.length)]}${zahl(`${salz}x`, wert, 90) + 10}`);
export const email = (salz, wert) => (wert == null ? wert : `person${hash(`${salz}e`, wert).toString('hex').slice(0, 10)}@example.org`);
export const telefon = (salz, wert) => (wert == null ? wert : `0151 ${String(zahl(`${salz}t`, wert, 10_000_000)).padStart(7, '0')}`);
export const strasse = (salz, wert) => (wert == null ? wert : `Musterweg ${zahl(`${salz}s`, wert, 98) + 1}`);
export const ort = (salz, wert) => (wert == null ? wert : ORTE[zahl(`${salz}o`, wert, ORTE.length)]);
export const plz = (salz, wert) => (wert == null ? wert : String(10_000 + zahl(`${salz}p`, wert, 89_999)));
export const freitext = (wert) => (wert == null || wert === '' ? wert : '[entfernt]');

/** Prüfsumme nach ISO 7064 (mod 97-10), damit die ersetzte IBAN formal gültig ist. */
function pruefziffern(bban, land = 'DE') {
  const zahlen = `${bban}${land}00`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const z of zahlen) rest = (rest * 10 + Number(z)) % 97;
  return String(98 - rest).padStart(2, '0');
}
export function iban(salz, wert) {
  if (wert == null || wert === '') return wert;
  const bban = String(zahl(`${salz}i`, wert, 1e9)).padStart(9, '0') + String(zahl(`${salz}j`, wert, 1e9)).padStart(9, '0');
  return `DE${pruefziffern(bban)}${bban}`;
}

const TAG = 86_400_000;
const alterAm = (geburt, bezug) => {
  let a = bezug.getUTCFullYear() - geburt.getUTCFullYear();
  if (bezug.getUTCMonth() < geburt.getUTCMonth() || (bezug.getUTCMonth() === geburt.getUTCMonth() && bezug.getUTCDate() < geburt.getUTCDate())) a -= 1;
  return a;
};
/** Verschiebt das Geburtsdatum so, dass das Alter am Bezugstag gleich bleibt (nur Tag und Monat ändern sich). */
export function geburtsdatum(salz, wert, bezugstag) {
  if (wert == null || wert === '') return wert;
  const g = new Date(`${String(wert).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(g.getTime())) return wert;
  const bezug = new Date(`${bezugstag}T00:00:00Z`);
  const alter = alterAm(g, bezug);
  // Fenster der Geburtstage, die zu diesem Alter führen: (bezug − (alter+1) Jahre, bezug − alter Jahre]
  const ende = new Date(Date.UTC(bezug.getUTCFullYear() - alter, bezug.getUTCMonth(), bezug.getUTCDate()));
  const anfang = new Date(Date.UTC(bezug.getUTCFullYear() - alter - 1, bezug.getUTCMonth(), bezug.getUTCDate()));
  const spanne = Math.round((ende - anfang) / TAG);
  const neu = new Date(anfang.getTime() + (1 + zahl(`${salz}g`, wert, spanne)) * TAG);
  return neu.toISOString().slice(0, 10);
}

const REGELN = {
  vorname, nachname, email, telefon, strasse, ort, plz, iban,
  kontoinhaber: (s, w) => (w == null ? w : `${vorname(s, w)} ${nachname(s, w)}`),
  freitext: (_s, w) => freitext(w),
};

/**
 * Wendet eine Tabellenbeschreibung auf Zeilen an: `spalten` = { spaltenname: regel }; alle übrigen Spalten bleiben (Schlüssel, Zahlen, Status).
 * Mit `behalten` bleiben Spalten ungeprüft erhalten; unbekannte Regeln brechen ab, damit nichts versehentlich unverändert durchgeht.
 */
export function anonymisiereZeilen(zeilen, spalten, { salz, bezugstag }) {
  for (const regel of Object.values(spalten)) if (regel !== 'geburtsdatum' && !Object.hasOwn(REGELN, regel)) throw new Error(`Unbekannte Anonymisierungsregel: ${regel}`);
  return zeilen.map((z) => {
    const neu = { ...z };
    for (const [spalte, regel] of Object.entries(spalten)) {
      if (!(spalte in z)) continue;
      neu[spalte] = regel === 'geburtsdatum' ? geburtsdatum(salz, z[spalte], bezugstag) : REGELN[regel](salz, z[spalte]);
    }
    return neu;
  });
}

/** Spaltenregeln der Hajime-Pro-Tabellen mit personenbezogenen Daten (Stand der Migrationen 2026); neue Spalten ergänzen, bevor ein Abzug entsteht. */
export const HAJIME_TABELLEN = {
  vereine: { name: 'nachname', kontakt_email: 'email', kontakt_telefon: 'telefon', strasse: 'strasse', plz: 'plz', ort: 'ort', iban: 'iban', kontoinhaber: 'kontoinhaber' },
  benutzer: { vorname: 'vorname', nachname: 'nachname', email: 'email', telefon: 'telefon' },
  turnier_teilnehmer: { vorname: 'vorname', nachname: 'nachname', geburtsdatum: 'geburtsdatum', email: 'email', bemerkung: 'freitext' },
};
