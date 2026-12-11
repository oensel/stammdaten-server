// Zweiten Faktor eines Super-Admins zurücksetzen (Gerät und Ersatzcodes verloren). Nur mit Zugriff auf den Server:
//   npm run 2fa:reset -- <benutzername>
// Danach muss der Faktor beim nächsten Login neu eingerichtet werden; alle Sitzungen des Kontos enden.
import { konfigurationLaden } from '../src/config.js';
import { widerrufeAlle } from '../src/auth.js';
import { poolErzeugen, tx } from '../src/db.js';

const name = process.argv[2];
if (!name) { console.error('Aufruf: npm run 2fa:reset -- <benutzername>'); process.exit(1); }
const pool = poolErzeugen(konfigurationLaden().databaseUrl);
try {
  const u = (await pool.query('select id, ist_super_admin from benutzer where lower(benutzername) = lower($1) and geloescht_am is null', [name])).rows[0];
  if (!u) { console.error(`Benutzer „${name}“ gibt es nicht`); process.exit(1); }
  if (!u.ist_super_admin) { console.error('Das Konto ist kein Super-Admin'); process.exit(1); }
  const s = await tx(pool, async (c) => {
    await c.query('update benutzer set totp_geheimnis_verschluesselt = null, totp_aktiv_am = null, totp_letzter_schritt = null where id = $1', [u.id]);
    await c.query('delete from totp_ersatz_codes where benutzer_id = $1', [u.id]);
    return widerrufeAlle(c, u.id);
  });
  console.log(`Zweiter Faktor von „${name}“ zurückgesetzt, ${s.length} Sitzung(en) beendet. Neu einrichten beim nächsten Login.`);
} finally {
  await pool.end();
}
