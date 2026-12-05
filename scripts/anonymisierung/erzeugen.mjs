// Story 8.1: Anonymisierten Abzug aus der Hajime-Pro-Datenbank erzeugen. Aufruf:
//   HAJIME_DATABASE_URL=postgres://… ABZUG_SALZ=geheim node scripts/anonymisierung/erzeugen.mjs [ausgabeverzeichnis]
// Der Abzug entsteht nur lokal bzw. in der CI-Umgebung (Standard: abzug/, per .gitignore ausgeschlossen); CI prüft, dass nichts davon getrackt ist.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { HAJIME_TABELLEN, anonymisiereZeilen } from './anonymisieren.js';

const url = process.env.HAJIME_DATABASE_URL;
const salz = process.env.ABZUG_SALZ;
if (!url || !salz) { console.error('HAJIME_DATABASE_URL und ABZUG_SALZ sind nötig.'); process.exit(1); }
const ziel = path.resolve(process.argv[2] ?? 'abzug');
if (!/(^|[\\/])(abzug|hajime-abzug[^\\/]*)([\\/]|$)/.test(ziel)) { console.error('Der Abzug darf nur in ein Verzeichnis namens abzug oder hajime-abzug* (git-ignoriert).'); process.exit(1); }

const client = new pg.Client({ connectionString: url });
await client.connect();
await mkdir(ziel, { recursive: true });
const bezugstag = new Date().toISOString().slice(0, 10);
const bericht = {};
for (const [tabelle, spalten] of Object.entries(HAJIME_TABELLEN)) {
  const { rows } = await client.query(`select * from ${tabelle}`).catch((e) => { console.error(`Tabelle ${tabelle}: ${e.message}`); return { rows: [] }; });
  const anonym = anonymisiereZeilen(rows, spalten, { salz, bezugstag });
  await writeFile(path.join(ziel, `${tabelle}.json`), JSON.stringify(anonym));
  bericht[tabelle] = anonym.length;
}
await client.end();
await writeFile(path.join(ziel, 'bericht.json'), JSON.stringify({ erzeugt: new Date().toISOString(), bezugstag, zeilen: bericht }, null, 2));
console.log('Abzug erzeugt:', bericht);
