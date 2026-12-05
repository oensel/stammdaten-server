// Story 8.3 (FR-72, FR-81): Rechte-Migration ohne Rechtegewinn, mit Unterschiedsliste
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ABBILDUNG, abbilden, rechteVergleichen } from '../src/module/rechte/dienst.js';
import { systemCtx } from '../src/pipeline/ctx.js';
import { benutzerScopes } from '../src/scopes.js';
import { neueApp } from './helper.js';

let t; let lizenzRechte;
beforeAll(async () => {
  t = await neueApp();
  lizenzRechte = Object.fromEntries((await t.pool.query(`select a.schluessel, array_agg(b.recht || ':' || b.operation) as r from lizenzarten a join lizenzart_berechtigungen b on b.lizenzart_id = a.id group by a.schluessel`)).rows.map((x) => [x.schluessel, x.r]));
});
afterAll(() => t.schliessen());

const eintrag = (rolle, rechte = []) => ({ benutzer_id: `b-${rolle}-${rechte.join('')}`, verein_id: 'v', rolle, rechte, vorher: benutzerScopes({ rolle, rechte }) });

it('die Abbildung der alten Rollen und Rechte; die Rolle „helfer“ aus Hajime Pro entfällt; Unbekanntes wird gemeldet', () => {
  expect(abbilden({ rolle: 'mitglied', rechte: ['trainer', 'pruefer'] })).toEqual({ rollen: ['mitglied', 'trainer'], lizenzen: ['kyu_pruefer'], unbekannt: [], entfallen: [] });
  expect(abbilden({ rolle: 'helfer' })).toEqual({ rollen: [], lizenzen: [], unbekannt: [], entfallen: ['rolle:helfer'] });
  expect(abbilden({ rolle: 'mitglied', rechte: ['zauberer'] }).unbekannt).toEqual(['recht:zauberer']);
  expect(Object.keys(ABBILDUNG.rolle)).toContain('helfer');
});

it('der Vergleich liefert je Zugehörigkeit, was hinzukommt und was fehlt; bekannte neue Funktionen stehen in der Liste', async () => {
  const r = await rechteVergleichen(systemCtx('migration'), t.pool, {
    eintraege: [eintrag('mitglied'), eintrag('admin'), eintrag('mitglied', ['kassierer']), eintrag('mitglied', ['kassenpruefer'])], lizenzRechte,
  });
  const nach = Object.fromEntries(r.eintraege.map((e) => [e.benutzer_id, e]));
  expect(nach['b-mitglied-'].mehr).toEqual([]);
  expect(nach['b-mitglied-kassierer'].mehr).toEqual(['forderungen:verein', 'zahlungen:mandate']); // neu in Epic 5 und 10: Vereinsforderungen und Vereinsmandate für Dojo Master Pro; steht bewusst in der Unterschiedsliste
  expect(nach['b-mitglied-kassenpruefer'].mehr).toEqual([]);
  for (const e of r.eintraege) expect(e.nachher.length).toBeGreaterThanOrEqual(0);
});

it('Gewinne erscheinen in der Unterschiedsliste und werden nicht verschwiegen', async () => {
  const r = await rechteVergleichen(systemCtx('migration'), t.pool, {
    eintraege: [eintrag('mitglied', ['trainer']), eintrag('mitglied', ['pruefer']), eintrag('helfer'), eintrag('mitglied', ['unbekannt'])], lizenzRechte,
  });
  // Der Trainer legt jetzt Kyu-Prüfungen an (E105); das ist neu und steht deshalb in der Liste
  const trainer = r.eintraege.find((e) => e.benutzer_id === 'b-mitglied-trainer');
  expect(trainer.mehr).toContain('graduierungen:schreiben');
  expect(r.rechtegewinn).toBe(true);
  expect(r.unterschiede.find((u) => u.benutzer_id === 'b-mitglied-unbekannt').unbekannt).toEqual(['recht:unbekannt']);
  const helfer = r.eintraege.find((e) => e.benutzer_id === 'b-helfer-');
  expect(helfer.abbildung.entfallen).toEqual(['rolle:helfer']);
  expect(helfer.nachher).toEqual([]); // wer „helfer“ war, hat nachher keine Rechte
  expect(r.eintraege.find((e) => e.benutzer_id === 'b-mitglied-pruefer').abbildung.lizenzen).toEqual(['kyu_pruefer']);
});
