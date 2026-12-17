// Startet ein Wegwerf-PostgreSQL, bereitet eine Vorlagen-Datenbank (Schema + Demo-Seed) vor. Jede Testdatei klont sie.
import { cp, mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import { poolErzeugen } from '../src/db.js';
import { schemaMigrieren } from '../src/migrate.js';
import { ladeSchluessel } from '../src/keys.js';
import { anwendungVereineAnlegen, clientGeheimnisSetzen, demoAnlegen } from '../src/seed.js';
import { konfigurationLaden } from '../src/config.js';
import { workerZahl } from './worker-zahl.js';

let instanzen = []; let wurzel;

/** Prüft, ob der Port auf 127.0.0.1 frei ist; mit 0 vergibt das Betriebssystem einen freien Port. */
function portBelegen(port) {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      const frei = s.address().port;
      s.close(() => resolve(frei));
    });
  });
}

/** TEST_PG_PORT gesetzt: genau ab diesem Port (einer je Worker), belegt → klare Fehlermeldung. Sonst freie Ports, damit parallele Läufe sich nicht stören. */
async function portsWaehlen(anzahl) {
  const gewuenscht = process.env.TEST_PG_PORT;
  const ports = [];
  for (let i = 0; i < anzahl; i++) {
    if (!gewuenscht) { ports.push(await portBelegen(0)); continue; }
    const p = Number(gewuenscht) + i;
    try {
      ports.push(await portBelegen(p));
    } catch (e) {
      throw new Error(`Test-PostgreSQL: Port ${p} (TEST_PG_PORT=${gewuenscht}, ${anzahl} Instanzen) ist belegt (${e.code}) – läuft schon ein anderer Testlauf? TEST_PG_PORT weglassen, dann werden freie Ports gewählt.`);
    }
  }
  return ports;
}

async function starten(databaseDir, port) {
  const fehler = [];
  const pg = new EmbeddedPostgres({
    databaseDir, user: 'postgres', password: 'postgres', port, persistent: true, // gelöscht wird unten mit Wiederholung, Windows hält Dateien kurz fest
    initdbFlags: ['--encoding=UTF8', '--no-locale'],
    // Wegwerf-Instanz: Dauerhaftigkeit ist egal, Schreiben auf die Platte kostet die meiste Zeit
    postgresFlags: ['-c', 'fsync=off', '-c', 'synchronous_commit=off', '-c', 'full_page_writes=off'],
    onLog: (m) => { fehler.push(String(m)); }, onError: (m) => { fehler.push(String(m)); },
  });
  return {
    pg,
    async init() { await pg.initialise(); },
    async start() {
      try { await pg.start(); } catch (e) {
        throw new Error(`Test-PostgreSQL startet nicht auf Port ${port}: ${e?.message ?? 'Prozess beendet'}\n${fehler.slice(-10).join('')}`);
      }
      fehler.length = 0;
    },
  };
}

export async function setup({ provide }) {
  const ports = await portsWaehlen(workerZahl);
  wurzel = await mkdtemp(path.join(os.tmpdir(), 'stammdaten-test-'));
  const verzeichnis = (i) => path.join(wurzel, `pg${i}`);

  // Erste Instanz: Vorlage bauen (Schema + Demo-Seed), danach sauber anhalten und das Datenverzeichnis für die übrigen kopieren
  const erste = await starten(verzeichnis(0), ports[0]);
  await erste.init();
  await erste.start();
  instanzen.push(erste.pg);
  await erste.pg.createDatabase('vorlage');
  const base = (port) => `postgres://postgres:postgres@127.0.0.1:${port}`;
  const cfg = konfigurationLaden();
  const pool = poolErzeugen(`${base(ports[0])}/vorlage`);
  await schemaMigrieren(pool);
  await ladeSchluessel(pool, cfg.schluesselKek);
  await demoAnlegen(pool, cfg.demoPasswort);
  await clientGeheimnisSetzen(pool, cfg.demoClientGeheimnis);
  await anwendungVereineAnlegen(pool, ['kyu-manager-pro']);
  await pool.query('checkpoint'); // die Kopien starten dann ohne Wiederherstellung
  await pool.end();

  if (workerZahl > 1) {
    await anhalten(erste.pg);
    for (let i = 1; i < workerZahl; i++) {
      await cp(verzeichnis(0), verzeichnis(i), { recursive: true });
      await rm(path.join(verzeichnis(i), 'postmaster.pid'), { force: true });
    }
    await rm(path.join(verzeichnis(0), 'postmaster.pid'), { force: true });
    instanzen = [];
    const alle = await Promise.all(ports.map((p, i) => starten(verzeichnis(i), p)));
    await Promise.all(alle.map((x) => x.start()));
    instanzen = alle.map((x) => x.pg);
  }
  provide('pgBasen', ports.map(base));
}

/** Hält an und schließt die Rohre zum Prozess: unter Windows halten sonst geerbte Handles Vitest nach dem Lauf 60 s fest. */
async function anhalten(pg) {
  const proc = pg.process;
  await pg.stop();
  for (const s of [proc?.stdin, proc?.stdout, proc?.stderr]) s?.destroy();
}

export async function teardown() {
  await Promise.all(instanzen.map(anhalten));
  await rm(wurzel, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }).catch(() => {});
}
