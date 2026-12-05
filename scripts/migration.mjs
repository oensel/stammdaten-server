// Story 8.2: Personen-Migration und Trockenlauf. Aufruf:
//   node scripts/migration.mjs <quelle> <datei.json> [--echt --snapshot-bestaetigt]
// Ohne --echt ist es ein Trockenlauf (alles läuft, nichts bleibt); ein echter Lauf verlangt die Bestätigung des Snapshots für den Rückweg.
import { readFile } from 'node:fs/promises';
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db.js';
import { migrationLaufen } from '../src/module/personen/dienst.js';
import { systemCtx } from '../src/pipeline/ctx.js';

const [quelle, datei, ...flags] = process.argv.slice(2);
if (!quelle || !datei) { console.error('Aufruf: node scripts/migration.mjs <quelle> <datei.json> [--echt --snapshot-bestaetigt]'); process.exit(1); }
const pool = createPool(loadConfig().databaseUrl);
try {
  const zeilen = JSON.parse(await readFile(datei, 'utf8'));
  const bericht = await migrationLaufen(systemCtx('migration'), pool, { quelle, zeilen, trocken: !flags.includes('--echt'), snapshot: flags.includes('--snapshot-bestaetigt') });
  console.log(JSON.stringify(bericht, null, 2));
} finally { await pool.end(); }
