import { lesetx } from '../../db.js';
import { konfliktFehler, nichtGefundenFehler } from '../../errors.js';
import { sha256 } from '../../passwords.js';
import * as graduierung from '../graduierung/dienst.js';
import * as lizenzen from '../lizenzen/dienst.js';
import * as personen from '../personen/dienst.js';
import * as daten from './daten.js';

const VERSION = '2';
// Der Fingerabdruck der App-Obergrenze: ändert er sich, muss die App neu starten. Die Epoche macht nach einem Restore alte Stände ungültig.
const hashObergrenze = (scopes, arten, epoche) => sha256(JSON.stringify([[...scopes].sort(), arten ? [...arten].sort() : null, ...(epoche ? [epoche] : [])])).slice(0, 12);
const stand = (x, hash) => Buffer.from([VERSION, x, hash].join('.')).toString('base64url');
const leseStand = (s, hash) => {
  const m = /^(\d+)\.(\d{1,19})\.([0-9a-f]{12})$/.exec(Buffer.from(s, 'base64url').toString());
  return m && m[1] === VERSION && m[3] === hash ? m[2] : null;
};
const FELDER = ['personen', 'mitgliedschaften', 'gruppen', 'mitglied_gruppen', 'graduierungen', 'lizenzen'];

/**
 * Inkrementeller Abgleich für Apps (Client-Credentials) über alle ihre freigegebenen Vereine (FR-68, AD-7, AD-8).
 * Alles in einer Transaktion REPEATABLE READ READ ONLY: die Obergrenze (pg_snapshot_xmin) und alle Module sehen denselben Stand; Zeilen laufender
 * Schreibtransaktionen kommen im nächsten Abruf, keine geht verloren. Cursor ist die Transaktionsnummer, Antwort enthält nur die Schnittmenge aus App-Obergrenze und angefragten Feldern.
 */
export async function abgleichLesen(ctx, db, { seit = null, limit = 500 }) {
  if (ctx.benutzer || !ctx.rechte.app_scopes) throw nichtGefundenFehler();
  const scopes = ctx.rechte.app_scopes;
  const vereine = ctx.rechte.anwendung_vereine;
  const arten = ctx.rechte.lizenz_arten ?? null;
  return lesetx(db, async (c) => {
    const hash = hashObergrenze(scopes, arten, await daten.epoche(c));
    let von = '0';
    if (seit) {
      von = leseStand(seit, hash);
      if (von === null) throw konfliktFehler('Der Abgleich muss neu gestartet werden (Stand ungültig oder Obergrenze der Anwendung geändert)', 'abgleich_neu_starten');
    }
    const bis = await daten.obergrenze(c);
    if (BigInt(von) > BigInt(bis)) throw konfliktFehler('Der Stand liegt in der Zukunft – Abgleich neu starten', 'abgleich_neu_starten');
    const holen = async (obergrenze, max) => {
      const a = { cursor: von, grenze: obergrenze, limit: max, vereine, scopes, lizenz_arten: arten };
      const antwort = vereine.length ? { ...await personen.aenderungenSeit(ctx, c, a) } : { personen: [], mitgliedschaften: [], gruppen: [], mitglied_gruppen: [] };
      if (vereine.length && scopes.includes('graduierungen:lesen')) Object.assign(antwort, await graduierung.aenderungenSeit(ctx, c, a));
      if (vereine.length && (scopes.includes('lizenzen:lesen') || scopes.includes('lizenzen:judopass'))) Object.assign(antwort, await lizenzen.aenderungenSeit(ctx, c, a));
      for (const f of FELDER) antwort[f] ??= [];
      return antwort;
    };
    const letzte = (BigInt(bis) - 1n).toString(); // bis selbst ist exklusiv (Transaktion evtl. noch offen)
    const probe = await holen(letzte, limit + 1);
    const alle = FELDER.flatMap((f) => probe[f].map((x) => BigInt(x._x))).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    let ergebnis = probe; let naechster = bis; let mehr = false;
    if (alle.length > limit) {
      // die ersten `limit` Zeilen; eine angefangene Transaktion wird komplett geliefert (die Antwort kann dadurch größer sein)
      const schnitt = alle[limit - 1];
      ergebnis = await holen(schnitt.toString(), 0);
      naechster = (schnitt + 1n).toString();
      mehr = true;
    }
    const sauber = (z) => { const { _x, ...rest } = z; return rest; };
    return { stand: stand(naechster, hash), mehr, ...Object.fromEntries(FELDER.map((f) => [f, ergebnis[f].map(sauber)])) };
  });
}
