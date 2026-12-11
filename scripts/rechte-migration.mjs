// Story 8.3: Unterschiedsliste der Rechte-Migration. Aufruf: node scripts/rechte-migration.mjs
// Liest alle Zugehörigkeiten samt alten Rechten (benutzer_vereine, benutzer_rechte), bildet sie auf Rollen und Lizenzen ab und listet jeden Rechtegewinn auf.
import { konfigurationLaden } from '../src/config.js';
import { poolErzeugen } from '../src/db.js';
import { rechteVergleichen } from '../src/module/rechte/dienst.js';
import { systemCtx } from '../src/pipeline/ctx.js';
import { benutzerScopes } from '../src/scopes.js';

const pool = poolErzeugen(konfigurationLaden().databaseUrl);
try {
  const { rows } = await pool.query(
    `select bv.benutzer_id, bv.verein_id, bv.rolle, coalesce(array_agg(r.schluessel) filter (where r.schluessel is not null), '{}') as rechte
       from benutzer_vereine bv left join benutzer_rechte br on br.benutzer_id = bv.benutzer_id and br.verein_id = bv.verein_id and br.geloescht_am is null
       left join rechte r on r.id = br.recht_id where bv.status = 'freigegeben' and bv.geloescht_am is null group by bv.benutzer_id, bv.verein_id, bv.rolle`);
  const lizenzRechte = Object.fromEntries((await pool.query(
    `select a.schluessel, array_agg(b.recht || ':' || b.operation) as r from lizenzarten a join lizenzart_berechtigungen b on b.lizenzart_id = a.id group by a.schluessel`)).rows.map((x) => [x.schluessel, x.r]));
  const eintraege = rows.map((z) => ({ ...z, vorher: benutzerScopes({ rolle: z.rolle, rechte: z.rechte }) }));
  const ergebnis = await rechteVergleichen(systemCtx('migration'), pool, { eintraege, lizenzRechte });
  console.log(JSON.stringify({ gepruefte_zugehoerigkeiten: eintraege.length, rechtegewinn: ergebnis.rechtegewinn, unterschiede: ergebnis.unterschiede }, null, 2));
  process.exitCode = ergebnis.rechtegewinn ? 2 : 0;
} finally { await pool.end(); }
