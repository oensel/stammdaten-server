const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

const ART = `a.id, a.schluessel, a.name, a.geltung, a.ausstellende_ebenen, a.standard_laufzeit_monate, a.gradart, a.einmal_je_person, a.aussetzbar, a.im_abgleich,
  a.braucht_verein, a.hat_aztec_code, a.verband_id, a.aenderungs_nr,
  coalesce((select jsonb_agg(jsonb_build_object('recht', b.recht || ':' || b.operation, 'datenfilter_id', b.datenfilter_id) order by b.recht, b.operation)
              from lizenzart_berechtigungen b where b.lizenzart_id = a.id), '[]'::jsonb) as berechtigungen`;
export const artenLesen = async (db) => (await db.query(`select ${ART} from lizenzarten a where a.geloescht_am is null order by a.name, a.id`)).rows;
export const artLesen = (db, id) => eine(db, `select ${ART} from lizenzarten a where a.id = $1 and a.geloescht_am is null`, [id]);
export const artSperren = async (db, id) => {
  if (!(await eine(db, 'select id from lizenzarten where id = $1 and geloescht_am is null for update', [id]))) return undefined;
  return artLesen(db, id);
};
export const artLesenNachSchluessel = (db, schluessel) => eine(db, `select ${ART} from lizenzarten a where a.schluessel = $1 and a.geloescht_am is null`, [schluessel]);

export const artAnlegen = (db, a) => eine(db,
  `insert into lizenzarten (schluessel, name, geltung, ausstellende_ebenen, standard_laufzeit_monate, gradart, einmal_je_person, aussetzbar, im_abgleich, braucht_verein, hat_aztec_code, verband_id, geaendert_von)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) returning id`,
  [a.schluessel, a.name, a.geltung, a.ausstellende_ebenen, a.standard_laufzeit_monate, a.gradart, a.einmal_je_person, a.aussetzbar, a.im_abgleich, a.braucht_verein, a.hat_aztec_code, a.verband_id, a.von]);
export const artAendern = (db, a) => db.query(
  `update lizenzarten set name = $2, geltung = $3, ausstellende_ebenen = $4, standard_laufzeit_monate = $5, gradart = $6, einmal_je_person = $7, aussetzbar = $8,
          im_abgleich = $9, braucht_verein = $10, hat_aztec_code = $11, geaendert_von = $12 where id = $1`,
  [a.id, a.name, a.geltung, a.ausstellende_ebenen, a.standard_laufzeit_monate, a.gradart, a.einmal_je_person, a.aussetzbar, a.im_abgleich, a.braucht_verein, a.hat_aztec_code, a.von]);
export const artLoeschen = (db, { id, jetzt, von }) => db.query('update lizenzarten set geloescht_am = $2, geaendert_von = $3 where id = $1', [id, jetzt, von]);
export const berechtigungenSetzen = async (db, { id, berechtigungen }) => {
  await db.query('delete from lizenzart_berechtigungen where lizenzart_id = $1', [id]);
  for (const b of berechtigungen) {
    const [recht, operation] = b.recht.split(':');
    await db.query('insert into lizenzart_berechtigungen (lizenzart_id, recht, operation, datenfilter_id) values ($1,$2,$3,$4)', [id, recht, operation, b.datenfilter_id ?? null]);
  }
};
export const lizenzenZuArt = async (db, id) => (await eine(db, 'select count(*)::int n from lizenzen where lizenzart_id = $1', [id])).n;

/** Gültige Lizenzen der Person, deren Art Berechtigungen gewährt: eine Zeile je Lizenz und Berechtigung. */
export const rechteDerPerson = async (db, { personId, tag }) => (await db.query(
  `select l.id as lizenz_id, a.schluessel, a.geltung, l.gilt_in_verband_id, b.recht, b.operation, b.datenfilter_id
     from lizenzen l join lizenzarten a on a.id = l.lizenzart_id join lizenzart_berechtigungen b on b.lizenzart_id = a.id
    where l.person_id = $1 and l.geloescht_am is null and l.widerrufen_am is null and a.geloescht_am is null
      and (l.gueltig_von is null or l.gueltig_von <= $2::date) and (l.gueltig_bis is null or l.gueltig_bis >= $2::date)
      and not exists (select 1 from lizenz_aussetzungen s where s.lizenz_id = l.id and s.von <= $2::date and (s.bis is null or s.bis >= $2::date))
      and not exists (select 1 from lizenz_aussetzungen s where s.lizenz_id = l.id and s.von <= $2::date and (s.bis is null or s.bis >= $2::date))
    order by l.id, b.recht, b.operation`, [personId, tag])).rows;

/** Der Dachverband: Vorfahr mit dem größten Pfadbestand (verband_pfade darf jedes Modul lesen). */
export const dachverbandId = async (db) => (await eine(db, 'select vorfahr_id from verband_pfade group by vorfahr_id order by count(*) desc, vorfahr_id limit 1'))?.vorfahr_id ?? null;

// ---- Ausstellen, Aussetzen, Widerrufen ----
const LIZENZ = `l.id, l.person_id, l.lizenzart_id, a.schluessel, a.name as art_name, l.nummer, l.bezeichnung, l.gueltig_von::text as gueltig_von, l.gueltig_bis::text as gueltig_bis,
  l.gilt_in_verband_id, l.ausgestellt_von_verband_id, l.fuer_verein_id, l.saison, l.widerrufen_am, l.widerruf_grund, l.geloescht_am, l.aenderungs_nr,
  coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'von', s.von::text, 'bis', s.bis::text, 'grund', s.grund) order by s.von) from lizenz_aussetzungen s where s.lizenz_id = l.id), '[]'::jsonb) as aussetzungen`;
export const lizenzLesen = (db, id) => eine(db, `select ${LIZENZ} from lizenzen l join lizenzarten a on a.id = l.lizenzart_id where l.id = $1 and l.geloescht_am is null`, [id]);
export const lizenzSperren = async (db, id) => {
  if (!(await eine(db, 'select id from lizenzen where id = $1 and geloescht_am is null for update', [id]))) return undefined;
  return lizenzLesen(db, id);
};
export const lizenzenVon = async (db, personId, gradart = null) => (await db.query(
  `select ${LIZENZ} from lizenzen l join lizenzarten a on a.id = l.lizenzart_id where l.person_id = $1 and l.geloescht_am is null and ($2::text is null or a.gradart = $2) order by l.gueltig_bis desc nulls first, l.id`, [personId, gradart])).rows;
export const lizenzAnlegen = (db, l) => eine(db,
  `insert into lizenzen (lizenzart_id, person_id, nummer, bezeichnung, gueltig_von, gueltig_bis, gilt_in_verband_id, ausgestellt_von_verband_id, fuer_verein_id, saison, aussteller, ausgestellt_am, geaendert_von)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::date,$13) returning id`,
  [l.lizenzartId, l.personId, l.nummer, l.bezeichnung, l.gueltigVon, l.gueltigBis, l.giltInVerbandId, l.ausgestelltVonVerbandId, l.fuerVereinId, l.saison, l.aussteller, l.ausgestelltAm, l.von]);
export const ebeneVon = async (db, verbandId) => (await eine(db, `select count(*)::int n from verband_pfade where nachfahr_id = $1 and nachfahr_art = 'verband'`, [verbandId])).n;
export const pfadVorhanden = async (db, vorfahrId, nachfahrId) => !!(await eine(db, 'select 1 as x from verband_pfade where vorfahr_id = $1 and nachfahr_id = $2', [vorfahrId, nachfahrId]));
/** Wirksame (nicht widerrufene, nicht abgelaufene) Lizenzen der Art bei der Person. */
export const aktiveDerArt = async (db, { personId, lizenzartId, tag }) => (await db.query(
  `select id, nummer, gueltig_bis::text as gueltig_bis from lizenzen where person_id = $1 and lizenzart_id = $2 and geloescht_am is null and widerrufen_am is null
      and (gueltig_bis is null or gueltig_bis >= $3::date) order by id`, [personId, lizenzartId, tag])).rows;
export const widerrufen = (db, { id, jetzt, grund, von }) => db.query('update lizenzen set widerrufen_am = $2, widerruf_grund = $3, geaendert_von = $4 where id = $1', [id, jetzt, grund, von]);
export const verlaengern = (db, { id, gueltigBis, von }) => db.query('update lizenzen set gueltig_bis = $2, geaendert_von = $3 where id = $1', [id, gueltigBis, von]);
export const aussetzungAnlegen = (db, { lizenzId, von, bis, grund, vonBenutzer }) => eine(db,
  'insert into lizenz_aussetzungen (lizenz_id, von, bis, grund, ausgesetzt_von) values ($1,$2,$3,$4,$5) returning id', [lizenzId, von, bis, grund, vonBenutzer]);

// ---- Ablaufwarnungen ----
/** Ablaufende Lizenzen genannter Personen (Portal: Lizenzen der Mitglieder eines Vereins). */
export const ablaufendeLizenzenVon = async (db, { personIds, bis, tag }) => (await db.query(
  `select l.id, l.person_id, l.gueltig_bis::text as gueltig_bis, a.name as art_name
     from lizenzen l join lizenzarten a on a.id = l.lizenzart_id
    where l.person_id = any($3::uuid[]) and l.geloescht_am is null and l.widerrufen_am is null
      and l.gueltig_bis is not null and l.gueltig_bis >= $2::date and l.gueltig_bis <= $1::date
    order by l.gueltig_bis, l.id`, [bis, tag, personIds])).rows;
export const ablaufendeLizenzen = async (db, { bis, tag }) => (await db.query(
  `select l.id, l.person_id, l.gueltig_bis::text as gueltig_bis, a.name as art_name, l.ausgestellt_von_verband_id
     from lizenzen l join lizenzarten a on a.id = l.lizenzart_id
    where l.geloescht_am is null and l.widerrufen_am is null and l.gueltig_bis is not null and l.gueltig_bis >= $2::date and l.gueltig_bis <= $1::date
    order by l.gueltig_bis, l.id`, [bis, tag])).rows;
export const warnungVorhanden = async (db, { lizenzId, gueltigBis, stufe }) => !!(await eine(db,
  'select 1 as x from lizenz_warnungen where lizenz_id = $1 and gueltig_bis = $2::date and stufe = $3', [lizenzId, gueltigBis, stufe]));
export const warnungMerken = (db, { lizenzId, gueltigBis, stufe, jetzt }) => db.query(
  'insert into lizenz_warnungen (lizenz_id, gueltig_bis, stufe, gesendet_am) values ($1,$2::date,$3,$4) on conflict do nothing', [lizenzId, gueltigBis, stufe, jetzt]);

/** Startrecht der Art für die Person in der Saison (nicht widerrufen). */
export const startrechtVorhanden = async (db, { personId, lizenzartId, saison }) => !!(await eine(db,
  'select 1 as x from lizenzen where person_id = $1 and lizenzart_id = $2 and saison = $3 and widerrufen_am is null and geloescht_am is null', [personId, lizenzartId, saison]));

// ---- Zusammenführen ----
export const lizenzenUmhaengen = (db, { von, nach, vonBenutzer }) => db.query('update lizenzen set person_id = $2, geaendert_von = $3 where person_id = $1', [von, nach, vonBenutzer]);
/** Wirksame Lizenzen einmaliger Arten (Judopass) beider Personen. */
export const einmaligeBeiBeiden = async (db, { personIds, tag }) => (await db.query(
  `select a.id as lizenzart_id, a.schluessel, l.person_id, l.id as lizenz_id, l.nummer, l.gueltig_bis::text as gueltig_bis, l.erstellt_am
     from lizenzen l join lizenzarten a on a.id = l.lizenzart_id
    where a.einmal_je_person and l.person_id = any($1::uuid[]) and l.geloescht_am is null and l.widerrufen_am is null and (l.gueltig_bis is null or l.gueltig_bis >= $2::date)
    order by a.schluessel, l.person_id, l.id`, [personIds, tag])).rows;

// ---- Führungszeugnis-Einsichten (§ 72a SGB VIII): nur die Einsicht, kein Dokument ----
const FZ = `l.id, l.person_id, l.eingesehen_von_verein_id as verein_id, l.ausgestellt_am::text as ausgestellt_am, l.eingesehen_am::text as eingesehen_am, l.gueltig_bis::text as gueltig_bis,
  l.einschlaegig_verurteilt, l.taetigkeit_beendet_am::text as taetigkeit_beendet_am, l.loeschen_ab::text as loeschen_ab`;
export const einsichtErfassen = (db, e) => eine(db,
  `insert into lizenzen (lizenzart_id, person_id, ausgestellt_am, gueltig_von, gueltig_bis, einschlaegig_verurteilt, eingesehen_von_verein_id, eingesehen_am, geaendert_von)
   select a.id, $1, $2::date, $3::date, $4::date, $5, $6, $3::date, $7 from lizenzarten a where a.schluessel = 'fuehrungszeugnis'
   on conflict (person_id, lizenzart_id, eingesehen_von_verein_id) where eingesehen_von_verein_id is not null
   do update set ausgestellt_am = excluded.ausgestellt_am, gueltig_von = excluded.gueltig_von, gueltig_bis = excluded.gueltig_bis, einschlaegig_verurteilt = excluded.einschlaegig_verurteilt,
                 eingesehen_am = excluded.eingesehen_am, taetigkeit_beendet_am = null, loeschen_ab = null, erinnert_am = null, geaendert_von = excluded.geaendert_von
   returning id`, [e.personId, e.ausgestelltAm, e.eingesehenAm, e.gueltigBis, e.verurteilt, e.vereinId, e.von]);
export const einsichtLesen = (db, id) => eine(db, `select ${FZ} from lizenzen l where l.id = $1 and l.eingesehen_von_verein_id is not null and l.geloescht_am is null`, [id]);
export const einsichtenDesVereins = async (db, vereinId) => (await db.query(
  `select ${FZ} from lizenzen l where l.eingesehen_von_verein_id = $1 and l.geloescht_am is null order by l.eingesehen_am desc, l.id`, [vereinId])).rows;
export const einsichtDesVereins = (db, { vereinId, personId }) => eine(db,
  `select ${FZ} from lizenzen l where l.eingesehen_von_verein_id = $1 and l.person_id = $2 and l.geloescht_am is null`, [vereinId, personId]);
export const einsichtenAndererVereine = async (db, { vereinId, personId, tag }) => (await db.query(
  `select l.gueltig_bis::text as gueltig_bis from lizenzen l where l.person_id = $2 and l.eingesehen_von_verein_id is not null and l.eingesehen_von_verein_id <> $1
      and l.geloescht_am is null and l.taetigkeit_beendet_am is null and l.gueltig_bis >= $3::date order by l.gueltig_bis desc`, [vereinId, personId, tag])).rows;
export const taetigkeitBeenden = (db, { personId, vereinId, tag, loeschenAb }) => db.query(
  `update lizenzen set taetigkeit_beendet_am = $3::date, loeschen_ab = $4::date
    where person_id = $1 and eingesehen_von_verein_id = $2 and geloescht_am is null and taetigkeit_beendet_am is null`, [personId, vereinId, tag, loeschenAb]);
export const einsichtFuerBeendenSperren = (db, { vereinId, personId }) => eine(db,
  `select l.id from lizenzen l where l.eingesehen_von_verein_id = $1 and l.person_id = $2 and l.geloescht_am is null and l.taetigkeit_beendet_am is null for update`, [vereinId, personId]);
export const faelligeLoeschungen = async (db, tag) => (await db.query(
  `select id, person_id, eingesehen_von_verein_id as verein_id from lizenzen where eingesehen_von_verein_id is not null and loeschen_ab is not null and loeschen_ab <= $1::date order by id`, [tag])).rows;
export const einsichtEndgueltigLoeschen = async (db, id) => {
  await db.query('delete from lizenz_warnungen where lizenz_id = $1', [id]);
  await db.query('delete from lizenz_aussetzungen where lizenz_id = $1', [id]);
  await db.query('delete from lizenzen where id = $1', [id]);
};
/** Laufende Einsichten (Tätigkeit nicht beendet) mit dem Bezugsdatum der letzten Erinnerung bzw. Einsicht. */
export const laufendeEinsichten = async (db) => (await db.query(
  `select id, eingesehen_von_verein_id as verein_id, coalesce(erinnert_am, eingesehen_am)::text as bezug
     from lizenzen where eingesehen_von_verein_id is not null and geloescht_am is null and taetigkeit_beendet_am is null order by id`)).rows;
export const erinnert = (db, { id, tag }) => db.query('update lizenzen set erinnert_am = $2::date where id = $1', [id, tag]);

// ---- Abgleich /v2: Lizenzen der Personen in den Vereinen der App; Arten außerhalb des Abgleichs (Führungszeugnis) erscheinen nie ----
export const abgleichLizenzen = async (db, { vereine, von, bis, limit, arten }) => (await db.query(
  `select l.id, l.person_id, l.mitglied_id, a.schluessel as art, l.nummer, l.gueltig_von::text as gueltig_von, l.gueltig_bis::text as gueltig_bis, l.widerrufen_am, l.geloescht_am, l.aenderungs_xid::text::bigint as _x
     from lizenzen l join lizenzarten a on a.id = l.lizenzart_id
    where a.im_abgleich and ($4::text[] is null or a.schluessel = any($4::text[])) and (l.verein_id = any($1::uuid[]) or person_in_vereinen(l.person_id, $1::uuid[]))
      and l.aenderungs_xid::text::bigint >= $2::bigint and l.aenderungs_xid::text::bigint <= $3::bigint order by _x${limit ? ` limit ${limit}` : ''}`, [vereine, von, bis, arten])).rows;

/** Lizenzen vieler Personen in einer Abfrage (Meldeliste der Wettkämpfer), nur der genannten Arten. */
export const lizenzenVieler = async (db, { personIds, schluessel }) => (await db.query(
  `select ${LIZENZ} from lizenzen l join lizenzarten a on a.id = l.lizenzart_id
    where l.person_id = any($1::uuid[]) and a.schluessel = any($2::text[]) and l.geloescht_am is null and l.widerrufen_am is null
    order by l.person_id, l.gueltig_bis desc nulls first, l.id`, [personIds, schluessel])).rows;

// ---- Judopass (Epic 9): der Pass ist eine Lizenz der Art judopass ----
const PASS = `l.id, l.person_id, l.nummer, l.gueltig_bis::text as gueltig_bis, l.gueltig_von::text as gueltig_von, l.widerrufen_am, l.erstellt_am, l.ausgestellt_von_verband_id`;
export const passVon = (db, personId) => eine(db, `select ${PASS} from lizenzen l where l.person_id = $1 and l.art = 'judopass' and l.widerrufen_am is null and l.geloescht_am is null`, [personId]);
export const passSperren = (db, id) => eine(db, `select ${PASS} from lizenzen l where l.id = $1 and l.art = 'judopass' for update`, [id]);
export const paesseVon = async (db, personIds) => (await db.query(`select ${PASS} from lizenzen l where l.person_id = any($1::uuid[]) and l.art = 'judopass' and l.geloescht_am is null order by l.erstellt_am`, [personIds])).rows;
export const alleAktivenPaesse = async (db) => (await db.query(`select ${PASS} from lizenzen l where l.art = 'judopass' and l.widerrufen_am is null and l.geloescht_am is null order by l.id`)).rows;
export const passNummer = async (db) => (await eine(db, `select 'JP-' || nextval('judopass_nr_seq') as n`)).n;
export const passGueltigBis = (db, { id, bis }) => db.query('update lizenzen set gueltig_bis = $2::date where id = $1', [id, bis]);
// Judopass-Nr. aus Apps (Altweg mitglied_id/art, wie der Mitglieder-Import)
export const judopassNrBelegt = async (db, { verein_id, nummer, mitglied_id }) => !!(await db.query(
  `select 1 from lizenzen where verein_id = $1 and art = 'judopass' and nummer = $2 and mitglied_id <> $3 and geloescht_am is null`, [verein_id, nummer, mitglied_id])).rows[0];
export const judopassNrVon = async (db, mitglied_id) => (await db.query(
  `select id, nummer from lizenzen where mitglied_id = $1 and art = 'judopass' and bezeichnung is null and geloescht_am is null`, [mitglied_id])).rows[0];
export const judopassNrAnlegen = (db, { verein_id, mitglied_id, nummer }) => db.query(
  `insert into lizenzen (verein_id, mitglied_id, art, bezeichnung, nummer) values ($1,$2,'judopass',null,$3)`, [verein_id, mitglied_id, nummer]);
export const judopassNrAendern = (db, { id, nummer, jetzt }) => db.query(
  'update lizenzen set nummer = $2, geaendert_am = $3, geaendert_von = null where id = $1', [id, nummer, jetzt]);

// ---- Super-Admin-Konsole ----
export const adminLizenzen = async (db, { suche, ids, person_ids = null, limit, offset }) => {
  const wo = `l.geloescht_am is null and ($1::text is null or l.nummer ilike $1 or l.bezeichnung ilike $1 or a.name ilike $1 or a.schluessel ilike $1) and ($2::uuid[] is null or l.id = any($2)) and ($3::uuid[] is null or l.person_id = any($3))`;
  const p = [suche ? `%${suche.replace(/[%_\\]/g, '\\$&')}%` : null, ids, person_ids];
  const gesamt = (await db.query(`select count(*)::int as n from lizenzen l join lizenzarten a on a.id = l.lizenzart_id where ${wo}`, p)).rows[0].n;
  const eintraege = (await db.query(
    `select ${LIZENZ} from lizenzen l join lizenzarten a on a.id = l.lizenzart_id where ${wo} order by l.gueltig_bis desc nulls first, l.id limit $4 offset $5`, [...p, limit, offset])).rows;
  return { eintraege, gesamt };
};
