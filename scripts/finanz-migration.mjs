// Story 10.8: Finanz-Migration (Preise, Konten, Mandate, Zahlungsweisen). Aufruf: node scripts/finanz-migration.mjs <datei.json>
// Wiederholbar ohne Doppeleinträge. Datei: { preise: [...], konten: [{ verein_id|person_id, kontoinhaber, iban, mandate: [{ referenz, glaeubiger_verband_id|glaeubiger_verein_id }] }], zahlungsweisen: [...] }
import { readFile } from 'node:fs/promises';
import { konfigurationLaden } from '../src/config.js';
import { poolErzeugen } from '../src/db.js';
import { finanzMigration } from '../src/module/finanzen/dienst.js';
import { systemCtx } from '../src/pipeline/ctx.js';

const datei = process.argv[2];
if (!datei) { console.error('Aufruf: node scripts/finanz-migration.mjs <datei.json>'); process.exit(1); }
const cfg = konfigurationLaden();
const pool = poolErzeugen(cfg.databaseUrl);
try {
  const ctx = { ...systemCtx('migration'), rechte: { ...systemCtx('migration').rechte, super_admin: true } };
  console.log(JSON.stringify(await finanzMigration(ctx, pool, { ...JSON.parse(await readFile(datei, 'utf8')), kek: cfg.schluesselKek }), null, 2));
} finally { await pool.end(); }
