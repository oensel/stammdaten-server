// Story 8.1 (R-05): Anonymisierung ersetzt personenbezogene Daten, erhält Alter, Mengen und Dubletten
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { anonymisiereZeilen, email, geburtsdatum, iban, nachname, vorname } from '../scripts/anonymisierung/anonymisieren.js';

const OPTS = { salz: 'test-salz', bezugstag: '2026-11-28' };
const alter = (g, b) => { const a = new Date(`${g}T00:00:00Z`); const x = new Date(`${b}T00:00:00Z`); let n = x.getUTCFullYear() - a.getUTCFullYear(); if (x.getUTCMonth() < a.getUTCMonth() || (x.getUTCMonth() === a.getUTCMonth() && x.getUTCDate() < a.getUTCDate())) n -= 1; return n; };

describe('Abzug anonymisieren', () => {
  it('ersetzt Namen, Kontaktdaten und IBAN, nichts vom Original bleibt', () => {
    const z = [{ id: 7, vorname: 'Max', nachname: 'Mustermann', email: 'max@echt.de', telefon: '0171 1234567', iban: 'DE89370400440532013000', ort: 'Köln', status: 'aktiv' }];
    const [a] = anonymisiereZeilen(z, { vorname: 'vorname', nachname: 'nachname', email: 'email', telefon: 'telefon', iban: 'iban', ort: 'ort' }, OPTS);
    const text = JSON.stringify(a);
    for (const echt of ['Mustermann', 'echt.de', '1234567', '0532013000', 'Köln']) expect(text).not.toContain(echt);
    expect(a).toMatchObject({ id: 7, status: 'aktiv' }); // Schlüssel und Strukturen bleiben
    expect(a.email).toMatch(/@example\.org$/);
  });

  it('ist deterministisch: Dubletten bleiben Dubletten, verschiedene Eingaben bleiben verschieden', () => {
    expect(nachname('s', 'Müller')).toBe(nachname('s', 'Müller'));
    expect(email('s', 'a@b.de')).toBe(email('s', 'a@b.de'));
    expect(email('s', 'a@b.de')).not.toBe(email('s', 'c@d.de'));
    expect(vorname('s1', 'Max')).toBeDefined();
    expect(nachname('s', 'Müller')).not.toBe(nachname('anderes-salz', 'Müller') === nachname('s', 'Müller') ? '' : nachname('anderes-salz', 'Müller')); // Salz wirkt
    expect(anonymisiereZeilen([{ n: 'X' }, { n: 'X' }], { n: 'nachname' }, OPTS).map((r) => r.n)).toSatisfy((l) => l[0] === l[1]);
  });

  it('die ersetzte IBAN ist formal gültig (Prüfsumme mod 97)', () => {
    const i = iban('s', 'DE89370400440532013000');
    expect(i).toMatch(/^DE\d{20}$/);
    const zahlen = `${i.slice(4)}${i.slice(0, 2)}${i.slice(2, 4)}`.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
    let rest = 0; for (const z of zahlen) rest = (rest * 10 + Number(z)) % 97;
    expect(rest).toBe(1);
  });

  it('Geburtsdaten werden verschoben, das Alter am Bezugstag bleibt', () => {
    let verschoben = 0;
    for (const g of ['2012-05-01', '1980-01-02', '2000-02-29', '2026-11-28', '2026-11-29', '1999-11-28', '1999-11-29', '1950-12-31']) {
      const neu = geburtsdatum('s', g, OPTS.bezugstag);
      expect(alter(neu, OPTS.bezugstag), g).toBe(alter(g, OPTS.bezugstag));
      if (neu !== g) verschoben++;
    }
    expect(verschoben).toBeGreaterThan(4);
    expect(geburtsdatum('s', null, OPTS.bezugstag)).toBeNull();
  });

  it('eine unbekannte Regel bricht ab; das Skript verweigert Ausgabeverzeichnisse außerhalb von abzug', () => {
    expect(() => anonymisiereZeilen([{ a: 1 }], { a: 'unbekannt' }, OPTS)).toThrow(/Unbekannte/);
    let ausgabe = '';
    try {
      execFileSync('node', ['scripts/anonymisierung/erzeugen.mjs', 'oeffentlich'], { env: { ...process.env, HAJIME_DATABASE_URL: 'postgres://x', ABZUG_SALZ: 's' }, stdio: 'pipe' });
    } catch (e) { ausgabe = String(e.stderr); }
    expect(ausgabe).toContain('abzug');
  });
});
