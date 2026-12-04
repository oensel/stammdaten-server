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
