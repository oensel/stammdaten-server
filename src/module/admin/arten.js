// Bearbeitbare Objektarten der Super-Admin-Konsole: Feldbeschreibung und Anbindung an den Dienst des Fachmoduls (nie direkt an Tabellen).
import { nichtGefundenFehler, ungueltigFehler } from '../../errors.js';
import * as graduierung from '../graduierung/dienst.js';
import * as lizenzen from '../lizenzen/dienst.js';
import * as organisation from '../organisation/dienst.js';
import * as personen from '../personen/dienst.js';

const f = (name, typ, { pflicht = false, nur_lesen = false } = {}) => ({ name, typ, pflicht, nur_lesen });
const ID = f('id', 'uuid', { pflicht: true, nur_lesen: true });
const VERSION = f('aenderungs_nr', 'text', { nur_lesen: true });

/** Ergänzt Einträge mit person_id um den Namen des Mitglieds (über den Dienst des Moduls personen, nie über dessen Tabelle). */
const mitMitglied = (lesen) => async (k, db, { verein_id, ...p }) => {
  // Filter nach Verein: über die Mitglieder des Vereins (Modul personen)
  const person_ids = verein_id ? await personen.adminPersonenImVerein(k, db, { verein_id }) : null;
  const r = await lesen(k, db, { ...p, person_ids });
  const ids = [...new Set(r.eintraege.map((e) => e.person_id).filter(Boolean))];
  const namen = new Map((ids.length ? (await personen.adminPersonenLesen(k, db, { ids, limit: ids.length })).eintraege : [])
    .map((x) => [x.id, [x.vorname, x.nachname].filter(Boolean).join(' ')]));
  return { ...r, eintraege: r.eintraege.map((e) => ({ ...e, mitglied: namen.get(e.person_id) ?? null })) };
};
const MITGLIED = f('mitglied', 'text', { nur_lesen: true });

const HINWEIS_DOKUME = 'Quelle: DokuMe – Änderung nur dort';

export const ARTEN = {
  personen: {
    name: 'Mitglieder', objektArt: 'person',
    felder: [ID, f('vorname', 'text', { pflicht: true }), f('nachname', 'text', { pflicht: true }), f('geburtsdatum', 'date'), f('geschlecht', 'text'), f('nationalitaet', 'text'),
      f('strasse', 'text'), f('plz', 'text'), f('ort', 'text'), f('land', 'text', { pflicht: true }), f('email', 'text'), f('telefon', 'text'),
      f('heimatverein_id', 'uuid', { nur_lesen: true }), f('benutzer_id', 'uuid', { nur_lesen: true }), f('zusammengefuehrt_in', 'uuid', { nur_lesen: true }), VERSION],
    lesen: (k, db, p) => personen.adminPersonenLesen(k, db, p),
    aendern: (k, c, { id, version, felder }) => personen.adminPersonAendern(k, c, { id, version, aenderung: felder }),
  },
  vereine: {
    name: 'Vereine', objektArt: 'verein',
    felder: [ID, f('name', 'text', { pflicht: true }), f('kurzname', 'text'), f('vereinsnummer', 'text'), f('ort', 'text'), f('verband_id', 'uuid'), f('aufgeloest_am', 'date'),
      f('registrierung_status', 'text', { nur_lesen: true }), f('verband_pfad', 'text', { nur_lesen: true }), VERSION],
    lesen: (k, db, p) => organisation.adminVereineLesen(k, db, p),
    aendern: (k, c, { id, version, felder }) => organisation.vereinAendern(k, c, { id, version, aenderung: felder }),
  },
  verbaende: {
    name: 'Verbände', objektArt: 'verband',
    felder: [ID, f('name', 'text', { pflicht: true }), f('kurzname', 'text'), f('typ', 'text', { nur_lesen: true }), f('uebergeordnet_id', 'uuid'), f('verband_pfad', 'text', { nur_lesen: true }), VERSION],
    lesen: (k, db, p) => organisation.adminVerbaendeLesen(k, db, p),
    aendern: (k, c, { id, version, felder }) => organisation.verbandAendern(k, c, { id, version, aenderung: felder }),
  },
  gruppen: {
    name: 'Gruppen', objektArt: 'gruppe',
    felder: [ID, f('verein_id', 'uuid', { nur_lesen: true }), f('name', 'text', { pflicht: true }), f('trainingszeiten', 'text'), f('sortierung', 'int', { pflicht: true }), VERSION],
    lesen: (k, db, p) => personen.adminGruppenLesen(k, db, p),
    async aendern(k, c, { id, version, felder }) {
      const alt = (await personen.adminGruppenLesen(k, c, { ids: [id], limit: 1 })).eintraege[0];
      if (!alt) throw nichtGefundenFehler();
      return personen.gruppeAendern(k, c, { verein_id: alt.verein_id, id, version, aenderung: felder });
    },
  },
  graduierungen: {
    name: 'Graduierungen', objektArt: 'graduierung',
    felder: [ID, MITGLIED, f('person_id', 'uuid', { nur_lesen: true }), f('verein_id', 'uuid', { nur_lesen: true }), f('art', 'text', { nur_lesen: true }), f('stufe', 'int', { nur_lesen: true }),
      f('datum', 'date', { pflicht: true }), f('urkunden_nr', 'text'), f('pruefer', 'text'), f('ort', 'text'), f('quelle', 'text', { nur_lesen: true }), VERSION],
    lesen: mitMitglied((k, db, p) => graduierung.adminGraduierungenLesen(k, db, p)),
    quelle: 'dokume',
  },
  lizenzen: {
    name: 'Lizenzen', objektArt: 'lizenz',
    felder: [ID, MITGLIED, f('person_id', 'uuid', { nur_lesen: true }), f('lizenzart_id', 'uuid', { nur_lesen: true }), f('schluessel', 'text', { nur_lesen: true }), f('art_name', 'text', { nur_lesen: true }),
      f('nummer', 'text'), f('bezeichnung', 'text'), f('gueltig_von', 'date'), f('gueltig_bis', 'date'), f('widerrufen_am', 'timestamp', { nur_lesen: true }), VERSION],
    lesen: mitMitglied((k, db, p) => lizenzen.adminLizenzenLesen(k, db, p)),
    quelle: 'dokume',
  },
};

const PRUEFER = {
  text: (v) => typeof v === 'string' && v.length <= 500,
  int: (v) => Number.isInteger(v),
  uuid: (v) => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v),
  date: (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)),
};

// Quelle der Wahrheit ist DokuMe: solche Arten sind nur lesbar, alle Felder schreibgeschützt
for (const a of Object.values(ARTEN)) if (a.quelle === 'dokume') { a.hinweis = HINWEIS_DOKUME; a.felder = a.felder.map((x) => ({ ...x, nur_lesen: true })); }

export const art = (name) => {
  if (!Object.hasOwn(ARTEN, name)) throw nichtGefundenFehler();
  return ARTEN[name];
};

/** Nur bekannte, nicht schreibgeschützte Felder; Pflichtfelder nicht leer; Werte vom Typ des Feldes. */
export function felderPruefen(a, felder) {
  if (!felder || typeof felder !== 'object' || !Object.keys(felder).length) throw ungueltigFehler('Keine Felder angegeben');
  for (const [name, wert] of Object.entries(felder)) {
    const d = a.felder.find((x) => x.name === name);
    if (!d || d.nur_lesen) throw ungueltigFehler(`Feld nicht änderbar: ${name}`, 'feld_nicht_aenderbar');
    if (wert === null) { if (d.pflicht) throw ungueltigFehler(`Pflichtfeld: ${name}`, 'pflichtfeld'); continue; }
    if (!PRUEFER[d.typ]?.(wert)) throw ungueltigFehler(`Ungültiger Wert für ${name}`, 'wert_ungueltig');
  }
}
