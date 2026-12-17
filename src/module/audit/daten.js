export const einfuegen = (db, e) => db.query(
  `insert into protokoll (zeitpunkt, akteur, benutzer_id, anwendung, rolle, stellvertreter, ebene_art, ebene_id,
                          aktion, objekt_art, objekt_id, alt, neu, grund, vertreten_durch)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
  [e.zeitpunkt, e.akteur, e.benutzer_id, e.anwendung, e.rolle, e.stellvertreter, e.ebene_art, e.ebene_id,
    e.aktion, e.objekt_art, e.objekt_id, e.alt, e.neu, e.grund, e.vertreten_durch ?? null]);

const SICHT = `id, zeitpunkt, akteur, benutzer_id, anwendung, rolle, ebene_art, ebene_id, aktion, objekt_art, objekt_id, alt, neu, grund, vertreten_durch`;
/** Filter: akteur (ID oder Kennung), aktion, von/bis (Zeitpunkt), objekt_id; neueste zuerst. */
export const lesen = async (db, f) => {
  const wo = `($1::text is null or akteur = $1) and ($2::text is null or aktion = $2) and ($3::timestamptz is null or zeitpunkt >= $3)
    and ($4::timestamptz is null or zeitpunkt < $4) and ($5::uuid is null or objekt_id = $5) and ($6::text is null or objekt_art = $6)
    and ($7::uuid is null or vertreten_durch = $7)`;
  const p = [f.akteur, f.aktion, f.von, f.bis, f.objektId, f.objektArt, f.vertretenDurch];
  const gesamt = (await db.query(`select count(*)::int as n from protokoll where ${wo}`, p)).rows[0].n;
  const eintraege = (await db.query(`select ${SICHT} from protokoll where ${wo} order by zeitpunkt desc, id desc limit $8 offset $9`, [...p, f.limit, f.offset])).rows;
  return { eintraege, gesamt };
};
