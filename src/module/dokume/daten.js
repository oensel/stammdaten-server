// Guthaben des Vereins aus DokuMe (Tabelle vereins_guthaben)
export async function guthabenErsetzen(db, vereinId, liste, jetzt) {
  await db.query('delete from vereins_guthaben where verein_id = $1 and not (schluessel = any($2::text[]))', [vereinId, liste.map((g) => g.schluessel)]);
  for (const g of liste) {
    await db.query(
      `insert into vereins_guthaben (verein_id, schluessel, produkt_id, name, zusatz, menge, roh, stand_am) values ($1,$2,$3,$4,$5,$6,$7,$8)
       on conflict (verein_id, schluessel) do update set produkt_id = excluded.produkt_id, name = excluded.name, zusatz = excluded.zusatz,
         menge = excluded.menge, roh = excluded.roh, stand_am = excluded.stand_am`,
      [vereinId, g.schluessel, g.produkt_id, g.name, g.zusatz, g.menge, JSON.stringify(g.roh ?? null), jetzt]);
  }
}

export const guthabenLesen = async (db, vereinId) => (await db.query(
  `select schluessel, produkt_id, name, zusatz, menge::float8 as menge, quelle, stand_am from vereins_guthaben where verein_id = $1 order by name, zusatz nulls first`,
  [vereinId])).rows;

// Prüfungen des Vereins aus DokuMe (Tabellen dokume_pruefungen, dokume_prueflinge). Zeiten sind Ortszeit Europe/Berlin.
const ORTSZEIT = `'YYYY-MM-DD"T"HH24:MI:SS'`;
export const pruefungenStand = async (db, vereinId) => new Map((await db.query(
  `select dokume_pruefung_nr, to_char(in_dokume_geaendert_am at time zone 'Europe/Berlin', ${ORTSZEIT}) as stand
     from dokume_pruefungen where verein_id = $1 and gelesen_am is not null`, [vereinId])).rows.map((r) => [r.dokume_pruefung_nr, r.stand]));

/**
 * Eine Prüfung schreiben; prueflinge = null lässt die gespeicherten Prüflinge unverändert. Sonst werden sie abgeglichen:
 * DokuMe-Felder aktualisiert, „mit Gürtel“ bleibt, nicht mehr gelistete Prüflinge entfallen.
 */
export async function pruefungSchreiben(db, vereinId, p, prueflinge, jetzt) {
  await db.query(
    `insert into dokume_pruefungen (verein_id, dokume_pruefung_nr, pruefung_am, ort, abgeschlossen, bezahlt, pruefer_dokume_nr, in_dokume_geaendert_am, roh, gelesen_am)
     values ($1, $2, $3::timestamp at time zone 'Europe/Berlin', $4, $5, $6, $7, $8::timestamp at time zone 'Europe/Berlin', $9, $10)
     on conflict (verein_id, dokume_pruefung_nr) do update set pruefung_am = excluded.pruefung_am, ort = excluded.ort, abgeschlossen = excluded.abgeschlossen,
       bezahlt = excluded.bezahlt, pruefer_dokume_nr = excluded.pruefer_dokume_nr, in_dokume_geaendert_am = excluded.in_dokume_geaendert_am,
       roh = excluded.roh, gelesen_am = excluded.gelesen_am`,
    [vereinId, p.dokume_pruefung_nr, p.pruefung_am, p.ort, p.abgeschlossen, p.bezahlt, p.pruefer_dokume_nr, p.in_dokume_geaendert_am, JSON.stringify(p.roh ?? null), jetzt]);
  if (!prueflinge) return;
  const djb = prueflinge.map((t) => t.djb_id);
  await db.query('delete from dokume_prueflinge where verein_id = $1 and dokume_pruefung_nr = $2 and not (djb_id = any($3::text[]))',
    [vereinId, p.dokume_pruefung_nr, djb]);
  await db.query(
    `insert into dokume_prueflinge (verein_id, dokume_pruefung_nr, djb_id, name, ziel_kyu, bestanden)
     select $1, $2, * from unnest($3::text[], $4::text[], $5::smallint[], $6::boolean[])
     on conflict (verein_id, dokume_pruefung_nr, djb_id) do update set name = excluded.name, ziel_kyu = excluded.ziel_kyu, bestanden = excluded.bestanden`,
    [vereinId, p.dokume_pruefung_nr, djb, prueflinge.map((t) => t.name), prueflinge.map((t) => t.ziel_kyu), prueflinge.map((t) => t.bestanden)]);
}

/** In DokuMe gelöschte Prüfungen entfernen (nur bei vollständiger Liste); Prüflinge samt „mit Gürtel“ fallen mit weg */
export const pruefungenAusserDiesen = (db, vereinId, nummern) => db.query(
  'delete from dokume_pruefungen where verein_id = $1 and not (dokume_pruefung_nr = any($2::text[]))', [vereinId, nummern]);

/** „Mit Gürtel“ setzen; ist die Prüfung noch nicht aus DokuMe gelesen, entstehen Platzhalter (gelesen_am = null) */
export async function guertelSchreiben(db, vereinId, nr, liste, app, jetzt) {
  await db.query('insert into dokume_pruefungen (verein_id, dokume_pruefung_nr, gelesen_am) values ($1, $2, null) on conflict do nothing', [vereinId, nr]);
  await db.query(
    `insert into dokume_prueflinge (verein_id, dokume_pruefung_nr, djb_id, mit_guertel, guertel_gemeldet_von_app, guertel_gemeldet_am)
     select $1, $2, d, g, $5, $6 from unnest($3::text[], $4::boolean[]) as x(d, g)
     on conflict (verein_id, dokume_pruefung_nr, djb_id) do update set mit_guertel = excluded.mit_guertel,
       guertel_gemeldet_von_app = excluded.guertel_gemeldet_von_app, guertel_gemeldet_am = excluded.guertel_gemeldet_am`,
    [vereinId, nr, liste.map((t) => t.djb_id), liste.map((t) => t.mit_guertel), app, jetzt]);
}

/** Aus DokuMe gelesene Prüfungen mit ihren Prüflingen (Platzhalter ohne DokuMe-Daten bleiben unsichtbar) */
export async function pruefungenLesen(db, vereinId) {
  const pruefungen = (await db.query(
    `select dokume_pruefung_nr, to_char(pruefung_am at time zone 'Europe/Berlin', 'YYYY-MM-DD"T"HH24:MI') as pruefung_am, ort, abgeschlossen, bezahlt, pruefer_dokume_nr, gelesen_am
       from dokume_pruefungen where verein_id = $1 and gelesen_am is not null
      order by pruefung_am desc nulls last, dokume_pruefung_nr desc`, [vereinId])).rows;
  const prueflinge = (await db.query(
    `select dokume_pruefung_nr, djb_id, name, ziel_kyu, bestanden, mit_guertel
       from dokume_prueflinge where verein_id = $1 order by name`, [vereinId])).rows;
  const je = new Map(pruefungen.map((p) => [p.dokume_pruefung_nr, Object.assign(p, { prueflinge: [] })]));
  for (const t of prueflinge) { const p = je.get(t.dokume_pruefung_nr); if (p) { delete t.dokume_pruefung_nr; p.prueflinge.push(t); } }
  return pruefungen;
}
