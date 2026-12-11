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

// Prüfungen des Vereins aus DokuMe (Tabellen dokume_pruefungen, dokume_prueflinge, kyu_guertel_meldungen)
export const pruefungenStand = async (db, vereinId) => new Map((await db.query(
  'select dokume_pruefung_nr, in_dokume_geaendert_am from dokume_pruefungen where verein_id = $1', [vereinId])).rows.map((r) => [r.dokume_pruefung_nr, r.in_dokume_geaendert_am]));

/** Eine Prüfung schreiben; prueflinge = null lässt die gespeicherten Prüflinge unverändert */
export async function pruefungSchreiben(db, vereinId, p, prueflinge, jetzt) {
  await db.query(
    `insert into dokume_pruefungen (verein_id, dokume_pruefung_nr, pruefung_am, ort, abgeschlossen, bezahlt, pruefer_dokume_nr, in_dokume_geaendert_am, roh, gelesen_am)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     on conflict (verein_id, dokume_pruefung_nr) do update set pruefung_am = excluded.pruefung_am, ort = excluded.ort, abgeschlossen = excluded.abgeschlossen,
       bezahlt = excluded.bezahlt, pruefer_dokume_nr = excluded.pruefer_dokume_nr, in_dokume_geaendert_am = excluded.in_dokume_geaendert_am,
       roh = excluded.roh, gelesen_am = excluded.gelesen_am`,
    [vereinId, p.dokume_pruefung_nr, p.pruefung_am, p.ort, p.abgeschlossen, p.bezahlt, p.pruefer_dokume_nr, p.in_dokume_geaendert_am, JSON.stringify(p.roh ?? null), jetzt]);
  if (!prueflinge) return;
  await db.query('delete from dokume_prueflinge where verein_id = $1 and dokume_pruefung_nr = $2', [vereinId, p.dokume_pruefung_nr]);
  for (const t of prueflinge) {
    await db.query(
      `insert into dokume_prueflinge (verein_id, dokume_pruefung_nr, djb_id, name, ziel_kyu, bestanden) values ($1,$2,$3,$4,$5,$6)
       on conflict do nothing`, [vereinId, p.dokume_pruefung_nr, t.djb_id, t.name, t.ziel_kyu, t.bestanden]);
  }
}

/** In DokuMe gelöschte Prüfungen entfernen (nur bei vollständiger Liste) */
export const pruefungenAusserDiesen = (db, vereinId, nummern) => db.query(
  'delete from dokume_pruefungen where verein_id = $1 and not (dokume_pruefung_nr = any($2::text[]))', [vereinId, nummern]);

export async function guertelSchreiben(db, vereinId, nr, liste, app, jetzt) {
  for (const t of liste) {
    await db.query(
      `insert into kyu_guertel_meldungen (verein_id, dokume_pruefung_nr, djb_id, mit_guertel, gemeldet_von_app, gemeldet_am) values ($1,$2,$3,$4,$5,$6)
       on conflict (verein_id, dokume_pruefung_nr, djb_id) do update set mit_guertel = excluded.mit_guertel,
         gemeldet_von_app = excluded.gemeldet_von_app, gemeldet_am = excluded.gemeldet_am`,
      [vereinId, nr, t.djb_id, t.mit_guertel, app, jetzt]);
  }
}

export async function pruefungenLesen(db, vereinId) {
  const pruefungen = (await db.query(
    `select dokume_pruefung_nr, to_char(pruefung_am, 'YYYY-MM-DD"T"HH24:MI') as pruefung_am, ort, abgeschlossen, bezahlt, pruefer_dokume_nr, gelesen_am
       from dokume_pruefungen where verein_id = $1 order by pruefung_am desc nulls last, dokume_pruefung_nr desc`, [vereinId])).rows;
  const prueflinge = (await db.query(
    `select p.dokume_pruefung_nr, p.djb_id, p.name, p.ziel_kyu, p.bestanden, g.mit_guertel
       from dokume_prueflinge p
       left join kyu_guertel_meldungen g on g.verein_id = p.verein_id and g.dokume_pruefung_nr = p.dokume_pruefung_nr and g.djb_id = p.djb_id
      where p.verein_id = $1 order by p.name`, [vereinId])).rows;
  const je = new Map(pruefungen.map((p) => [p.dokume_pruefung_nr, Object.assign(p, { prueflinge: [] })]));
  for (const t of prueflinge) { const p = je.get(t.dokume_pruefung_nr); if (p) { delete t.dokume_pruefung_nr; p.prueflinge.push(t); } }
  return pruefungen;
}
