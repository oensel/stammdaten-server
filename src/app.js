import { readFile } from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { konfigurationLaden } from './config.js';
import { poolErzeugen } from './db.js';
import { fehlerBehandeln, nichtGefundenFehler } from './errors.js';
import { ladeSchluessel } from './keys.js';
import authRoutes from './routes/auth.js';
import benutzerRoutes from './routes/benutzer.js';
import ichRoutes from './routes/ich.js';
import geraeteRoutes from './routes/geraete.js';
import einmalRoutes from './routes/einmal.js';
import mitgliederRoutes from './routes/mitglieder.js';
import rechteRoutes from './routes/rechte.js';
import judopassRouten from './module/judopass/routen.js';
import dokumeRouten, { bruecke as dokume } from './module/dokume/routen.js';
import graduierungRouten from './module/graduierung/routen.js';
import lehrgaengeRouten from './module/lehrgaenge/routen.js';
import abgleichRouten from './module/abgleich/routen.js';
import finanzenRouten from './module/finanzen/routen.js';
import lizenzRouten from './module/lizenzen/routen.js';
import organisationRouten, { bruecke as organisation } from './module/organisation/routen.js';
import personenRouten from './module/personen/routen.js';
import rechteV2Routen from './module/rechte/routen.js';
import zugangV2Routen, { anmeldeseite, bruecke as zugang } from './module/zugang/routen.js';
import { registriereV2 } from './pipeline/index.js';
import { registriereBackchannel } from './backchannel.js';
import { mailVersandErzeugen } from './mailer.js';
import adminRouten, { ADMIN_CSP, ADMIN_DATEIEN, ADMIN_VENDOR_DATEIEN, adminseite } from './module/admin/routen.js';
import portalRouten, { portalCsp, PORTAL_DATEIEN, portalseite } from './module/portal/routen.js';

const ADMIN_ORDNER = path.resolve(import.meta.dirname, '..', 'public', 'admin');
const PORTAL_ORDNER = path.resolve(import.meta.dirname, '..', 'public', 'portal');
const LOGO_ORDNER = path.resolve(import.meta.dirname, '..', 'public', 'anmeldung');

/** Baut die App. pool/keys können für Tests übergeben werden. */
export async function appBauen(overrides = {}) {
  const cfg = konfigurationLaden(overrides);
  const app = Fastify({ logger: cfg.logger, trustProxy: true, bodyLimit: 64 * 1024 });
  app.decorate('cfg', cfg);
  // Brücke für den DokuMe-Import (routes/mitglieder.js, Altcode): Sitzung des DokuMe-Tors und Guthaben aus dem Modul dokume
  app.decorate('dokume', {
    token: (sitzung, anwendung, vereinId) => dokume.sitzungsToken(sitzung, anwendung, vereinId, new Date(cfg.uhr()).getTime()),
    guthabenAktualisieren: (db, a) => dokume.guthabenAktualisieren(db, { ...a, cfg, jetzt: cfg.uhr() }),
    guthabenSpeichern: (db, a) => dokume.guthabenSpeichern(db, { ...a, jetzt: cfg.uhr() }),
    pruefungenAktualisieren: (db, a) => dokume.pruefungenAktualisieren(db, { ...a, cfg, jetzt: cfg.uhr() }),
    pruefungenSpeichern: (db, a) => dokume.pruefungenSpeichern(db, { ...a, jetzt: cfg.uhr() }),
  });
  // Brücke für den DokuMe-Import (Altcode): DokuMe-Vereinsnummer am Verein (Modul organisation)
  app.decorate('organisation', organisation);
  // Brücke für den Import direkt nach der Registrierung über DokuMe (Modul zugang)
  app.decorate('zugang', { importAuftragEinloesen: (auftrag) => zugang.importAuftragEinloesen(auftrag, new Date(cfg.uhr()).getTime()) });
  app.decorate('pool', overrides.pool || poolErzeugen(cfg.databaseUrl));
  app.decorate('keys', await ladeSchluessel(app.pool, cfg.schluesselKek));
  app.decorate('mailer', overrides.mailer || mailVersandErzeugen(cfg, app.log));
  app.setErrorHandler(fehlerBehandeln);
  app.setNotFoundHandler((req, reply) => fehlerBehandeln(nichtGefundenFehler(), req, reply));

  // Apps laufen als https://localhost (Android/Capacitor), capacitor://localhost (iOS) – Bearer-Tokens, keine Cookies
  await app.register(cors, { origin: cfg.corsOrigins, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Authorization', 'Content-Type', 'X-Verein', 'If-Match'], exposedHeaders: ['ETag'], credentials: true, maxAge: 600 });
  app.addHook('onSend', async (req, reply) => { if (!reply.hasHeader('cache-control')) reply.header('Cache-Control', 'no-store'); });

  app.get('/.well-known/jwks.json', async (req, reply) => {
    reply.header('Cache-Control', 'public, max-age=300');
    return app.keys.jwks;
  });
  app.get('/.well-known/openid-configuration', async (req, reply) => {
    reply.header('Cache-Control', 'public, max-age=300');
    return {
      issuer: cfg.issuer, jwks_uri: `${cfg.issuer}/.well-known/jwks.json`, token_endpoint: `${cfg.issuer}/oauth/token`,
      id_token_signing_alg_values_supported: ['EdDSA'], grant_types_supported: ['refresh_token'], token_endpoint_auth_methods_supported: ['none'],
    };
  });
  app.get('/health', async () => ({ ok: true }));
  // Zentrale Anmelde- und Registrierseite (docs/zentrale-anmeldung.md); Oberfläche, keine API – darum ohne /v2
  app.get('/anmelden', async (req, reply) => {
    reply.header('Content-Type', 'text/html; charset=utf-8');
    reply.header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self' https: data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    reply.header('X-Frame-Options', 'DENY');
    return anmeldeseite;
  });
  // Logos der Apps für die Anmeldeseite (hell/dunkel), aus public/anmeldung; nur die bekannten Dateinamen
  const LOGOS = new Set(['hajime-pro', 'dojo-master-pro', 'kyu-manager-pro', 'stammdaten-konsole'].flatMap((n) => [`${n}.png`, `${n}-dunkel.png`]));
  app.get('/anmelden/logo/:datei', async (req, reply) => {
    if (!LOGOS.has(req.params.datei)) throw nichtGefundenFehler();
    reply.header('Content-Type', 'image/png');
    reply.header('Cache-Control', 'public, max-age=86400');
    return readFile(path.join(LOGO_ORDNER, req.params.datei));
  });

  // Super-Admin-Konsole (Oberfläche, keine API – darum ohne /v2); Assets aus public/admin, nur die bekannten Dateinamen
  app.get('/admin', async (req, reply) => {
    reply.header('Content-Type', 'text/html; charset=utf-8');
    reply.header('Content-Security-Policy', ADMIN_CSP);
    reply.header('X-Frame-Options', 'DENY');
    return adminseite;
  });
  const adminAsset = (typen, unterordner) => async (req, reply) => {
    const typ = Object.hasOwn(typen, req.params.datei) ? typen[req.params.datei] : null;
    if (!typ) throw nichtGefundenFehler();
    reply.header('Content-Type', typ);
    reply.header('Cache-Control', 'no-cache');
    return readFile(path.join(ADMIN_ORDNER, unterordner, req.params.datei));
  };
  app.get('/admin/:datei', adminAsset(ADMIN_DATEIEN, ''));
  // Portal unter hajime-pro.de/portal (Dashboard und Modulwahl); die Startseite von hajime-pro.de bleibt die Landing-Page von Hajime Pro.
  // Wer den Stammdaten-Server direkt aufruft, landet im Portal; die Konsole erreicht man nur über /admin.
  const portal = async (req, reply) => {
    reply.header('Content-Type', 'text/html; charset=utf-8');
    reply.header('Content-Security-Policy', portalCsp(await zugang.moduleHerkuenfte(app.pool)));
    reply.header('X-Frame-Options', 'DENY');
    return portalseite;
  };
  app.get('/', async (req, reply) => reply.redirect('/portal'));
  app.get('/portal', portal);
  app.get('/portal/:datei', async (req, reply) => {
    const typ = Object.hasOwn(PORTAL_DATEIEN, req.params.datei) ? PORTAL_DATEIEN[req.params.datei] : null;
    if (!typ) throw nichtGefundenFehler();
    reply.header('Content-Type', typ);
    reply.header('Cache-Control', 'no-cache');
    return readFile(path.join(PORTAL_ORDNER, req.params.datei));
  });
  app.get('/admin/vendor/:datei', adminAsset(ADMIN_VENDOR_DATEIEN, 'vendor'));

  registriereBackchannel(app);
  await app.register(authRoutes);
  await app.register(ichRoutes);
  await app.register(benutzerRoutes);
  await app.register(geraeteRoutes);
  await app.register(einmalRoutes);
  await app.register(mitgliederRoutes);
  await app.register(rechteRoutes);
  await registriereV2(app, (v2) => { for (const definiere of [organisationRouten, judopassRouten, dokumeRouten, abgleichRouten, finanzenRouten, graduierungRouten, lehrgaengeRouten, lizenzRouten, personenRouten, rechteV2Routen, zugangV2Routen, (v) => adminRouten((o) => v({ ...o, ohneAnsicht: true })), portalRouten, ...(overrides.v2Routen || [])]) definiere(v2); });

  app.addHook('onClose', async () => { if (!overrides.pool) await app.pool.end(); });
  return app;
}
