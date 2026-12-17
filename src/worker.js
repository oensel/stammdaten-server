// Worker-Prozess (AD-10): läuft aus demselben Image wie die API, Start mit `node src/worker.js`.
import { fileURLToPath } from 'node:url';
import { aufMitgliedsrolle, ladeMailAdresse, ladePersonEmpfaenger, ladeVereinsAdmins, verbraucheEinladungen, zugehoerigkeitZuMitglied } from './auth.js';
import { konfigurationLaden } from './config.js';
import { poolErzeugen, mitSperre } from './db.js';
import { mailVersandErzeugen } from './mailer.js';
import { verlangeAktuellesSchema } from './migrate.js';
import { versendeMails } from './module/benachrichtigung/dienst.js';
import { graduierungenNachfrist } from './module/graduierung/dienst.js';
import { elternZahlungenPruefen, mandateTageslauf, monatsabrechnung, zahlungserinnerungen, zurueckgestellteNachtragen } from './module/finanzen/dienst.js';
import { freigabeFristen } from './module/lehrgaenge/dienst.js';
import { ablaufWarnen, einsichtenPflegen } from './module/lizenzen/dienst.js';
import { antragsfristen, austritteVollziehen, faelligeVereinswechselVollziehen, volljaehrigkeitPruefen } from './module/personen/dienst.js';
import { systemCtx } from './pipeline/ctx.js';
import { lebenszeichenSetzen } from './module/admin/dienst.js';

const log = (text) => console.log(`[worker] ${new Date().toISOString()} ${text}`);

/** Alle Jobs: Name → Dienstaufruf mit System-ctx. */
const JOBS = {
  mailversand: (ctx, pool, { mailer, abbruch }) => versendeMails(ctx, pool, { mailer, adresseVon: ladeMailAdresse, abbruch }),
  volljaehrigkeit: (ctx, pool) => volljaehrigkeitPruefen(ctx, pool),
  austritte: (ctx, pool) => austritteVollziehen(ctx, pool, { konten: { zuMitglied: zugehoerigkeitZuMitglied, aufMitgliedsrolle, verbraucheEinladungen } }),
  vereinswechsel: (ctx, pool) => faelligeVereinswechselVollziehen(ctx, pool, { konten: { zuMitglied: zugehoerigkeitZuMitglied, aufMitgliedsrolle, verbraucheEinladungen } }),
  fuehrungszeugnisse: (ctx, pool) => einsichtenPflegen(ctx, pool, { adminsVon: ladeVereinsAdmins }),
  graduierungen: (ctx, pool) => graduierungenNachfrist(ctx, pool, { empfaengerVon: ladePersonEmpfaenger }),
  monatsabrechnung: (ctx, pool) => monatsabrechnung(ctx, pool, { kek: konfigurationLaden().schluesselKek }),
  zahlungserinnerung: (ctx, pool) => zahlungserinnerungen(ctx, pool),
  mandate: (ctx, pool) => mandateTageslauf(ctx, pool),
  elternzahlung: (ctx, pool) => elternZahlungenPruefen(ctx, pool),
  lehrgangsfreigabe: (ctx, pool) => freigabeFristen(ctx, pool),
  forderungspreise: (ctx, pool) => zurueckgestellteNachtragen(ctx, pool),
  lizenzablauf: (ctx, pool) => ablaufWarnen(ctx, pool, { empfaengerVon: ladePersonEmpfaenger }),
  antragsfristen: (ctx, pool) => antragsfristen(ctx, pool, { adminsVon: ladeVereinsAdmins }),
};

/** Führt einen Job unter seinem Advisory-Lock aus; läuft er schon anderswo, passiert nichts (null). */
export const fuehreAus = (pool, name, umgebung, { jetzt } = {}) =>
  mitSperre(pool, `job:${name}`, () => JOBS[name](systemCtx(name, { jetzt }), pool, umgebung));

/**
 * Startet den Worker. Wirft, wenn die Datenbank nicht erreichbar ist.
 * `beenden(code)` wird nach dem Herunterfahren aufgerufen (Standard: process.exit); ein laufender Job wird abgewartet.
 */
export async function starteWorker({ databaseUrl, mailer, intervallMs, beenden = (code) => process.exit(code) } = {}) {
  const cfg = konfigurationLaden();
  const pool = poolErzeugen(databaseUrl ?? cfg.databaseUrl);
  const umgebung = { mailer: mailer ?? mailVersandErzeugen(cfg), abbruch: () => gestoppt };
  let takt;
  let lauf = Promise.resolve();
  let laeuft = false;
  let gestoppt = false;
  const runde = async () => {
    let fehler = 0;
    for (const name of Object.keys(JOBS)) {
      if (gestoppt) return;
      try {
        await fuehreAus(pool, name, umgebung);
      } catch (e) {
        fehler++;
        log(`Job ${name} fehlgeschlagen: ${e.message}`);
      }
    }
    // Lebenszeichen für den Systemstatus der Super-Admin-Konsole
    await lebenszeichenSetzen(systemCtx('worker'), pool, { dienst: 'worker', details: { jobs: Object.keys(JOBS).length, fehler } }).catch((e) => log(`Lebenszeichen fehlgeschlagen: ${e.message}`));
  };
  const starteRunde = () => {
    if (laeuft || gestoppt) return;
    laeuft = true;
    lauf = runde().finally(() => { laeuft = false; });
  };
  const stoppen = async (signal) => {
    if (gestoppt) return;
    gestoppt = true;
    log(`${signal ?? 'stopp'} empfangen, beende`);
    clearInterval(takt);
    process.off('SIGINT', aufSignal);
    process.off('SIGTERM', aufSignal);
    let code = 0;
    await lauf;
    await pool.end().catch(() => { code = 1; });
    beenden(code);
  };
  const aufSignal = (signal) => { stoppen(signal); };
  process.on('SIGINT', aufSignal);
  process.on('SIGTERM', aufSignal);
  try {
    await verlangeAktuellesSchema(pool);
  } catch (e) {
    process.off('SIGINT', aufSignal);
    process.off('SIGTERM', aufSignal);
    await pool.end().catch(() => {});
    throw e;
  }
  if (gestoppt) return { pool, stoppen };
  takt = setInterval(starteRunde, intervallMs ?? cfg.workerIntervallSek * 1000);
  starteRunde();
  log('gestartet, Datenbank erreichbar');
  return { pool, stoppen };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await starteWorker();
  } catch (e) {
    console.error(`[worker] Start fehlgeschlagen: ${e.message}`);
    process.exit(1);
  }
}
