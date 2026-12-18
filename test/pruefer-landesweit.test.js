// Recht „pruefer“ landesweit: Graduierungslizenz aus dem Heimatverein gilt in anderen Vereinen desselben Landesverbands,
// in denen das Konto freigegeben ist (z. B. Prüfer aus Senden beim Zugriff auf Appelhülsen), nicht aber in einem anderen Landesverband.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prueferAusLizenz, prueferInAnderenVereinen } from '../src/import.js';
import { ladeKontoLizenzen, ladePrueferImVerein } from '../src/auth.js';
import { neueApp } from './helper.js';

let t; let q; let konto; let senden; let appel; let fremd;
const verband = async (name, typ, ueber) => (await q(`insert into verbaende (name, typ, uebergeordnet_id) values ($1, $2, $3) returning id`, [name, typ, ueber])).rows[0].id;
const verein = async (name, kreis) => (await q(`insert into vereine (name, ist_mandant, verband_id) values ($1, true, $2) returning id`, [name, kreis])).rows[0].id;
// Wie die DokuMe-Registrierung: Mitglied nur im Heimatverein; in den anderen Vereinen (DokuMe-Administrator) Zugang mit Rolle admin ohne Mitglied
const zugehoerig = (v, mitgliedId = null) => q(
  `insert into benutzer_vereine (benutzer_id, verein_id, rolle, mitglied_id, status) values ($1, $2, $3, $4, 'freigegeben')`, [konto, v, mitgliedId ? 'mitglied' : 'admin', mitgliedId]);
const hatRecht = async (v) => (await q(
  `select count(*)::int n from benutzer_wirksame_rechte where benutzer_id = $1 and verein_id = $2 and recht = 'pruefer'`, [konto, v])).rows[0].n === 1;

beforeAll(async () => {
  t = await neueApp(); q = (s, p) => t.pool.query(s, p);
  const dj = (await q(`select id from verbaende where typ = 'dachverband' and geloescht_am is null`)).rows[0]?.id ?? await verband('DJB', 'dachverband', null);
  const kreis = async (lvName) => verband(`${lvName}-Kreis`, 'kreis', await verband(`${lvName}-Bezirk`, 'bezirk', await verband(lvName, 'landesverband', dj)));
  const nw = await kreis('NWJV-Test'); const by = await kreis('BJV-Test');
  senden = await verein('JC Senden Test', nw); appel = await verein('Arminia Appelhülsen Test', nw); fremd = await verein('JC Bayern Test', by);
  konto = (await q(`insert into benutzer (benutzername, vorname, nachname, aktiv) values ('pruefer-nw', 'Paula', 'Prüfer', true) returning id`)).rows[0].id;
  const m = (await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Paula', 'Prüfer') returning id`, [senden])).rows[0].id;
  await q(`insert into lizenzen (verein_id, mitglied_id, art, bezeichnung, nummer) values ($1, $2, 'graduierungslizenz', 'Graduierungslizenz – NW', 'GL-1')`, [senden, m]);
  await zugehoerig(senden, m); await zugehoerig(appel); await zugehoerig(fremd);
});
afterAll(() => t.schliessen());

describe('Prüfer landesweit', () => {
  it('Heimatverein und anderer Verein im selben Landesverband ja, anderer Landesverband nein', async () => {
    await prueferAusLizenz(t.pool, senden);
    expect(await prueferInAnderenVereinen(t.pool, senden)).toBe(2);
    expect(await hatRecht(senden)).toBe(true);
    expect(await hatRecht(appel)).toBe(true);
    expect(await hatRecht(fremd)).toBe(false);
    // Prüferliste mit PIN (Kyu-Manager) und Claim lizenzen/pin_pflicht: Graduierungslizenz zählt als kyu_pruefer
    const liste = async (v) => (await ladePrueferImVerein(t.pool, v, new Date())).map((p) => p.benutzer_id);
    expect(await liste(appel)).toContain(konto);
    expect(await liste(fremd)).not.toContain(konto);
    expect(await ladeKontoLizenzen(t.pool, konto, new Date())).toEqual({ lizenzen: ['kyu_pruefer'], pinGesetzt: false });
  });

  it('Lizenz abgelaufen → Recht in allen Vereinen entzogen', async () => {
    await q(`update lizenzen set gueltig_bis = current_date - 1 where nummer = 'GL-1'`);
    await prueferAusLizenz(t.pool, senden); await prueferInAnderenVereinen(t.pool, senden);
    expect(await hatRecht(senden)).toBe(false);
    expect(await hatRecht(appel)).toBe(false);
  });

  it('nicht eingerichtet (keine freigegebene Zugehörigkeit) → kein Recht', async () => {
    await q(`update lizenzen set gueltig_bis = null where nummer = 'GL-1'`);
    await q(`update benutzer_vereine set status = 'angefragt' where benutzer_id = $1 and verein_id = $2`, [konto, appel]);
    await prueferAusLizenz(t.pool, appel);
    expect(await hatRecht(appel)).toBe(false);
  });
});
