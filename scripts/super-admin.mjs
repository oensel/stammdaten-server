// Super-Admin anlegen bzw. ein vorhandenes Konto dazu machen. Nur mit Zugriff auf den Server:
//   npm run super-admin -- <benutzername> [email]
// Das Passwort wird abgefragt (oder aus SUPER_ADMIN_PASSWORT gelesen) und nie ausgegeben oder geloggt.
import { createInterface } from 'node:readline/promises';
import { konfigurationLaden } from '../src/config.js';
import { poolErzeugen } from '../src/db.js';
import { geheimnisHashen, PW_MIN } from '../src/passwords.js';

const name = process.argv[2];
if (!name) { console.error('Aufruf: npm run super-admin -- <benutzername> [email]'); process.exit(1); }
const email = process.argv[3] ?? (name.includes('@') ? name : null);

let passwort = process.env.SUPER_ADMIN_PASSWORT;
if (!passwort) {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = (s) => { if (s.includes('Passwort')) rl.output.write(s); }; // Eingabe nicht anzeigen
  passwort = await rl.question('Passwort: ');
  rl.close();
  process.stdout.write('\n');
}
if (!passwort || passwort.length < PW_MIN) { console.error(`Passwort fehlt oder ist kürzer als ${PW_MIN} Zeichen`); process.exit(1); }

const pool = poolErzeugen(konfigurationLaden().databaseUrl);
try {
  const hash = await geheimnisHashen(passwort);
  const vorhanden = (await pool.query('select id from benutzer where lower(benutzername) = lower($1) and geloescht_am is null', [name])).rows[0];
  if (vorhanden) {
    await pool.query('update benutzer set ist_super_admin = true, passwort_hash = $2, email = coalesce(email, $3), passwort_geaendert_am = now() where id = $1', [vorhanden.id, hash, email]);
    console.log(`„${name}“ ist jetzt Super-Admin (Passwort neu gesetzt).`);
  } else {
    await pool.query(
      `insert into benutzer (benutzername, email, passwort_hash, ist_super_admin, email_bestaetigt_am, passwort_geaendert_am) values ($1, $2, $3, true, now(), now())`,
      [name, email, hash]);
    console.log(`Super-Admin „${name}“ angelegt. Den zweiten Faktor beim ersten Login einrichten.`);
  }
} finally {
  await pool.end();
}
