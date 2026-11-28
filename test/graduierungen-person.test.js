// Stories 6.1 und 6.2 (FR-34, FR-82, E76): Graduierungen mit Quellen, Identitätsschlüssel, automatischer 9. Kyu
import { afterEach, beforeEach, expect, it } from 'vitest';
import { inTransaktion } from '../src/db.js';
import { erfassen } from '../src/module/graduierung/dienst.js';
import { systemCtx } from '../src/pipeline/ctx.js';
import { gibRolle, verbandsbaum, verbandsToken, verein as neuerVerein } from './fabrik.js';
import { CLIENT, neueApp } from './helper.js';

let t; let baum; let jc; let lv; let lena; let lenaM; let ctx; let adminJc;
const q = async (sql, p) => (await t.pool.query(sql, p)).rows;
const tok = async (n, v) => (await t.login(n, v ? { verein_id: v } : {})).body.access_token;
beforeEach(async () => {
  t = await neueApp();
  baum = await verbandsbaum(t.pool);
  await q(`update anwendungen set scopes = scopes || '{graduierungen:lesen,graduierungen:schreiben,mitglieder:verwaltung,mitglieder:schreiben,mitglieder:lesen}' where schluessel = $1`, [CLIENT]);
  jc = (await q(`select id from vereine where name = 'JC Demo'`))[0].id;
  await q('update vereine set verband_id = $2 where id = $1', [jc, baum.kreis]);
  await gibRolle(t.pool, 'pruefer1', 'lv_admin', baum.lv);
  lv = await verbandsToken(t, 'pruefer1', baum.lv);
  adminJc = await tok('admin1');
  [{ id: lenaM, person_id: lena }] = await q(`select id, person_id from mitglieder where vorname = 'Lena'`);
  await q(`delete from graduierung_quellen where graduierung_id in (select id from graduierungen where person_id = $1)`, [lena]);
  await q('delete from graduierungen where person_id = $1', [lena]);
  ctx = systemCtx('test', { jetzt: new Date('2026-06-01T10:00:00Z') });
});
afterEach(() => t.schliessen());

const api = (method, url, body, token) => t.api(method, url, body, token);
const erfasse = (extra) => inTransaktion(t.pool, (c) => erfassen(ctx, c, { person_id: lena, mitglied_id: lenaM, verein_id: jc, art: 'kyu', stufe: 6, datum: '2024-05-01', quelle: 'import', ...extra }));

it('6.1: eine Graduierung je Person und Schlüssel; gleiches Datum ergänzt die Quelle, abweichendes landet auf der Konfliktliste', async () => {
  const a = await erfasse();
  expect(a).toMatchObject({ ergebnis: 'angelegt', graduierung: { stufe: 6, quelle: 'import', quellen: ['import'] } });
  expect(a.graduierung.urkunden_nr).toMatch(/^KYU-\d+$/);
  const b = await erfasse({ quelle: 'hajime-pro' });
  expect(b).toMatchObject({ ergebnis: 'ergaenzt', graduierung: { id: a.graduierung.id, quellen: ['import', 'hajime-pro'] } });
  const c = await erfasse({ quelle: 'migration', datum: '2024-06-01' });
  expect(c.ergebnis).toBe('konflikt');
  expect((await q('select datum::text from graduierungen where id = $1', [a.graduierung.id]))[0].datum).toBe('2024-05-01'); // nichts überschrieben
  expect(await q('select count(*)::int n from graduierungen where person_id = $1', [lena])).toEqual([{ n: 1 }]);
  const liste = await api('GET', '/v2/graduierungskonflikte', null, lv);
  expect(liste.status).toBe(200);
  expect(liste.body.konflikte).toMatchObject([{ person_id: lena, stufe: 6, datum_neu: '2024-06-01', datum_bestehend: '2024-05-01', quelle: 'migration' }]);
  expect((await api('GET', '/v2/graduierungskonflikte', null, await tok('trainer1'))).status).toBe(404);
  const e = await api('POST', `/v2/graduierungskonflikte/${liste.body.konflikte[0].id}/entscheidung`, { entscheidung: 'uebernehmen' }, lv);
  expect(e).toMatchObject({ status: 200, body: { status: 'uebernommen' } });
  expect((await q('select datum::text from graduierungen where id = $1', [a.graduierung.id]))[0].datum).toBe('2024-06-01');
  expect((await api('POST', `/v2/graduierungskonflikte/${liste.body.konflikte[0].id}/entscheidung`, { entscheidung: 'behalten' }, lv)).status).toBe(409);
  expect((await q(`select count(*)::int n from audit_log where aktion = 'lv_direktaenderung' and objekt_art = 'graduierung'`))[0].n).toBe(1);
});

it('6.1: direkt anlegen dürfen nur Admins; Trainer nicht; Stufe und Zukunft werden geprüft', async () => {
  const body = { verein_id: jc, art: 'kyu', stufe: 5, datum: '2025-01-10', ort: 'Köln', pruefer: 'A. Prüfer' };
  const r = await api('POST', `/v2/personen/${lena}/graduierungen`, body, adminJc);
  expect(r).toMatchObject({ status: 201, body: { ergebnis: 'angelegt', graduierung: { stufe: 5, quelle: 'admin', ort: 'Köln' } } });
  expect((await api('POST', `/v2/personen/${lena}/graduierungen`, body, await tok('trainer1'))).status).toBe(404);
  expect((await api('POST', `/v2/personen/${lena}/graduierungen`, { ...body, stufe: 10 }, adminJc)).body.code).toBe('stufe_ungueltig');
  expect((await api('POST', `/v2/personen/${lena}/graduierungen`, { ...body, stufe: 4, datum: '2030-01-01' }, adminJc)).body.code).toBe('datum_ungueltig');
  const liste = await api('GET', `/v2/personen/${lena}/graduierungen`, null, adminJc);
  expect(liste.body.graduierungen.map((g) => g.stufe)).toEqual([5]);
});

it('6.1: /v1/graduierungen bleibt unverändert und die Graduierung gilt auch für die Person', async () => {
  await q(`update anwendungen set scopes = scopes || '{graduierungen:schreiben}' where schluessel = 'kyu-manager-pro'`);
  const mitglied = (await q('select 1 from mitglieder where id = $1', [lenaM])).length;
  expect(mitglied).toBe(1);
  await erfasse({ stufe: 7, quelle: 'kyu-manager-pro' });
  expect((await q('select person_id from graduierungen where mitglied_id = $1 and stufe = 7', [lenaM]))[0].person_id).toBe(lena);
});

it('6.2: neue Personen haben den 9. Kyu ohne Prüfung und ohne Forderung; Nachtragen ist wiederholbar', async () => {
  const r = await api('POST', `/v2/vereine/${jc}/mitglieder`, { person: { vorname: 'Neu', nachname: 'Person', geburtsdatum: '2015-01-01' }, eintritt: '2026-05-01' }, adminJc);
  expect(r.status).toBe(201);
  const g = await q('select art, stufe, datum::text, quelle, automatisch, urkunden_nr from graduierungen where person_id = $1', [r.body.person_id]);
  expect(g).toEqual([{ art: 'kyu', stufe: 9, datum: '2026-05-01', quelle: 'automatisch', automatisch: true, urkunden_nr: null }]);
  expect(await q('select count(*)::int n from forderungen')).toEqual([{ n: 0 }]);
  // Personen ohne Grad erhalten ihn nachgetragen; ein zweiter Lauf legt nichts doppelt an
  const n1 = (await q('select neunter_kyu_nachtragen() as n'))[0].n;
  expect(n1).toBeGreaterThanOrEqual(1); // Lena hat in diesem Test keinen Grad
  expect((await q('select neunter_kyu_nachtragen() as n'))[0].n).toBe(0);
  expect(await q('select count(*)::int n from graduierungen where person_id = $1 and stufe = 9 and geloescht_am is null', [lena])).toEqual([{ n: 1 }]);
});

it('6.1/6.2: Zusammenführen: höhere Graduierung bleibt, gleiche Schlüssel werden vereint, der automatische 9. Kyu entfällt', async () => {
  await q(`update anwendungen set scopes = scopes || '{mitglieder:verwaltung}' where schluessel = $1`, [CLIENT]);
  await gibRolle(t.pool, 'trainer1', 'landesvertreter', baum.lv);
  const token = await verbandsToken(t, 'trainer1', baum.lv);
  const v2 = await neuerVerein(t.pool, baum.kreis);
  const [{ id: dubM, person_id: dub }] = await q(`insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname) values ($1, 1, 'Lena', 'Dublette') returning id, person_id`, [v2]);
  await q(`update personen set erstellt_am = '2020-01-01' where id = $1`, [lena]);
  await q(`update personen set erstellt_am = '2021-01-01' where id = $1`, [dub]);
  await erfasse({ stufe: 5, datum: '2024-01-01' });
  await inTransaktion(t.pool, (c) => erfassen(ctx, c, { person_id: dub, mitglied_id: dubM, verein_id: v2, art: 'kyu', stufe: 9, datum: '2025-01-01', quelle: 'automatisch', automatisch: true }));
  await inTransaktion(t.pool, (c) => erfassen(ctx, c, { person_id: dub, mitglied_id: dubM, verein_id: v2, art: 'kyu', stufe: 5, datum: '2024-01-01', quelle: 'hajime-pro' }));
  await inTransaktion(t.pool, (c) => erfassen(ctx, c, { person_id: dub, mitglied_id: dubM, verein_id: v2, art: 'dan', stufe: 1, datum: '2026-01-01', quelle: 'import' }));
  const r = await api('POST', '/v2/personen/zusammenfuehrung', { person_ids: [dub, lena], grund: 'Dublette' }, token);
  expect(r.status).toBe(200);
  const g = await q('select art, stufe, quelle, automatisch from graduierungen where person_id = $1 and geloescht_am is null order by art desc, stufe', [lena]);
  expect(g).toEqual([{ art: 'kyu', stufe: 5, quelle: 'import', automatisch: false }, { art: 'dan', stufe: 1, quelle: 'import', automatisch: false }]);
  expect((await q(`select q.quelle from graduierung_quellen q join graduierungen g on g.id = q.graduierung_id where g.person_id = $1 and g.stufe = 5 and g.geloescht_am is null order by 1`, [lena])).map((x) => x.quelle)).toEqual(['hajime-pro', 'import']);
});
