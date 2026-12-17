const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

const GRAD = `g.id, g.person_id, g.verein_id, g.mitglied_id, g.art, g.stufe, g.datum::text as datum, g.urkunden_nr, g.pruefer, g.ort, g.quelle, g.automatisch, g.pruefung_id,
  g.zurueckgenommen_am, g.zurueckgenommen_grund, g.aenderungs_nr,
  coalesce((select jsonb_agg(q.quelle order by q.erfasst_am) from graduierung_quellen q where q.graduierung_id = g.id), '[]'::jsonb) as quellen`;
const AKTIV = 'g.geloescht_am is null and g.zurueckgenommen_am is null';

export const gradLesen = (db, id) => eine(db, `select ${GRAD} from graduierungen g where g.id = $1`, [id]);
export const gradMitSchluessel = (db, { personId, art, stufe }) => eine(db, `select ${GRAD} from graduierungen g where g.person_id = $1 and g.art = $2 and g.stufe = $3 and ${AKTIV} for update of g`, [personId, art, stufe]);
export const gradeVon = async (db, personId) => (await db.query(`select ${GRAD} from graduierungen g where g.person_id = $1 and ${AKTIV} order by g.art desc, g.stufe`, [personId])).rows;
/** Höchster gültiger Grad je Person (Dan vor Kyu, dann kleinste Kyu- bzw. größte Dan-Stufe). */
export const hoechsteGrade = async (db, personIds) => (await db.query(
  `select distinct on (g.person_id) g.person_id, g.art, g.stufe, g.datum::text as datum from graduierungen g
    where g.person_id = any($1::uuid[]) and ${AKTIV}
    order by g.person_id, (g.art = 'dan') desc, case when g.art = 'dan' then -g.stufe else g.stufe end`, [personIds])).rows;
export const naechsteUrkunde = async (db, art) => (await eine(db, `select nextval($1::regclass) as n`, [art === 'kyu' ? 'urkunde_kyu_seq' : 'urkunde_dan_seq'])).n;
export const gradAnlegen = (db, g) => eine(db,
  `insert into graduierungen (verein_id, mitglied_id, person_id, art, stufe, datum, urkunden_nr, pruefer, ort, quelle, automatisch, pruefung_id, geaendert_von)
   values ($1,$2,$13,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12) returning id`,
  [g.vereinId, g.mitgliedId, g.art, g.stufe, g.datum, g.urkundenNr, g.pruefer, g.ort, g.quelle, g.automatisch, g.pruefungId, g.von, g.personId]);
export const quelleErgaenzen = (db, { id, quelle, datum }) => db.query('insert into graduierung_quellen (graduierung_id, quelle, datum) values ($1,$2,$3::date) on conflict do nothing', [id, quelle, datum]);
export const konfliktAnlegen = (db, k) => eine(db,
  `insert into graduierung_konflikte (graduierung_id, person_id, verein_id, art, stufe, quelle, datum_neu, erfasst_am) values ($1,$2,$3,$4,$5,$6,$7::date,$8) returning id`,
  [k.graduierungId, k.personId, k.vereinId, k.art, k.stufe, k.quelle, k.datumNeu, k.jetzt]);

// ---- Konfliktliste des Landesverbands ----
const KONFLIKT = 'k.id, k.graduierung_id, k.person_id, k.verein_id, k.art, k.stufe, k.quelle, k.datum_neu::text as datum_neu, k.erfasst_am, k.status';
export const konflikteImGebiet = async (db, { verbandId, status }) => (await db.query(
  `select ${KONFLIKT}, g.datum::text as datum_bestehend, g.quelle as quelle_bestehend
     from graduierung_konflikte k join graduierungen g on g.id = k.graduierung_id
    where exists (select 1 from verband_pfade p where p.vorfahr_id = $1 and p.nachfahr_id = k.verein_id) and ($2::text is null or k.status = $2)
    order by k.erfasst_am, k.id`, [verbandId, status])).rows;
export const konfliktSperren = (db, id) => eine(db, `select ${KONFLIKT} from graduierung_konflikte k where k.id = $1 for update`, [id]);
export const konfliktEntscheiden = (db, { id, status, jetzt, von }) => db.query('update graduierung_konflikte set status = $2, entschieden_am = $3, entschieden_von = $4 where id = $1', [id, status, jetzt, von]);
export const datumSetzen = (db, { id, datum, von }) => db.query('update graduierungen set datum = $2::date, geaendert_von = $3 where id = $1', [id, datum, von]);
export const verbandImPfad = async (db, { verbandId, vereinId }) => !!(await eine(db, 'select 1 as x from verband_pfade where vorfahr_id = $1 and nachfahr_id = $2', [verbandId, vereinId]));

// ---- Zusammenführen ----
export const aktiveVon = async (db, personId) => (await db.query(`select ${GRAD} from graduierungen g where g.person_id = $1 and ${AKTIV} order by g.id for update of g`, [personId])).rows;
export const gradLoeschen = (db, { id, jetzt, von }) => db.query('update graduierungen set geloescht_am = $2, geaendert_von = $3 where id = $1', [id, jetzt, von]);
export const quellenUebernehmen = (db, { von, nach }) => db.query(
  'insert into graduierung_quellen (graduierung_id, quelle, datum, erfasst_am) select $2, quelle, datum, erfasst_am from graduierung_quellen where graduierung_id = $1 on conflict do nothing', [von, nach]);
export const gradUmhaengen = (db, { id, nach, von }) => db.query('update graduierungen set person_id = $2, geaendert_von = $3 where id = $1', [id, nach, von]);

// ---- Prüfungsordnungen ----
const ORDNUNG = 'o.id, o.name, o.art, o.gueltig_ab::text as gueltig_ab, o.gueltig_bis::text as gueltig_bis, o.quelle, o.paket_version';
export const ordnungenLesen = async (db) => (await db.query(`select ${ORDNUNG} from pruefungsordnungen o order by o.art, o.gueltig_ab desc`)).rows;
export const ordnungLesen = (db, id) => eine(db, `select ${ORDNUNG} from pruefungsordnungen o where o.id = $1`, [id]);
export const ordnungZuPaket = (db, { quelle, paketVersion }) => eine(db, `select ${ORDNUNG} from pruefungsordnungen o where o.quelle = $1 and o.paket_version = $2`, [quelle, paketVersion]);
export const ordnungGueltigAm = (db, { art, datum }) => eine(db, `select ${ORDNUNG} from pruefungsordnungen o where o.art = $1 and o.gueltig_ab <= $2::date and (o.gueltig_bis is null or o.gueltig_bis >= $2::date)`, [art, datum]);
/** Die Ordnung der Art, die zuletzt vor dem Beginn der neuen begann und noch offen ist. */
export const offenerVorgaenger = (db, { art, ab }) => eine(db, `select ${ORDNUNG} from pruefungsordnungen o where o.art = $1 and o.gueltig_ab < $2::date and o.gueltig_bis is null order by o.gueltig_ab desc limit 1`, [art, ab]);
export const ordnungAnlegen = (db, o) => eine(db,
  'insert into pruefungsordnungen (name, art, gueltig_ab, quelle, paket_version, erstellt_von) values ($1,$2,$3::date,$4,$5,$6) returning id', [o.name, o.art, o.gueltigAb, o.quelle, o.paketVersion, o.von]);
export const ordnungSchliessen = (db, { id, bis }) => db.query('update pruefungsordnungen set gueltig_bis = $2::date where id = $1', [id, bis]);
export const modulAnlegen = (db, m) => eine(db,
  'insert into module (pruefungsordnung_id, ziel_art, ziel_stufe, schluessel, name, pflicht, sortierung) values ($1,$2,$3,$4,$5,$6,$7) returning id',
  [m.ordnungId, m.zielArt, m.zielStufe, m.schluessel, m.name, m.pflicht, m.sortierung]);
export const moduleDerOrdnung = async (db, ordnungId) => (await db.query(
  'select id, ziel_art, ziel_stufe, schluessel, name, pflicht, sortierung from module where pruefungsordnung_id = $1 order by ziel_art desc, ziel_stufe desc, sortierung, schluessel', [ordnungId])).rows;
export const voraussetzungSetzen = (db, v) => db.query(
  `insert into grad_voraussetzungen (pruefungsordnung_id, ziel_art, ziel_stufe, wartezeit_monate, mindestalter_jahre, quelle) values ($1,$2,$3,$4,$5,$6)
   on conflict (pruefungsordnung_id, ziel_art, ziel_stufe) do update set wartezeit_monate = excluded.wartezeit_monate, mindestalter_jahre = excluded.mindestalter_jahre`,
  [v.ordnungId, v.zielArt, v.zielStufe, v.wartezeitMonate, v.mindestalterJahre, v.quelle]);
export const voraussetzungLesen = (db, { ordnungId, zielArt, zielStufe }) => eine(db,
  'select pruefungsordnung_id, ziel_art, ziel_stufe, wartezeit_monate, mindestalter_jahre, quelle from grad_voraussetzungen where pruefungsordnung_id = $1 and ziel_art = $2 and ziel_stufe = $3 for update', [ordnungId, zielArt, zielStufe]);
export const voraussetzungenDerOrdnung = async (db, ordnungId) => (await db.query(
  `select v.ziel_art, v.ziel_stufe, v.wartezeit_monate, v.mindestalter_jahre, v.quelle,
          coalesce((select jsonb_agg(jsonb_build_object('lehrgangstyp', l.lehrgangstyp, 'hoechstens_monate_alt', l.hoechstens_monate_alt) order by l.lehrgangstyp)
                      from grad_voraussetzung_lehrgaenge l where l.pruefungsordnung_id = v.pruefungsordnung_id and l.ziel_art = v.ziel_art and l.ziel_stufe = v.ziel_stufe), '[]'::jsonb) as lehrgaenge
     from grad_voraussetzungen v where v.pruefungsordnung_id = $1 order by v.ziel_art desc, v.ziel_stufe desc`, [ordnungId])).rows;
export const lehrgangVoraussetzungSetzen = (db, l) => db.query(
  `insert into grad_voraussetzung_lehrgaenge (pruefungsordnung_id, ziel_art, ziel_stufe, lehrgangstyp, hoechstens_monate_alt) values ($1,$2,$3,$4,$5)
   on conflict (pruefungsordnung_id, ziel_art, ziel_stufe, lehrgangstyp) do update set hoechstens_monate_alt = excluded.hoechstens_monate_alt`,
  [l.ordnungId, l.zielArt, l.zielStufe, l.lehrgangstyp, l.hoechstensMonateAlt]);
export const anrechnungAnlegen = (db, { alt, neu }) => db.query('insert into modul_anrechnungen (altes_modul_id, neues_modul_id) values ($1,$2) on conflict do nothing', [alt, neu]);
export const gleicheModuleAlsAnrechnung = (db, { vorgaengerId, neueId }) => db.query(
  `insert into modul_anrechnungen (altes_modul_id, neues_modul_id)
   select a.id, n.id from module a join module n on n.ziel_art = a.ziel_art and n.ziel_stufe = a.ziel_stufe and n.schluessel = a.schluessel
    where a.pruefungsordnung_id = $1 and n.pruefungsordnung_id = $2 on conflict do nothing`, [vorgaengerId, neueId]);
export const anrechnungenDerOrdnung = async (db, ordnungId) => (await db.query(
  'select a.altes_modul_id, a.neues_modul_id from modul_anrechnungen a join module n on n.id = a.neues_modul_id where n.pruefungsordnung_id = $1', [ordnungId])).rows;

// ---- Prüfungen ----
const PRUEFUNG = 'p.id, p.verein_id, p.verband_id, p.art, p.pruefungsordnung_id, p.titel, p.datum::text as datum, p.ort, p.ist_1_kyu_pruefung, p.status, p.angelegt_von, p.abgeschlossen_von, p.abgeschlossen_am, p.aenderungs_nr';
export const pruefungLesen = (db, id) => eine(db, `select ${PRUEFUNG} from pruefungen p where p.id = $1`, [id]);
export const pruefungSperren = (db, id) => eine(db, `select ${PRUEFUNG} from pruefungen p where p.id = $1 for update`, [id]);
export const pruefungAnlegen = (db, p) => eine(db,
  `insert into pruefungen (verein_id, verband_id, art, titel, datum, ort, ist_1_kyu_pruefung, pruefungsordnung_id, angelegt_von, geaendert_von) values ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$9) returning id`,
  [p.vereinId, p.verbandId, p.art, p.titel, p.datum, p.ort, p.ist1Kyu, p.ordnungId, p.von]);
export const pruefungStatus = (db, { id, status, datum, ordnungId, von, jetzt }) => db.query(
  `update pruefungen set status = $2, datum = coalesce($3::date, datum), pruefungsordnung_id = coalesce($4, pruefungsordnung_id), geaendert_von = $5,
          abgeschlossen_von = case when $2 = 'abgeschlossen' then $5 else abgeschlossen_von end, abgeschlossen_am = case when $2 = 'abgeschlossen' then $6::timestamptz else abgeschlossen_am end where id = $1`,
  [id, status, datum ?? null, ordnungId ?? null, von, jetzt]);
export const pruefungPlanen = (db, { id, datum, ort, titel, von }) => db.query(
  'update pruefungen set datum = coalesce($2::date, datum), ort = coalesce($3, ort), titel = coalesce($4, titel), geaendert_von = $5 where id = $1', [id, datum, ort, titel, von]);
export const teilnehmerVon = async (db, pruefungId) => (await db.query(
  `select t.id, t.person_id, t.verein_id, t.angestrebt_art, t.angestrebt_stufe, t.graduierung_id, person_kerndaten(t.person_id) as person,
          coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'modul_id', m.modul_id, 'schluessel', o.schluessel, 'name', o.name, 'ergebnis', m.ergebnis) order by o.sortierung, o.schluessel)
                      from pruefung_teilnehmer_module m join module o on o.id = m.modul_id where m.teilnehmer_id = t.id), '[]'::jsonb) as module
     from pruefung_teilnehmer t where t.pruefung_id = $1 order by t.id`, [pruefungId])).rows;
export const teilnehmerLesen = (db, { pruefungId, personId }) => eine(db, 'select id, person_id, verein_id, angestrebt_art, angestrebt_stufe, graduierung_id from pruefung_teilnehmer where pruefung_id = $1 and person_id = $2', [pruefungId, personId]);
export const teilnehmerAnlegen = (db, t) => eine(db,
  'insert into pruefung_teilnehmer (pruefung_id, person_id, verein_id, angestrebt_art, angestrebt_stufe) values ($1,$2,$3,$4,$5) returning id', [t.pruefungId, t.personId, t.vereinId, t.art, t.stufe]);
export const teilnehmerModulAnlegen = (db, { teilnehmerId, modulId }) => db.query('insert into pruefung_teilnehmer_module (teilnehmer_id, modul_id) values ($1,$2)', [teilnehmerId, modulId]);
export const teilnehmerEntfernen = async (db, { pruefungId, personId }) => {
  const t = await teilnehmerLesen(db, { pruefungId, personId });
  if (!t) return false;
  await db.query('delete from pruefung_teilnehmer_module where teilnehmer_id = $1', [t.id]);
  await db.query('delete from pruefung_teilnehmer where id = $1', [t.id]);
  return true;
};
export const ergebnisSetzen = (db, { teilnehmerId, modulId, ergebnis, von }) => eine(db,
  'update pruefung_teilnehmer_module set ergebnis = $3, abgenommen_von = $4 where teilnehmer_id = $1 and modul_id = $2 returning id', [teilnehmerId, modulId, ergebnis, von]);
export const ergebnisseAnzahl = async (db, pruefungId) => (await eine(db,
  `select count(*) filter (where m.ergebnis is not null)::int as erfasst, count(*)::int as alle
     from pruefung_teilnehmer_module m join pruefung_teilnehmer t on t.id = m.teilnehmer_id where t.pruefung_id = $1`, [pruefungId]));
export const teilnehmerAbgenommen = (db, { id, von }) => db.query('update pruefung_teilnehmer set abgenommen_von = $2 where id = $1', [id, von]);
export const teilnehmerGraduierung = (db, { id, graduierungId }) => db.query('update pruefung_teilnehmer set graduierung_id = $2 where id = $1', [id, graduierungId]);

// ---- Module und Fortschritt ----
/** Bestandene Module der Person, auch über die Anrechnungstabelle als Module einer neuen Ordnung. */
export const bestandeneModulIds = async (db, personId) => (await db.query(
  `select modul_id as id from modul_ergebnisse where person_id = $1 and geloescht_am is null
   union select a.neues_modul_id from modul_anrechnungen a join modul_ergebnisse e on e.modul_id = a.altes_modul_id where e.person_id = $1 and e.geloescht_am is null`, [personId])).rows.map((r) => r.id);
export const modulErgebnisSpeichern = (db, e) => db.query(
  `insert into modul_ergebnisse (person_id, modul_id, bestanden_am, pruefung_id, abgenommen_von, quelle) values ($1,$2,$3::date,$4,$5,'pruefung') on conflict (person_id, modul_id) where geloescht_am is null do nothing`,
  [e.personId, e.modulId, e.datum, e.pruefungId, e.von]);
export const moduleDesGrades = async (db, { ordnungId, art, stufe }) => (await db.query(
  'select id, schluessel, name, pflicht, sortierung from module where pruefungsordnung_id = $1 and ziel_art = $2 and ziel_stufe = $3 order by sortierung, schluessel', [ordnungId, art, stufe])).rows;
export const modulMitOrdnung = (db, id) => eine(db, 'select id, pruefungsordnung_id, ziel_art, ziel_stufe, schluessel, name from module where id = $1', [id]);
export const voraussetzungVon = (db, { ordnungId, art, stufe }) => eine(db,
  'select wartezeit_monate, mindestalter_jahre from grad_voraussetzungen where pruefungsordnung_id = $1 and ziel_art = $2 and ziel_stufe = $3', [ordnungId, art, stufe]);
export const geburtsdatum = async (db, personId) => (await eine(db, 'select person_geburtsdatum($1)::text as d', [personId])).d;
export const heimatverein = async (db, personId) => (await eine(db, 'select person_heimatverein($1) as v', [personId])).v;
export const mitgliedZu = async (db, { personId, vereinId }) => (await eine(db, 'select person_mitglied($1, $2) as id', [personId, vereinId])).id;
export const vereinImTraeger = async (db, { verbandId, vereinId }) => !!(await eine(db, 'select 1 as x from verband_pfade where vorfahr_id = $1 and nachfahr_id = $2', [verbandId, vereinId]));

// ---- Tageslauf, Fortschritt und Korrektur ----
/** Je Person und angestrebtem Grad die Prüfung des zuletzt abgelegten Moduls; ohne Graduierung, Bezugsprüfung abgeschlossen. */
export const offeneGraduierungen = async (db) => (await db.query(
  `select distinct on (t.person_id, t.angestrebt_art, t.angestrebt_stufe)
          t.id, t.person_id, t.verein_id, t.angestrebt_art, t.angestrebt_stufe, t.meldung_am, p.id as pruefung_id, p.datum::text as datum, p.pruefungsordnung_id, p.verein_id as pruefung_verein_id
     from pruefung_teilnehmer t join pruefungen p on p.id = t.pruefung_id
    where t.graduierung_id is null and p.status = 'abgeschlossen'
      and not exists (select 1 from graduierungen g where g.person_id = t.person_id and g.art = t.angestrebt_art and g.stufe = t.angestrebt_stufe and g.geloescht_am is null and g.zurueckgenommen_am is null)
    order by t.person_id, t.angestrebt_art, t.angestrebt_stufe, p.datum desc, p.id`)).rows;
export const teilnehmerMeldung = (db, { id, jetzt }) => db.query('update pruefung_teilnehmer set meldung_am = $2 where id = $1', [id, jetzt]);
export const letzterGradDatum = async (db, personId) => (await eine(db, `select max(datum)::text as d from graduierungen where person_id = $1 and automatisch = false and geloescht_am is null and zurueckgenommen_am is null`, [personId])).d;
export const pruefungenLesen = async (db, { vereinId, verbandId, art, status }) => (await db.query(
  `select ${PRUEFUNG} from pruefungen p where ($1::uuid is null or p.verein_id = $1) and ($2::uuid is null or p.verband_id = $2) and ($3::text is null or p.art = $3) and ($4::text is null or p.status = $4)
    order by p.datum desc nulls first, p.id`, [vereinId, verbandId, art, status])).rows;

export const teilnehmerIdsVon = async (db, pruefungId) => (await db.query('select id, graduierung_id from pruefung_teilnehmer where pruefung_id = $1', [pruefungId])).rows;
export const teilnehmerModulIdsVon = async (db, pruefungId) => (await db.query(
  'select m.id from pruefung_teilnehmer_module m join pruefung_teilnehmer t on t.id = m.teilnehmer_id where t.pruefung_id = $1', [pruefungId])).rows.map((r) => r.id);
export const modulErgebnisseZuruecknehmen = async (db, { pruefungId, jetzt }) => (await db.query(
  'update modul_ergebnisse set geloescht_am = $2 where pruefung_id = $1 and geloescht_am is null returning id', [pruefungId, jetzt])).rowCount;
/** Graduierungen mit Bezug auf diese Prüfung (auch vom Tageslauf erzeugte) werden zurückgenommen und geben ihren Schlüssel frei. */
export const graduierungenZuruecknehmen = async (db, { pruefungId, jetzt, grund, von }) => (await db.query(
  `update graduierungen set zurueckgenommen_am = $2, zurueckgenommen_grund = $3, geaendert_von = $4 where pruefung_id = $1 and zurueckgenommen_am is null and geloescht_am is null returning id`,
  [pruefungId, jetzt, grund, von])).rows.map((r) => r.id);
export const teilnehmerGraduierungenLoesen = (db, pruefungId) => db.query('update pruefung_teilnehmer set graduierung_id = null where pruefung_id = $1', [pruefungId]);

// ---- Abgleich /v2 ----
export const abgleichGraduierungen = async (db, { vereine, von, bis, limit }) => (await db.query(
  `select id, person_id, mitglied_id, verein_id, art, stufe, datum::text as datum, urkunden_nr, quelle, geloescht_am, zurueckgenommen_am, aenderungs_xid::text::bigint as _x from graduierungen
    where verein_id = any($1::uuid[]) and aenderungs_xid::text::bigint >= $2::bigint and aenderungs_xid::text::bigint <= $3::bigint order by _x${limit ? ` limit ${limit}` : ''}`, [vereine, von, bis])).rows;

export const anzahlAktive = async (db) => (await eine(db, 'select count(*)::int n from graduierungen where geloescht_am is null and zurueckgenommen_am is null')).n;

export const hatZugriff = async (db, { benutzerId, personId }) => (await eine(db, 'select benutzer_hat_zugriff($1, $2) as z', [benutzerId, personId])).z;

// ---- Schreiben durch Apps (Client-Credentials): Schlüssel Mitglied + Gradart + Stufe ----
const APP_GRAD = 'id, mitglied_id, art, stufe, datum::text as datum, ort, pruefer, quelle, geloescht_am';
export const appGradSperren = (db, { mitgliedId, art, stufe }) => eine(db, `select ${APP_GRAD} from graduierungen where mitglied_id = $1 and art = $2 and stufe = $3 for update`, [mitgliedId, art, stufe]);
export const appGradAnlegen = (db, g) => eine(db,
  `insert into graduierungen (verein_id, mitglied_id, art, stufe, datum, ort, pruefer, quelle) values ($1,$2,$3,$4,$5,$6,$7,$8) returning ${APP_GRAD}`,
  [g.verein_id, g.mitglied_id, g.art, g.stufe, g.datum, g.ort, g.pruefer, g.quelle]);
export const appGradErneuern = (db, id, g, jetzt) => eine(db,
  `update graduierungen set datum = $2, ort = $3, pruefer = $4, quelle = $5, geloescht_am = null, geaendert_am = $6, geaendert_von = null where id = $1 returning ${APP_GRAD}`,
  [id, g.datum, g.ort, g.pruefer, g.quelle, jetzt]);
export const appGradImVerein = (db, { id, vereinId }) => eine(db, 'select id, quelle, geloescht_am from graduierungen where id = $1 and verein_id = $2', [id, vereinId]);
export const appGradLoeschen = (db, id, jetzt) => db.query('update graduierungen set geloescht_am = $2, geaendert_am = $2, geaendert_von = null where id = $1', [id, jetzt]);

// ---- Super-Admin-Konsole ----
export const adminGraduierungen = async (db, { suche, ids, person_ids = null, limit, offset }) => {
  const wo = `g.geloescht_am is null and ($1::text is null or g.urkunden_nr ilike $1 or g.pruefer ilike $1 or g.ort ilike $1 or g.art ilike $1) and ($2::uuid[] is null or g.id = any($2)) and ($3::uuid[] is null or g.person_id = any($3))`;
  const p = [suche ? `%${suche.replace(/[%_\\]/g, '\\$&')}%` : null, ids, person_ids];
  const gesamt = (await db.query(`select count(*)::int as n from graduierungen g where ${wo}`, p)).rows[0].n;
  const eintraege = (await db.query(`select ${GRAD} from graduierungen g where ${wo} order by g.datum desc, g.id limit $4 offset $5`, [...p, limit, offset])).rows;
  return { eintraege, gesamt };
};
