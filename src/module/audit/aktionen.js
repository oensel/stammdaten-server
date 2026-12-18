// Zentrale Liste der auditpflichtigen Aktionen: genau NFR-18. Jede Aktion braucht in ihrer Story einen Audit-Test (AD-6).
export const AKTIONEN = Object.freeze([
  'verband_angelegt', 'verband_geaendert', 'verein_angelegt', 'verein_geaendert', 'verein_verbandswechsel', 'frist_geaendert',
  'recht_vergeben', 'recht_entzogen',
  'person_zusammengefuehrt',
  'geloescht',
  'lv_direktaenderung',
  'startrecht_geaendert',
  'pruefung_korrigiert',
  'lehrgang_abgeschlossen', 'lehrgang_freigegeben', 'lehrgang_selbst_freigegeben', 'lehrgang_geaendert', 'lehrgang_abgesagt', 'nachweis_widerrufen',
  'stellvertreter_ernannt', 'stellvertreter_entzogen', 'stellvertreter_abgewiesen',
  'lizenz_verlaengert', 'lizenz_ausgestellt', 'lizenz_ausgesetzt', 'lizenz_widerrufen', 'lizenzart_geaendert',
  'bankdaten_notfallzugriff',
  'gebuehrenregel_geaendert', 'entscheidungsebene_geaendert',
  'super_admin_ernannt', 'super_admin_entzogen', 'plattform_abrechnung_gelaufen', 'anwendungspreis_gesetzt', 'anwendungspreis_geloescht', 'turnierpreis_gesetzt', 'turnierpreis_geloescht', 'turnier_abgerechnet', 'stammdaten_geaendert', 'ansicht_als_gestartet',
]);
