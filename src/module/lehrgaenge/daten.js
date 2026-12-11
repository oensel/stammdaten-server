const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];
const viele = async (db, sql, p) => (await db.query(sql, p)).rows;

// ---- Typen ----
const TYP = `t.id, t.verband_id, t.schluessel, t.name, t.beschreibung, t.mit_erfolgskontrolle, t.lerneinheiten::float as lerneinheiten, t.aktiv,
  coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('art', v.art, 'min_rang', v.min_rang, 'lizenzart_id', v.lizenzart_id, 'lizenz_muss_gueltig_sein', case when v.art = 'lizenz' then v.lizenz_muss_gueltig_sein end, 'mindestalter_jahre', v.mindestalter_jahre)) order by v.art, v.id)
             from lehrgangstyp_voraussetzungen v where v.lehrgangstyp_id = t.id), '[]'::jsonb) as voraussetzungen,
  (select jsonb_build_object('lizenzart_id', e.lizenzart_id, 'laufzeit_monate', e.laufzeit_monate) from lehrgangstyp_ergebnisse e where e.lehrgangstyp_id = t.id limit 1) as ergebnis,
  coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('aktion', b.aktion, 'rolle', b.rolle, 'lizenzart_id', b.lizenzart_id)) order by b.id) from lehrgangstyp_befugnisse b where b.lehrgangstyp_id = t.id), '[]'::jsonb) as befugnisse`;
export const typLesen = (db, id) => eine(db, `select ${TYP} from lehrgangstypen t where t.id = $1`, [id]);
export const typSperren = async (db, id) => ((await eine(db, 'select id from lehrgangstypen where id = $1 for update', [id])) ? typLesen(db, id) : undefined);
export const typenLesen = (db) => viele(db, `select ${TYP} from lehrgangstypen t order by t.name, t.id`);
export const typAnlegen = (db, t) => eine(db, 'insert into lehrgangstypen (verband_id, schluessel, name, beschreibung, mit_erfolgskontrolle, lerneinheiten) values ($1,$2,$3,$4,$5,$6) returning id',
  [t.verbandId, t.schluessel, t.name, t.beschreibung, t.mitErfolgskontrolle, t.lerneinheiten]);
export const typAendern = (db, { id, name, beschreibung, mitErfolgskontrolle, lerneinheiten, aktiv }) => db.query(
  `update lehrgangstypen set name = coalesce($2, name), beschreibung = coalesce($3, beschreibung), mit_erfolgskontrolle = coalesce($4, mit_erfolgskontrolle), lerneinheiten = coalesce($5, lerneinheiten), aktiv = coalesce($6, aktiv) where id = $1`,
  [id, name, beschreibung, mitErfolgskontrolle, lerneinheiten, aktiv]);
export const typTeileLoeschen = async (db, id) => {
  await db.query('delete from lehrgangstyp_voraussetzungen where lehrgangstyp_id = $1', [id]);
  await db.query('delete from lehrgangstyp_ergebnisse where lehrgangstyp_id = $1', [id]);
  await db.query('delete from lehrgangstyp_befugnisse where lehrgangstyp_id = $1', [id]);
};
export const voraussetzungAnlegen = (db, id, v) => db.query(
  'insert into lehrgangstyp_voraussetzungen (lehrgangstyp_id, art, min_rang, lizenzart_id, lizenz_muss_gueltig_sein, mindestalter_jahre) values ($1,$2,$3,$4,$5,$6)',
  [id, v.art, v.min_rang ?? null, v.lizenzart_id ?? null, v.lizenz_muss_gueltig_sein ?? true, v.mindestalter_jahre ?? null]);
export const ergebnisAnlegen = (db, id, e) => db.query('insert into lehrgangstyp_ergebnisse (lehrgangstyp_id, lizenzart_id, laufzeit_monate) values ($1,$2,$3)', [id, e.lizenzart_id, e.laufzeit_monate ?? null]);
export const befugnisAnlegen = (db, id, b) => db.query('insert into lehrgangstyp_befugnisse (lehrgangstyp_id, rolle, lizenzart_id) values ($1,$2,$3)', [id, b.rolle ?? null, b.lizenzart_id ?? null]);
export const typHatLehrgaenge = async (db, id) => !!(await eine(db, 'select 1 as x from lehrgaenge where lehrgangstyp_id = $1 limit 1', [id]));
export const typLoeschen = (db, id) => db.query('delete from lehrgangstypen where id = $1', [id]);

// ---- Lehrgänge ----
const LEHRGANG = `l.id, l.lehrgangstyp_id, l.veranstalter_verein_id, l.veranstalter_verband_id, l.offen_fuer_verband_id, l.titel, l.beschreibung, l.beginn, l.ende, l.ort, l.leitung, l.max_teilnehmer,
  l.anmeldeschluss, l.mindestalter_jahre, l.gebuehr_cent, l.abrechnender_verband_id, l.zustaendiger_verband_id, l.voraussetzungen_stand, l.status, l.beantragt_von,
  l.eingereicht_am, l.freigegeben_von, l.freigegeben_am, l.abgeschlossen_am, l.erinnert_am, l.eskaliert_am, l.aenderung_mitgeteilt_am, l.aenderungs_nr,
  (select count(*)::int from lehrgang_anmeldungen a where a.lehrgang_id = l.id and a.status in ('angemeldet', 'teilgenommen', 'nicht_erschienen')) as teilnehmer_anzahl,
  (select count(*)::int from lehrgang_anmeldungen a where a.lehrgang_id = l.id and a.status = 'warteliste') as wartelisten_anzahl`;
export const lehrgangLesen = (db, id) => eine(db, `select ${LEHRGANG} from lehrgaenge l where l.id = $1`, [id]);
export const lehrgangSperren = async (db, id) => ((await eine(db, 'select id from lehrgaenge where id = $1 for update', [id])) ? lehrgangLesen(db, id) : undefined);
export const lehrgangAnlegen = (db, l) => eine(db,
  `insert into lehrgaenge (lehrgangstyp_id, veranstalter_verein_id, veranstalter_verband_id, offen_fuer_verband_id, titel, beschreibung, beginn, ende, ort, leitung, max_teilnehmer, anmeldeschluss,
     mindestalter_jahre, gebuehr_cent, abrechnender_verband_id, zustaendiger_verband_id, beantragt_von)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning id`,
  [l.typId, l.vereinId, l.verbandId, l.offenFuer, l.titel, l.beschreibung, l.beginn, l.ende, l.ort, l.leitung, l.maxTeilnehmer, l.anmeldeschluss, l.mindestalter, l.gebuehrCent, l.abrechnender, l.zustaendiger, l.von]);
const SPALTEN = ['titel', 'beschreibung', 'beginn', 'ende', 'ort', 'leitung', 'max_teilnehmer', 'anmeldeschluss', 'mindestalter_jahre', 'gebuehr_cent', 'offen_fuer_verband_id'];
export async function lehrgangAendern(db, id, felder) {
  const namen = Object.keys(felder).filter((n) => SPALTEN.includes(n));
  if (!namen.length) return;
  await db.query(`update lehrgaenge set ${namen.map((n, i) => `${n} = $${i + 2}`).join(', ')} where id = $1`, [id, ...namen.map((n) => felder[n])]);
}
export const statusSetzen = (db, { id, status, felder = {} }) => db.query(
  `update lehrgaenge set status = $2, eingereicht_am = coalesce($3, eingereicht_am), freigegeben_von = coalesce($4, freigegeben_von), freigegeben_am = coalesce($5, freigegeben_am),
     abgeschlossen_von = coalesce($6, abgeschlossen_von), abgeschlossen_am = coalesce($7, abgeschlossen_am), voraussetzungen_stand = coalesce($8, voraussetzungen_stand) where id = $1`,
  [id, status, felder.eingereichtAm ?? null, felder.freigegebenVon ?? null, felder.freigegebenAm ?? null, felder.abgeschlossenVon ?? null, felder.abgeschlossenAm ?? null, felder.stand ? JSON.stringify(felder.stand) : null]);
const MARKE = { erinnert: 'erinnert_am', eskaliert: 'eskaliert_am', geaendert: 'aenderung_mitgeteilt_am' };
export const markieren = (db, { id, marke, jetzt }) => db.query(`update lehrgaenge set ${MARKE[marke]} = $2 where id = $1`, [id, jetzt]);
export const lehrgaengeLesen = (db, { benutzerId, zustaendige, alle, status }) => viele(db,
  `select ${LEHRGANG} from lehrgaenge l
    where ($4::text is null or l.status = $4)
      and ($3::boolean or l.status in ('veroeffentlicht', 'durchgefuehrt', 'abgeschlossen') or l.beantragt_von = $1
           or l.zustaendiger_verband_id = any($2::uuid[])
           or exists (select 1 from lehrgang_organisatoren o where o.lehrgang_id = l.id and o.benutzer_id = $1))
    order by l.beginn, l.id`, [benutzerId, zustaendige, alle, status]);
export const unentschiedene = (db) => viele(db, `select ${LEHRGANG} from lehrgaenge l where l.status = 'eingereicht' order by l.eingereicht_am, l.id`);
export const freigabeProtokollieren = (db, f) => db.query(
  `insert into lehrgang_freigaben (lehrgang_id, entscheidung, art, grund, gebuehr_alt_cent, gebuehr_neu_cent, entschieden_von, entschieden_am) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
  [f.lehrgangId, f.entscheidung, f.art, f.grund, f.gebuehrAlt, f.gebuehrNeu, f.von, f.jetzt]);
export const freigabenLesen = (db, id) => viele(db, 'select entscheidung, art, grund, gebuehr_alt_cent, gebuehr_neu_cent, entschieden_von, entschieden_am from lehrgang_freigaben where lehrgang_id = $1 order by entschieden_am, id', [id]);
export const organisatorSetzen = (db, { id, benutzerId }) => db.query('insert into lehrgang_organisatoren (lehrgang_id, benutzer_id) values ($1,$2) on conflict do nothing', [id, benutzerId]);
export const organisatorEntfernen = (db, { id, benutzerId }) => db.query('delete from lehrgang_organisatoren where lehrgang_id = $1 and benutzer_id = $2', [id, benutzerId]);
export const istOrganisator = async (db, { id, benutzerId }) => !!(await eine(db, 'select 1 as x from lehrgang_organisatoren where lehrgang_id = $1 and benutzer_id = $2', [id, benutzerId]));
export const organisatoren = async (db, id) => (await viele(db, 'select benutzer_id from lehrgang_organisatoren where lehrgang_id = $1 order by benutzer_id', [id])).map((r) => r.benutzer_id);

// ---- Anmeldungen ----
const ANMELDUNG = 'a.id, a.lehrgang_id, a.person_id, a.verein_id, a.angemeldet_von, a.angemeldet_am, a.status, a.ergebnis, a.anwesend, a.erteilte_lizenz_id, a.verbindlich_am';
export const anmeldungLesen = (db, { lehrgangId, personId }) => eine(db, `select ${ANMELDUNG} from lehrgang_anmeldungen a where a.lehrgang_id = $1 and a.person_id = $2 for update`, [lehrgangId, personId]);
export const anmeldungNachId = (db, id) => eine(db, `select ${ANMELDUNG} from lehrgang_anmeldungen a where a.id = $1`, [id]);
export const anmeldungAnlegen = (db, a) => eine(db,
  `insert into lehrgang_anmeldungen (lehrgang_id, person_id, verein_id, angemeldet_von, angemeldet_am, status, verbindlich_am) values ($1,$2,$3,$4,$5,$6,$7)
   on conflict (lehrgang_id, person_id) do update set status = excluded.status, verein_id = excluded.verein_id, angemeldet_von = excluded.angemeldet_von, angemeldet_am = excluded.angemeldet_am,
        verbindlich_am = excluded.verbindlich_am, anwesend = null, ergebnis = null
      where lehrgang_anmeldungen.status = 'abgemeldet'
   returning id`,
  [a.lehrgangId, a.personId, a.vereinId, a.von, a.jetzt, a.status, a.verbindlichAm]);
export const anmeldungStatus = (db, { id, status, verbindlichAm = null }) => db.query('update lehrgang_anmeldungen set status = $2, verbindlich_am = coalesce($3, verbindlich_am) where id = $1', [id, status, verbindlichAm]);
export const anwesenheitSetzen = (db, { id, anwesend, ergebnis, von, jetzt }) => db.query(
  `update lehrgang_anmeldungen set anwesend = coalesce($2, anwesend), ergebnis = coalesce($3, ergebnis), bestaetigt_von = case when $3::text is null then bestaetigt_von else $4::uuid end,
     bestaetigt_am = case when $3::text is null then bestaetigt_am else $5::timestamptz end where id = $1`, [id, anwesend, ergebnis, von, jetzt]);
export const lizenzMerken = (db, { id, lizenzId }) => db.query('update lehrgang_anmeldungen set erteilte_lizenz_id = $2 where id = $1', [id, lizenzId]);
export const anmeldungen = (db, { lehrgangId }) => viele(db,
  `select ${ANMELDUNG}, person_kerndaten(a.person_id) as person, person_rang(a.person_id) as rang from lehrgang_anmeldungen a where a.lehrgang_id = $1 order by a.angemeldet_am, a.id`, [lehrgangId]);
export const aktiveAnmeldungen = (db, lehrgangId) => viele(db, `select ${ANMELDUNG} from lehrgang_anmeldungen a where a.lehrgang_id = $1 and a.status = 'angemeldet' order by a.angemeldet_am, a.id`, [lehrgangId]);
export const warteliste = (db, lehrgangId) => viele(db, `select ${ANMELDUNG} from lehrgang_anmeldungen a where a.lehrgang_id = $1 and a.status = 'warteliste' order by a.angemeldet_am, a.id for update`, [lehrgangId]);
export const belegt = async (db, lehrgangId) => (await eine(db, `select count(*)::int as n from lehrgang_anmeldungen where lehrgang_id = $1 and status = 'angemeldet'`, [lehrgangId])).n;
export const anmeldungenVon = (db, personId) => viele(db, `select ${ANMELDUNG} from lehrgang_anmeldungen a where a.person_id = $1 order by a.angemeldet_am`, [personId]);

// ---- Hilfsfunktionen der Datenbank (Daten anderer Module) ----
export const personAlter = async (db, { personId, tag }) => (await eine(db, 'select person_alter_am($1, $2::date) as n', [personId, tag])).n;
export const personRang = async (db, personId) => (await eine(db, 'select person_rang($1) as n', [personId])).n;
export const personKerndaten = async (db, personId) => (await eine(db, 'select person_kerndaten($1) as k', [personId])).k;
export const personBenutzer = async (db, personId) => (await eine(db, 'select person_benutzer($1) as b', [personId])).b;
export const personHeimatverein = async (db, personId) => (await eine(db, 'select person_heimatverein($1) as v', [personId])).v;
export const personImVerband = async (db, { personId, verbandId }) => (await eine(db, 'select person_im_verband($1, $2) as ja', [personId, verbandId])).ja;
export const personHatLizenz = async (db, { personId, lizenzartId, tag, gueltig }) => (await eine(db, 'select person_hat_lizenz($1, $2, $3::date, $4) as ja', [personId, lizenzartId, tag, gueltig])).ja;
export const benutzerHatZugriff = async (db, { benutzerId, personId }) => (await eine(db, 'select benutzer_hat_zugriff($1, $2) as ja', [benutzerId, personId])).ja;

// ---- Nachweise ----
const NACHWEIS = `n.id, n.anmeldung_id, n.person_id, n.lehrgang_id, n.lehrgangstyp_id, n.titel, n.datum_von::text as datum_von, n.datum_bis::text as datum_bis, n.veranstalter, n.lerneinheiten::float as lerneinheiten,
  n.ergebnis, n.erteilte_lizenz, n.ausgestellt_am, n.signatur, n.schluessel_kid, n.pruefcode, n.widerrufen_am, n.widerruf_grund`;
export const nachweisAnlegen = (db, n) => eine(db,
  `insert into lehrgang_nachweise (anmeldung_id, person_id, lehrgang_id, lehrgangstyp_id, titel, datum_von, datum_bis, veranstalter, lerneinheiten, ergebnis, erteilte_lizenz, ausgestellt_am, signatur, schluessel_kid, pruefcode)
   values ($1,$2,$3,$4,$5,$6::date,$7::date,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
  [n.anmeldungId, n.personId, n.lehrgangId, n.typId, n.titel, n.von, n.bis, n.veranstalter, n.lerneinheiten, n.ergebnis, n.lizenz, n.jetzt, n.signatur, n.kid, n.pruefcode]);
export const nachweisLesen = (db, id) => eine(db, `select ${NACHWEIS} from lehrgang_nachweise n where n.id = $1`, [id]);
export const nachweisNachCode = (db, code) => eine(db, `select ${NACHWEIS} from lehrgang_nachweise n where n.pruefcode = $1`, [code]);
export const nachweiseVon = (db, personId) => viele(db, `select ${NACHWEIS} from lehrgang_nachweise n where n.person_id = $1 order by n.datum_von desc, n.id`, [personId]);
export const nachweisWiderrufen = (db, { id, jetzt, grund }) => db.query('update lehrgang_nachweise set widerrufen_am = $2, widerruf_grund = $3 where id = $1 and widerrufen_am is null', [id, jetzt, grund]);
export const wirksamerNachweis = (db, { personId, lehrgangstyp, tag, hoechstensMonateAlt }) => eine(db,
  `select n.id from lehrgang_nachweise n join lehrgangstypen t on t.id = n.lehrgangstyp_id
    where n.person_id = $1 and t.schluessel = $2 and n.widerrufen_am is null and n.ergebnis in ('teilgenommen', 'erfolgreich')
      and ($4::int is null or n.datum_bis >= ($3::date - make_interval(months => $4::int)))
    limit 1`, [personId, lehrgangstyp, tag, hoechstensMonateAlt]);
export const aktiveNachweiseVon = (db, personId) => viele(db, `select ${NACHWEIS} from lehrgang_nachweise n where n.person_id = $1 and n.widerrufen_am is null`, [personId]);

// ---- Zusammenführung zweier Personen ----
export const anmeldungUmhaengen = (db, { id, nach }) => db.query('update lehrgang_anmeldungen set person_id = $2 where id = $1', [id, nach]);
export const anmeldungUebernehmen = (db, { zielId, quelle }) => db.query(
  'update lehrgang_anmeldungen set status = $2, ergebnis = $3, anwesend = $4, angemeldet_am = $5, verbindlich_am = $6, erteilte_lizenz_id = $7, angemeldet_von = $8 where id = $1',
  [zielId, quelle.status, quelle.ergebnis, quelle.anwesend, quelle.angemeldet_am, quelle.verbindlich_am, quelle.erteilte_lizenz_id, quelle.angemeldet_von]);
