// Nur Migrationen und Signaturschlüssel, ohne Demo-Daten – für Produktion:  npm run db:migrieren
import { konfigurationLaden } from '../src/config.js';
import { poolErzeugen } from '../src/db.js';
import { schemaMigrieren } from '../src/migrate.js';
import { ladeSchluessel } from '../src/keys.js';

const cfg = konfigurationLaden();
const pool = poolErzeugen(cfg.databaseUrl);
try {
  const m = await schemaMigrieren(pool);
  console.log(m.length ? `Migrationen: ${m.join(', ')}` : 'Migrationen: nichts zu tun');
  await ladeSchluessel(pool, cfg.schluesselKek);
} finally {
  await pool.end();
}
