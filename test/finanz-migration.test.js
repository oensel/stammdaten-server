// Story 10.8 (FR-73): Finanz-Migration: Preise, Konten, Mandate, Zahlungsweisen, wiederholbar
import { afterEach, beforeEach, expect, it } from 'vitest';
import { finanzMigration } from '../src/module/finanzen/dienst.js';
import { cfgDefault } from './helper.js';
import { verbandsbaum } from './fabrik.js';
import { neueApp } from './helper.js';

let t; let baum; let jc; let ctx;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const kek = cfgDefault?.schluesselKek ?? '0'.repeat(63) + '1';
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await q(`insert into konten (verband_id, kontoinhaber, iban_verschluesselt, iban_hash, iban_maske) values ($1, 'LV', 'x', 'h', 'm')`, [baum.lv]);
  await q(`insert into glaeubiger (verband_id, glaeubiger_id, konto_id) select $1, 'DE98ZZZ09999999999', id from konten where verband_id = $1`, [baum.lv]);
  ctx = { benutzer: null, rechte: { super_admin: true, geraet: false }, jetzt: new Date('2026-06-15T10:00:00Z') };
});
afterEach(() => t.schliessen());

const daten = () => ({
  preise: [{ art: 'judopass', preis_cent: 1500, gueltig_ab: '2020-01-01' }, { art: 'jahressichtmarke', preis_cent: 700, gueltig_ab: '2020-01-01' }, { art: 'modulgebuehr_kyu', preis_cent: 0, gueltig_ab: '2020-01-01', ziel_stufe: 5 }],
  konten: [{ verein_id: jc, kontoinhaber: 'JC Demo e.V.', iban: 'DE44 5001 0517 5407 3249 31', mandate: [{ referenz: 'DOJO-MANDAT-0001', glaeubiger_verband_id: baum.lv, erteilt_am: '2024-03-01T00:00:00Z' }] }],
  zahlungsweisen: [{ verein_id: jc, verband_id: baum.lv, art: 'lastschrift', gueltig_ab: '2026-01-01', mandat_referenz: 'DOJO-MANDAT-0001' }],
  kek,
});

it('übernimmt Preise als DJB-Regeln, Konten mit gleicher Mandatsreferenz und verschlüsselter IBAN, die Zahlungsweise als ersten Eintrag', async () => {
  const b = await finanzMigration(ctx, t.pool, daten());
  expect(b).toEqual({ regeln: 3, konten: 1, mandate: 1, zahlungsweisen: 1 });
  expect(await q('select art, preis_cent, ebene, setzer_verband_id from gebuehrenregeln order by art')).toEqual([
    { art: 'jahressichtmarke', preis_cent: 700, ebene: 1, setzer_verband_id: baum.djb }, { art: 'judopass', preis_cent: 1500, ebene: 1, setzer_verband_id: baum.djb }, { art: 'modulgebuehr_kyu', preis_cent: 0, ebene: 1, setzer_verband_id: baum.djb },
  ]);
  const k = (await q('select iban_verschluesselt, iban_maske from konten where verein_id = $1', [jc]))[0];
  expect(k.iban_verschluesselt).not.toContain('DE44');
  expect(k.iban_maske).toBe('DE44 **** **** **** 4931');
  expect(await q('select referenz, quelle, status from mandate')).toEqual([{ referenz: 'DOJO-MANDAT-0001', quelle: 'migration', status: 'aktiv' }]);
  expect(await q(`select art, grund from verein_zahlungsweise`)).toEqual([{ art: 'lastschrift', grund: 'Migration' }]);
});

it('ein zweiter Lauf mit denselben Daten legt nichts doppelt an', async () => {
  await finanzMigration(ctx, t.pool, daten());
  const b = await finanzMigration(ctx, t.pool, daten());
  expect(b).toEqual({ regeln: 0, konten: 0, mandate: 0, zahlungsweisen: 0 });
  expect((await q('select count(*)::int n from konten where verein_id = $1', [jc]))[0].n).toBe(1);
  expect((await q('select count(*)::int n from mandate'))[0].n).toBe(1);
});

it('Lastschrift ohne Mandat wird abgewiesen, ungültige IBANs ebenso; nur der Super-Admin darf', async () => {
  const d = daten();
  d.zahlungsweisen[0].mandat_referenz = 'GIBT-ES-NICHT';
  await expect(finanzMigration(ctx, t.pool, d)).rejects.toMatchObject({ code: 'mandat_fehlt' });
  const e = daten();
  e.konten[0].iban = 'DE00 0000 0000 0000 0000 00';
  await expect(finanzMigration(ctx, t.pool, e)).rejects.toMatchObject({ code: 'iban_ungueltig' });
  expect((await q('select count(*)::int n from gebuehrenregeln'))[0].n).toBe(0); // alles oder nichts
  await expect(finanzMigration({ ...ctx, rechte: { super_admin: false } }, t.pool, daten())).rejects.toMatchObject({ status: 404 });
});
