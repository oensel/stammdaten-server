// App-Obergrenze unter /v2: Recht → Scope, den anwendungen.scopes enthalten muss. Ohne Eintrag ist das Recht über keine App nutzbar;
// wer ein Recht neu verwendet, trägt es hier ein. Basisrechte brauchen keinen Scope.
const JE_RECHT = {
  zugehoerigkeit: 'benutzer:verwalten',
  rolle: 'rechte:verwalten',
  verbandsbaum: 'verband:verwalten', fristen: 'verband:verwalten', verbandsrolle: 'verband:verwalten',
  lizenz_aussetzung: 'lizenzen:schreiben',
  fuehrungszeugnis: 'mitglieder:efz',
  gebuehren: 'vereine:finanzen', zahlungsweise: 'vereine:finanzen', rechnungslauf: 'vereine:finanzen', fints: 'vereine:finanzen', mandate: 'zahlungen:mandate',
  forderungen: 'forderungen:verein',
  personen: 'mitglieder:verwaltung', personen_zusammenfuehrung: 'mitglieder:verwaltung',
};
const LESEN_SCHREIBEN = {
  mitglieder: ['mitglieder:lesen', 'mitglieder:schreiben'],
  vereinswechsel: ['mitglieder:lesen', 'mitglieder:schreiben'],
  mitgliedschaftsantrag: ['mitglieder:lesen', 'mitglieder:schreiben'],
  graduierung: ['graduierungen:lesen', 'graduierungen:schreiben'],
  vereine: ['vereine:lesen', 'vereine:schreiben'],
  lizenz: ['lizenzen:lesen', 'lizenzen:schreiben'],
  pruefungsordnung: ['graduierungen:lesen', 'graduierungen:schreiben'],
  pruefung: ['graduierungen:lesen', 'graduierungen:schreiben'],
  pruefung_abnahme: ['graduierungen:lesen', 'graduierungen:schreiben'],
  pruefung_abschluss: ['graduierungen:lesen', 'graduierungen:schreiben'],
  judopass_antrag: ['lizenzen:lesen', 'lizenzen:schreiben'],
  lehrgang: ['lehrgaenge:lesen', 'lehrgaenge:schreiben'],
  lehrgang_freigabe: ['lehrgaenge:lesen', 'lehrgaenge:schreiben'],
  lehrgang_teilnahme: ['lehrgaenge:lesen', 'lehrgaenge:schreiben'],
  lehrgangstyp: ['lehrgaenge:lesen', 'lehrgaenge:schreiben'],
};

export function scopeFuer(recht) {
  const [name, operation] = recht.split(':');
  if (operation === 'DELEGIEREN') return 'rechte:verwalten';
  if (Object.hasOwn(JE_RECHT, name)) return JE_RECHT[name];
  if (Object.hasOwn(LESEN_SCHREIBEN, name)) return LESEN_SCHREIBEN[name][operation === 'LESEN' ? 0 : 1];
  return null;
}

/** Alle Scopes, die ein Recht verlangen kann; die Super-Admin-Konsole ist keine App mit Obergrenze. */
export const ALLE_RECHTE_SCOPES = Object.freeze([...new Set([
  ...Object.values(JE_RECHT), ...Object.values(LESEN_SCHREIBEN).flat(), 'rechte:verwalten', 'gruppen:lesen', 'gruppen:schreiben', 'mitglieder:kontakt', 'mitglieder:schreiben', 'mitglieder:lesen',
])]);
