// Story 8.6 (NFR-20, SYS-PERF-001): synthetische Daten im Mengengerüst des Landesverbands und Messung der Listen mit 500 Einträgen je Seite.
// Gemessen werden die Seiten des /v2/abgleich (eine App mit allen Vereinen) und die Personensuche; die Schwelle p95 < 2 s ist vorläufig.

/** Legt Verbandsbaum, Vereine, Mitglieder (damit Personen) und den 9. Kyu mit Mengenabfragen an; liefert die IDs der Wurzeln. */
export async function erzeugeDaten(pool, { personen, vereine, kreise = 20 }) {
  const dj = (await pool.query(`select id from verbaende where typ = 'dachverband' and geloescht_am is null`)).rows[0]?.id
    ?? (await pool.query(`insert into verbaende (name, typ) values ('Lasttest-DJB', 'dachverband') returning id`)).rows[0].id;
  const lv = (await pool.query(`insert into verbaende (name, typ, uebergeordnet_id) values ('Lasttest-LV', 'landesverband', $1) returning id`, [dj])).rows[0].id;
  const bezirk = (await pool.query(`insert into verbaende (name, typ, uebergeordnet_id) values ('Lasttest-Bezirk', 'bezirk', $1) returning id`, [lv])).rows[0].id;
  const kreisIds = (await pool.query(
    `insert into verbaende (name, typ, uebergeordnet_id) select 'Lasttest-Kreis ' || g, 'kreis', $1 from generate_series(1, $2) g returning id`, [bezirk, kreise])).rows.map((r) => r.id);
  await pool.query(
    `insert into vereine (name, ist_mandant, verband_id) select 'Lasttest-Verein ' || g, true, ($2::uuid[])[1 + (g % $3)] from generate_series(1, $1) g`, [vereine, kreisIds, kreise]);
  const vereinIds = (await pool.query(`select id from vereine where name like 'Lasttest-Verein %' order by name`)).rows.map((r) => r.id);
  await pool.query(
    `insert into mitglieder (verein_id, mitgliedsnr, vorname, nachname, geburtsdatum)
     select ($2::uuid[])[1 + (g % $3)], 1 + (g / $3), 'Vorname' || (g % 500), 'Nachname' || (g % 3000), date '1990-01-01' + (g % 9000) from generate_series(1, $1) g`, [personen, vereinIds, vereinIds.length]);
  await pool.query('select neunter_kyu_nachtragen()');
  await pool.query('analyze');
  return { dj, lv, bezirk, kreisIds, vereinIds };
}

const perzentil = (werte, p) => { const s = [...werte].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
export const auswerten = (name, millis) => ({ name, anzahl: millis.length, p50_ms: perzentil(millis, 50), p95_ms: perzentil(millis, 95), max_ms: Math.max(...millis) });

/** Ruft nacheinander `seiten` Seiten des Abgleichs ab (je 500 Einträge) und misst jede. */
export async function messeAbgleich(abruf, { seiten, limit = 500 }) {
  const zeiten = []; let stand = null;
  for (let i = 0; i < seiten; i++) {
    const t0 = performance.now();
    const r = await abruf(stand, limit);
    zeiten.push(performance.now() - t0);
    if (!r.mehr) break;
    stand = r.stand;
  }
  return auswerten(`abgleich (${limit} je Seite)`, zeiten);
}

export async function messeSuche(abruf, { wiederholungen }) {
  const zeiten = [];
  for (let i = 0; i < wiederholungen; i++) {
    const t0 = performance.now();
    await abruf(`Nachname${(i * 37) % 3000}`);
    zeiten.push(performance.now() - t0);
  }
  return auswerten('personensuche (LV)', zeiten);
}

export const bericht = (messungen, { personen, vereine, schwelleMs }) => {
  const zeilen = messungen.map((m) => `| ${m.name} | ${m.anzahl} | ${m.p50_ms.toFixed(0)} | ${m.p95_ms.toFixed(0)} | ${m.max_ms.toFixed(0)} | ${m.p95_ms < schwelleMs ? 'ok' : '**Maßnahme nötig**'} |`);
  return [`# Lasttest-Bericht`, '', `Mengengerüst: ${personen} Personen, ${vereine} Vereine. Schwelle (vorläufig): p95 < ${schwelleMs} ms.`, '',
    '| Messung | Anzahl | p50 ms | p95 ms | max ms | Ergebnis |', '|---|---|---|---|---|---|', ...zeilen, ''].join('\n');
};
