// Startet ein Wegwerf-PostgreSQL, bereitet eine Vorlagen-Datenbank (Schema + Demo-Seed) vor. Jede Testdatei klont sie.
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { poolErzeugen } from '../src/db.js';
import { schemaMigrieren } from '../src/migrate.js';
import { ladeSchluessel } from '../src/keys.js';
import { anwendungVereineAnlegen, clientGeheimnisSetzen, demoAnlegen } from '../src/seed.js';
import { konfigurationLaden } from '../src/config.js';

const PORT = Number(process.env.TEST_PG_PORT ?? 54330);
let pg; let dir;

export async function setup({ provide }) {
  dir = await mkdtemp(path.join(os.tmpdir(), 'stammdaten-test-'));
  pg = new EmbeddedPostgres({
    databaseDir: dir, user: 'postgres', password: 'postgres', port: PORT, persistent: true, // gelöscht wird unten mit Wiederholung, Windows hält Dateien kurz fest
    initdbFlags: ['--encoding=UTF8', '--no-locale'], onLog: () => {}, onError: () => {},
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('vorlage');
  const base = `postgres://postgres:postgres@127.0.0.1:${PORT}`;
  const cfg = konfigurationLaden();
  const pool = poolErzeugen(`${base}/vorlage`);
  await schemaMigrieren(pool);
  await ladeSchluessel(pool, cfg.schluesselKek);
  await demoAnlegen(pool, cfg.demoPasswort);
  await clientGeheimnisSetzen(pool, cfg.demoClientGeheimnis);
  await anwendungVereineAnlegen(pool, ['kyu-manager-pro']);
  await pool.end();
  provide('pgBase', base);
}

export async function teardown() {
  await pg?.stop();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
}
