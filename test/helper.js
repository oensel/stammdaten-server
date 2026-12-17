import { randomBytes } from 'node:crypto';
import { createLocalJWKSet, jwtVerify } from 'jose';
import pg from 'pg';
import { inject } from 'vitest';
import { appBauen } from '../src/app.js';
import { konfigurationLaden } from '../src/config.js';

export const cfgDefault = konfigurationLaden();
export const PW = cfgDefault.demoPasswort;
export const CLIENT = 'kyu-manager-pro';

/** Adresse der PostgreSQL-Instanz dieses Testprozesses (eine je Worker, siehe globalSetup.js). */
export function pgBase() {
  const basen = inject('pgBasen');
  return basen[(Number(process.env.VITEST_POOL_ID ?? 1) - 1) % basen.length];
}

const safeJson = (s) => { try { return JSON.parse(s); } catch { return s; } };

/** Klont die Vorlage (FILE_COPY: kopiert die Dateien, statt jede Seite durchs WAL zu schreiben). */
async function klonen(base) {
  const name = `t_${randomBytes(5).toString('hex')}`;
  const admin = new pg.Client({ connectionString: `${base}/postgres` });
  await admin.connect();
  try { await admin.query(`create database ${name} template vorlage strategy file_copy`); } finally { await admin.end(); }
  return name;
}

// Kein Klon auf Vorrat parallel zum laufenden Test: CREATE DATABASE hält eine Transaktionsnummer und damit den
// Abgleich-Snapshot (xmin) der laufenden Tests auf.

/** Eigene Datenbank (Klon der Vorlage) + App mit Test-Konfiguration. */
export async function neueApp(overrides = {}) {
  const base = pgBase();
  const name = await klonen(base);
  const pool = new pg.Pool({ connectionString: `${base}/${name}`, max: 5 });
  const app = await appBauen({ pool, issuer: 'http://stammdaten.test', zweiFaktorPflicht: false, nurDokumeRegistrierung: false /* Altwege weiter getestet */, ...overrides });
  const api = (method, url, body, token) =>
    app.inject({ method, url, payload: body ?? undefined, headers: token ? { authorization: `Bearer ${token}` } : {} }).then((r) => ({
      status: r.statusCode, body: r.body ? safeJson(r.body) : null, headers: r.headers,
    }));
  const login = (benutzername, extra = {}, passwort = PW) =>
    api('POST', '/auth/login', { benutzername, passwort, client_id: CLIENT, ...extra });
  const refresh = (refresh_token, client_id = CLIENT) => api('POST', '/oauth/token', { grant_type: 'refresh_token', refresh_token, client_id });
  const pruefe = async (token, audience = CLIENT) => {
    const jwks = (await api('GET', '/.well-known/jwks.json')).body;
    return jwtVerify(token, createLocalJWKSet(jwks), { issuer: 'http://stammdaten.test', audience });
  };
  const schliessen = async () => { await app.close(); await pool.end().catch(() => {}); };
  return { app, pool, api, login, refresh, pruefe, schliessen };
}
