// Migrationen (db/schema.sql) einspielen und Demo-Daten anlegen:  npm run db:setup
// Ohne Demo-Daten (Start mit leerem Bestand, Registrierung über DokuMe):  npm run db:setup -- --leer
import { konfigurationLaden } from '../src/config.js';
import { poolErzeugen } from '../src/db.js';
import { schemaMigrieren } from '../src/migrate.js';
import { ladeSchluessel } from '../src/keys.js';
import { anwendungAdressenAnlegen, anwendungVereineAnlegen, clientGeheimnisSetzen, dachverbandAnlegen, demoAnlegen } from '../src/seed.js';

const cfg = konfigurationLaden();
const pool = poolErzeugen(cfg.databaseUrl);
try {
  const m = await schemaMigrieren(pool);
  console.log(m.length ? `Migrationen: ${m.join(', ')}` : 'Migrationen: nichts zu tun');
  await ladeSchluessel(pool, cfg.schluesselKek);
  await clientGeheimnisSetzen(pool, cfg.demoClientGeheimnis);
  await anwendungAdressenAnlegen(pool);
  await dachverbandAnlegen(pool);
  if (process.argv.includes('--leer')) {
    console.log('Ohne Demo-Daten eingerichtet');
  } else {
    const s = await demoAnlegen(pool, cfg.demoPasswort);
    await anwendungVereineAnlegen(pool);
    console.log(s.uebersprungen ? 'Demo-Daten: schon vorhanden' : 'Demo-Daten angelegt (Zugänge siehe README, Passwort DEMO_PASSWORT)');
  }
} finally {
  await pool.end();
}
