// Benachrichtigungsarten: art → (daten) => { titel, text }. Jede Story ergänzt ihre Art.
export const ARTEN = Object.freeze({
  hinweis: ({ titel, text }) => ({ titel, text }),
  zugehoerigkeit_angefragt: ({ name }) => ({
    titel: 'Neue Anfrage zur Vereinszugehörigkeit',
    text: `${name} möchte dem Verein zugeordnet werden. Bitte die Anfrage freigeben oder ablehnen.`,
  }),
  zugriff_erteilt: ({ vorname }) => ({ titel: 'Neuer Zugriff auf Personendaten', text: `Für ${vorname} wurde ein weiterer Zugriff auf die Daten erteilt.` }),
  zugriff_entzogen: ({ vorname }) => ({ titel: 'Zugriff auf Personendaten beendet', text: `Für ${vorname} wurde ein Zugriff auf die Daten beendet.` }),
  antrag_eingegangen: () => ({ titel: 'Neuer Mitgliedschaftsantrag', text: 'Ein neuer Antrag auf Mitgliedschaft liegt vor. Bitte annehmen oder ablehnen.' }),
  antrag_erinnerung: () => ({ titel: 'Offener Mitgliedschaftsantrag', text: 'Ein Mitgliedschaftsantrag wartet noch auf eure Entscheidung und verfällt sonst.' }),
  antrag_gestellt: ({ vorname, verein }) => ({ titel: 'Mitgliedschaftsantrag gestellt', text: `Für ${vorname} wurde eine Mitgliedschaft im Verein ${verein} beantragt. War das nicht gewollt, wende dich bitte an den Verein.` }),
  antrag_entschieden: ({ verein, ergebnis }) => ({ titel: 'Mitgliedschaftsantrag', text: `Der Antrag auf Mitgliedschaft im Verein ${verein} wurde ${ergebnis}.` }),
  antrag_verfallen: ({ verein }) => ({ titel: 'Mitgliedschaftsantrag verfallen', text: `Der Antrag auf Mitgliedschaft im Verein ${verein} ist ohne Entscheidung verfallen.` }),
  person_zusammengefuehrt: () => ({ titel: 'Personen zusammengeführt', text: 'Der Landesverband hat zwei Datensätze derselben Person zusammengeführt. Die Mitgliedschaften bleiben bestehen.' }),
  lizenz_laeuft_ab: ({ lizenz, bis }) => ({ titel: 'Lizenz läuft ab', text: `Die Lizenz ${lizenz} läuft am ${bis} ab. Bitte rechtzeitig verlängern.` }),
  fuehrungszeugnis_erinnerung: () => ({ titel: 'Führungszeugnis-Einsicht', text: 'Eine Einsicht ins erweiterte Führungszeugnis liegt über ein Jahr zurück. Bitte prüft, ob die Tätigkeit fortbesteht, und beendet sie sonst.' }),
  forderung_zurueckgestellt: ({ gebuehr, datum }) => ({ titel: 'Forderung zurückgestellt', text: `Für die Gebühr ${gebuehr} (Leistung am ${datum}) ist kein Preis hinterlegt. Die Forderung ist zurückgestellt, bis ein Preis festgelegt wird.` }),
  graduierung_geburtsdatum_fehlt: () => ({ titel: 'Geburtsdatum fehlt', text: 'Für eine Graduierung nach bestandener Prüfung fehlt das Geburtsdatum. Bitte tragt es nach, sonst kann das Mindestalter nicht geprüft werden.' }),
  person_geloescht: () => ({ titel: 'Person gelöscht', text: 'Der Landesverband hat eine versehentlich angelegte, leere Person gelöscht.' }),
  transfer_eingegangen: () => ({ titel: 'Neuer Transfer', text: 'Ein Verein hat ein Mitglied an euch gesendet. Bitte annehmen oder ablehnen.' }),
  transfer_entschieden: ({ ergebnis }) => ({ titel: 'Transfer', text: `Der gesendete Transfer wurde ${ergebnis}.` }),
  verein_verbandswechsel: ({ verein, alt, neu }) => ({
    titel: `Verbandswechsel: ${verein}`,
    text: `Der Verein ${verein} ist vom Verband ${alt} zum Verband ${neu} gewechselt. Die Verbandsrechte gelten ab sofort nach der neuen Zuordnung.`,
  }),
});
