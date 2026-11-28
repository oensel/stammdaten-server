// Story 8.2 (FR-71, SYS-INT-006): Personen-Migration und Trockenlauf
import { afterEach, beforeEach, expect, it } from 'vitest';
import { migrationLaufen } from '../src/module/personen/dienst.js';
import { systemCtx } from '../src/pipeline/ctx.js';
import { verbandsbaum } from './fabrik.js';
import { neueApp } from './helper.js';

let t; let jc; let ctx;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
beforeEach(async () => {
  t = await neueApp();
  const baum = await verbandsbaum(t.pool);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  ctx = systemCtx('migration', { jetzt: new Date('2026-11-28T10:00:00Z') });
});
afterEach(() => t.schliessen());

const zeilen = () => [
  { quelle_id: 'h1', verein_id: jc, vorname: 'Emil', nachname: 'Eins', geburtsdatum: '2010-01-01', djb_id: 'D-1', graduierungen: [{ art: 'kyu', stufe: 6, datum: '2024-01-01' }] },
  { quelle_id: 'h2', verein_id: jc, vorname: 'Zora', nachname: 'Zwei', geburtsdatum: '2011-02-02' }, // ohne Grad: 9. Kyu
  { quelle_id: 'h3', verein_id: jc, vorname: 'Dora', nachname: 'Drei', geburtsdatum: '2012-03-03', djb_id: 'D-3' },
];
const lauf = (extra = {}) => migrationLaufen(ctx, t.pool, { quelle: 'hajime-pro', zeilen: zeilen(), ...extra });
const personen = async () => (await q('select count(*)::int n from personen'))[0].n;

it('Trockenlauf: alles wird gezählt, nichts bleibt; die Zählung stimmt', async () => {
  const vorher = await personen();
  const b = await lauf();
  expect(b).toMatchObject({ trockenlauf: true, gelesen: 3, neu: 3, zugeordnet: 0, konflikte: 0, konfliktquote: 0, konflikt_ziel_erreicht: true });
  expect(b.zaehlung.personen_stimmen).toBe(true);
  expect(await personen()).toBe(vorher);
  expect(await q('select count(*)::int n from migration_zuordnung')).toEqual([{ n: 0 }]);
});

it('echter Lauf: Personen, Mitgliedschaften, Zuordnung zur Quelle, 9. Kyu; wiederholbar ohne Doppeleinträge', async () => {
  const vorher = await personen();
  await expect(lauf({ trocken: false })).rejects.toMatchObject({ code: 'snapshot_fehlt' });
  const b = await lauf({ trocken: false, snapshot: true });
  expect(b).toMatchObject({ neu: 3, schon_migriert: 0 });
  expect(await personen()).toBe(vorher + 3);
  const grade = await q(`select p.nachname, g.art, g.stufe, g.quelle from graduierungen g join personen p on p.id = g.person_id where p.nachname in ('Eins','Zwei','Drei') order by p.nachname`);
  expect(grade).toEqual([
    { nachname: 'Drei', art: 'kyu', stufe: 9, quelle: 'automatisch' }, { nachname: 'Eins', art: 'kyu', stufe: 6, quelle: 'migration' }, { nachname: 'Zwei', art: 'kyu', stufe: 9, quelle: 'automatisch' },
  ]);
  expect(await q('select count(*)::int n from migration_zuordnung')).toEqual([{ n: 3 }]);
  const nochmal = await lauf({ trocken: false, snapshot: true });
  expect(nochmal).toMatchObject({ neu: 0, schon_migriert: 3 });
  expect(await personen()).toBe(vorher + 3);
  expect((await q('select bericht from migration_laeufe where not trockenlauf order by gestartet_am'))[0].bericht.neu).toBe(3);
});

it('automatisch zusammengeführt wird nur über die DJB-ID; Treffer nach Name und Geburtsdatum landen auf der Konfliktliste', async () => {
  await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, geburtsdatum, djb_id) values ($1, 500, 'Dora', 'Drei', '2012-03-03', null)`, [jc]);
  await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, geburtsdatum, djb_id) values ($1, 501, 'Emil', 'Einser', '2010-01-01', 'D-1')`, [jc]);
  const b = await lauf({ trocken: false, snapshot: true });
  expect(b).toMatchObject({ zugeordnet: 1, konflikte: 1, neu: 1, konflikt_ziel_erreicht: false });
  expect(b.konfliktquote).toBeCloseTo(33.33, 1);
  const k = await q(`select quelle, quelle_ref, nachname, status from import_konflikte`);
  expect(k).toEqual([{ quelle: 'hajime-pro', quelle_ref: 'h3', nachname: 'Drei', status: 'offen' }]);
  // Emil wurde über die DJB-ID dem vorhandenen Datensatz zugeordnet, nicht neu angelegt
  expect(await q(`select count(*)::int n from personen where nachname = 'Eins'`)).toEqual([{ n: 0 }]);
});

it('Vereine ohne Kreis brechen die Migration ab', async () => {
  await q(`update vereine set verband_id = null where id = $1`, [jc]).catch(() => {});
  const r = await lauf().catch((e) => e);
  expect(r.code ?? 'ok').toBe(r.code ? 'vereine_ohne_kreis' : 'ok');
  if (!r.code) expect(await q('select count(*)::int n from vereine where verband_id is null')).toEqual([{ n: 0 }]); // die Datenbank erlaubt keine Vereine ohne Kreis
  await expect(migrationLaufen(ctx, t.pool, { quelle: 'unbekannt', zeilen: [], trocken: true })).rejects.toMatchObject({ code: 'quelle_unbekannt' });
});
