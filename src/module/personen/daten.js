const eine = async (db, sql, p) => (await db.query(sql, p)).rows[0];

export const personAnlegen = (db, p) => eine(db,
  `insert into personen (vorname, nachname, geburtsdatum, geschlecht, nationalitaet, strasse, plz, ort, land, email, telefon,
                         heimatverein_id, judopass_hinweis, geaendert_von)
   values ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9,'DE'),$10,$11,$12,$13,$14) returning id`,
  [p.vorname, p.nachname, p.geburtsdatum, p.geschlecht, p.nationalitaet, p.strasse, p.plz, p.ort, p.land, p.email, p.telefon,
    p.vereinId, p.judopassId, p.von]);

/** Vergibt die nächste Mitgliedsnummer. Dieselbe Sperre wie der /v1-Import, damit beide Wege nicht dieselbe Nummer ziehen. */
export async function mitgliedschaftAnlegen(db, { personId, vereinId, vorname, nachname, eintritt, von }) {
  await db.query('select pg_advisory_xact_lock(hashtext($1))', [`import:${vereinId}`]);
  return eine(db,
    `insert into mitglieder (person_id, verein_id, mitgliedsnr, vorname, nachname, eintritt, geaendert_von)
     select $1::uuid, $2::uuid, coalesce(max(mitgliedsnr), 0) + 1, $3, $4, $5::date, $6::uuid from mitglieder where verein_id = $2
     returning id, mitgliedsnr, status, eintritt`, [personId, vereinId, vorname, nachname, eintritt, von]);
}

export const aufgabeAnlegen = (db, { art, verbandId, personId, jetzt, von }) => db.query(
  'insert into aufgaben (art, verband_id, person_id, erstellt_am, erstellt_von) values ($1,$2,$3,$4,$5)', [art, verbandId, personId, jetzt, von]);

const PERSON = `id, vorname, nachname, geburtsdatum, geschlecht, nationalitaet, strasse, plz, ort, land, email, telefon, heimatverein_id, benutzer_id, email_gesetzt_von, zugriffe_abgefragt_am, konto_unbestaetigt_seit, konto_vergeben_durch, zusammengefuehrt_in, aenderungs_nr`;
export const personLesen = (db, id) => eine(db, `select ${PERSON} from personen where id = $1 and geloescht_am is null`, [id]);
export const personSperren = (db, id) => eine(db, `select ${PERSON} from personen where id = $1 and geloescht_am is null for no key update`, [id]);
export const mitgliedschaften = async (db, personId) => (await db.query(
  `select id, verein_id, mitgliedsnr, status, eintritt, austritt, aenderungs_nr from mitglieder where person_id = $1 and geloescht_am is null order by erstellt_am, id`, [personId])).rows;
export const kontaktAendern = (db, p) => eine(db,
  `update personen set strasse = $2, plz = $3, ort = $4, land = $5, email = $6, telefon = $7, geaendert_von = $8 where id = $1 returning ${PERSON}`,
  [p.id, p.strasse, p.plz, p.ort, p.land, p.email, p.telefon, p.von]);

// ---- Zugriffe ----
const ZUGRIFF = 'id, person_id, benutzer_id, art, umfang, erteilt_von, erteilt_am, freigeschaltet_bis, nachweis_id, ruht_seit, widerrufen_am';
export const zugriffFuer = (db, { personId, benutzerId }) => eine(db,
  `select ${ZUGRIFF} from personen_zugriffe where person_id = $1 and benutzer_id = $2 and widerrufen_am is null`, [personId, benutzerId]);
export const zugriffeVon = async (db, personId) => (await db.query(
  `select ${ZUGRIFF} from personen_zugriffe where person_id = $1 and widerrufen_am is null order by erteilt_am, id`, [personId])).rows;
/** Benutzer, denen einer der Genannten je einen Zugriff auf die Person erteilt hat. */
export const zugriffeErteiltDurch = async (db, { personId, durch }) => (await db.query(
  'select distinct benutzer_id from personen_zugriffe where person_id = $1 and erteilt_von = any($2::uuid[])', [personId, durch])).rows.map((r) => r.benutzer_id);
export const zugriffSperren = (db, { id, personId }) => eine(db,
  `select ${ZUGRIFF} from personen_zugriffe where id = $1 and person_id = $2 and widerrufen_am is null for update`, [id, personId]);
export const zugriffAnlegen = (db, z) => eine(db,
  `insert into personen_zugriffe (person_id, benutzer_id, art, umfang, freigeschaltet_bis, erteilt_von, erteilt_am, nachweis_id) values ($1,$2,$3,$4,$5,$6,$7,$8) returning ${ZUGRIFF}`,
  [z.personId, z.benutzerId, z.art, z.umfang, z.bis, z.von, z.jetzt, z.nachweisId]);
export const zugriffBeenden = (db, { id, von, jetzt }) => eine(db,
  `update personen_zugriffe set widerrufen_am = $3, widerrufen_von = $2 where id = $1 returning ${ZUGRIFF}`, [id, von, jetzt]);
export const personenFuerBenutzer = async (db, benutzerId) => (await db.query(
  `select ${PERSON} from personen where benutzer_id = $1
      or id in (select person_id from personen_zugriffe where benutzer_id = $1 and widerrufen_am is null) order by lower(nachname), lower(vorname), id`, [benutzerId])).rows;

// ---- Dokumente ----
const DOKUMENT = 'id, art, dateiname, mime_typ, groesse, erstellt_am, geaendert_am';
export const dokumenteVon = async (db, personId) => (await db.query(
  `select ${DOKUMENT} from dokumente where person_id = $1 and geloescht_am is null order by erstellt_am, id`, [personId])).rows;
export const dokumentInhalt = (db, { id, personId }) => eine(db,
  'select art, dateiname, mime_typ, inhalt from dokumente where id = $1 and person_id = $2 and geloescht_am is null', [id, personId]);
export const dokumentAnlegen = (db, d) => eine(db,
  `insert into dokumente (person_id, verein_id, art, dateiname, mime_typ, groesse, inhalt, geaendert_von) values ($1,$2,$3,$4,$5,$6,$7,$8) returning ${DOKUMENT}`,
  [d.personId, d.vereinId, d.art, d.name, d.mime, d.inhalt.length, d.inhalt, d.von]);
export const passfotoErsetzen = (db, d) => eine(db,
  `update dokumente set dateiname = $2, mime_typ = $3, groesse = $4, inhalt = $5, geaendert_von = $6
    where person_id = $1 and art = 'passfoto' and geloescht_am is null returning ${DOKUMENT}`, [d.personId, d.name, d.mime, d.inhalt.length, d.inhalt, d.von]);
export const nachweisBestaetigen = (db, d) => eine(db,
  `update dokumente set bestaetigt_am = coalesce(bestaetigt_am, $3), bestaetigt_von = coalesce(bestaetigt_von, $4)
    where id = $1 and person_id = $2 and art = 'vormundschaftsnachweis' and geloescht_am is null returning ${DOKUMENT}, bestaetigt_am`, [d.id, d.personId, d.jetzt, d.von]);

// ---- Konto und Volljährigkeit ----
export const personZuKonto = (db, benutzerId) => eine(db, `select ${PERSON} from personen where benutzer_id = $1 order by id limit 1`, [benutzerId]);
export const ruhensKandidaten = async (db, tag) => (await db.query(
  `select z.id, z.art, z.freigeschaltet_bis, p.geburtsdatum from personen_zugriffe z join personen p on p.id = z.person_id
    where z.widerrufen_am is null and z.ruht_seit is null and z.art <> 'vormund' and p.geburtsdatum <= $1::date - interval '18 years'
      and (z.freigeschaltet_bis is null or z.freigeschaltet_bis < $1::date) order by z.id for update of z`, [tag])).rows;
export const zugriffRuht = (db, { id, jetzt }) => eine(db, `update personen_zugriffe set ruht_seit = $2 where id = $1 returning ${ZUGRIFF}`, [id, jetzt]);
export const zugriffFreischalten = (db, { id, bis }) => eine(db,
  `update personen_zugriffe set freigeschaltet_bis = $2, ruht_seit = null where id = $1 returning ${ZUGRIFF}`, [id, bis]);
export const abfrageMerken = (db, { id, tag }) => db.query('update personen set zugriffe_abgefragt_am = $2 where id = $1', [id, tag]);

// ---- Mitgliedschaftsantrag ----
export const personZuPass = async (db, { nummer, nachname, geburtsdatum }) => (await eine(db, 'select person_zu_pass($1, $2, $3::date) as id', [nummer, nachname, geburtsdatum])).id;
/** Sperrt je Verein und Benutzer (immer in dieser Reihenfolge), damit parallele Versuche die Grenze nicht überholen. */
export async function fehlversucheSperren(db, vereinId, benutzerId) {
  await db.query('select pg_advisory_xact_lock(hashtextextended($1::text, 2))', [vereinId]);
  await db.query('select pg_advisory_xact_lock(hashtextextended($1::text, 3))', [benutzerId]);
}
export const fehlversuche = (db, { vereinId, benutzerId, seit }) => eine(db,
  `select count(*) filter (where verein_id = $1)::int as verein, count(*) filter (where benutzer_id = $2)::int as benutzer
     from antrag_fehlversuche where zeitpunkt > $3 and (verein_id = $1 or benutzer_id = $2)`, [vereinId, benutzerId, seit]);
export const fehlversuchMerken = (db, { vereinId, benutzerId, jetzt }) => db.query(
  'insert into antrag_fehlversuche (verein_id, benutzer_id, zeitpunkt) values ($1,$2,$3)', [vereinId, benutzerId, jetzt]);
/** Auch gelöschte und ausgetretene: je Person und Verein gibt es nur eine Zeile. */
export const mitgliedschaftIn = (db, { personId, vereinId }) => eine(db,
  'select id, status, geloescht_am from mitglieder where person_id = $1 and verein_id = $2 for update', [personId, vereinId]);
export const mitgliedschaftReaktivieren = (db, { id, eintritt, von }) => eine(db,
  `update mitglieder set status = 'aktiv', austritt = null, kuendigung_am = null, geloescht_am = null, eintritt = coalesce($2::date, eintritt), geaendert_von = $3
    where id = $1 returning id, mitgliedsnr, status, eintritt`, [id, eintritt, von]);

const ANTRAG = `id, verein_id, person_id, vorname, nachname, geburtsdatum, judopass_nr, angaben, gestellt_von, erfasst_von, status, grund, erstellt_am, entschieden_am, erinnert_am, aenderungs_nr`;
export const antragAnlegen = (db, a) => eine(db,
  `insert into mitgliedschaftsantraege (verein_id, person_id, vorname, nachname, geburtsdatum, judopass_nr, angaben, gestellt_von, erfasst_von, erstellt_am, geaendert_von)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning ${ANTRAG}`,
  [a.vereinId, a.personId, a.vorname, a.nachname, a.geburtsdatum, a.judopassNr, a.angaben ?? null, a.gestelltVon ?? null, a.erfasstVon ?? null, a.jetzt, a.von]);
export const antragSperren = (db, id) => eine(db, `select ${ANTRAG} from mitgliedschaftsantraege where id = $1 for update`, [id]);
export const antragLesen = (db, { id, vereinId }) => eine(db, `select ${ANTRAG} from mitgliedschaftsantraege where id = $1 and verein_id = $2`, [id, vereinId]);
export const antraegeVon = async (db, { vereinId, status }) => (await db.query(
  `select ${ANTRAG} from mitgliedschaftsantraege where verein_id = $1 and ($2::text is null or status = $2) order by erstellt_am, id`, [vereinId, status])).rows;
export const antraegeFuer = async (db, { benutzerId, personIds }) => (await db.query(
  `select ${ANTRAG} from mitgliedschaftsantraege where gestellt_von = $1 or person_id = any($2::uuid[]) order by erstellt_am desc, id`, [benutzerId, personIds])).rows;
export const offeneAntraege = async (db) => (await db.query(`select id, verein_id from mitgliedschaftsantraege where status = 'offen' order by erstellt_am, id`)).rows;
export const antragEntscheiden = (db, a) => eine(db,
  `update mitgliedschaftsantraege set status = $2, person_id = $3, grund = $4, entschieden_von = $5, entschieden_am = $6, geaendert_von = $5, angaben = null, judopass_nr = null
    where id = $1 returning ${ANTRAG}`, [a.id, a.status, a.personId, a.grund ?? null, a.von, a.jetzt]);
export const antragErinnert = (db, { id, jetzt }) => db.query('update mitgliedschaftsantraege set erinnert_am = $2 where id = $1', [id, jetzt]);

// ---- Austritt ----
/** Je Verein nacheinander: zwei Admins können nicht gleichzeitig als jeweils vorletzter austreten. */
export const austrittImVereinSperren = (db, vereinId) => db.query('select pg_advisory_xact_lock(hashtextextended($1::text, 4))', [vereinId]);
const MITGLIED = 'id, person_id, verein_id, mitgliedsnr, status, eintritt, austritt, kuendigung_am, aenderungs_nr';
export const mitgliedSperren = (db, { id, vereinId }) => eine(db,
  `select ${MITGLIED} from mitglieder where id = $1 and verein_id = $2 and geloescht_am is null and anonymisiert_am is null for update`, [id, vereinId]);
export const austrittSetzen = (db, { id, austritt, kuendigung, von }) => eine(db,
  `update mitglieder set austritt = $2, kuendigung_am = $3, geaendert_von = $4 where id = $1 returning ${MITGLIED}`, [id, austritt, kuendigung, von]);
export const austrittVollziehen = (db, { id, von }) => eine(db,
  `update mitglieder set status = 'ausgetreten', geaendert_von = coalesce($2, geaendert_von) where id = $1 returning ${MITGLIED}`, [id, von]);
export const faelligeAustritte = async (db, tag) => (await db.query(
  `select id, verein_id from mitglieder where status <> 'ausgetreten' and austritt <= $1::date and geloescht_am is null and anonymisiert_am is null order by austritt, id`, [tag])).rows;

// ---- Gruppen ----
const GRUPPE = 'id, verein_id, name, trainingszeiten, sortierung, aenderungs_nr';
export const gruppenVon = async (db, vereinId) => (await db.query(
  `select ${GRUPPE} from gruppen where verein_id = $1 and geloescht_am is null order by sortierung, lower(name), id`, [vereinId])).rows;
export const gruppeLesen = (db, { id, vereinId }) => eine(db, `select ${GRUPPE} from gruppen where id = $1 and verein_id = $2 and geloescht_am is null`, [id, vereinId]);
export const gruppeSperren = (db, { id, vereinId }) => eine(db, `select ${GRUPPE} from gruppen where id = $1 and verein_id = $2 and geloescht_am is null for update`, [id, vereinId]);
export const gruppeAnlegen = (db, g) => eine(db,
  `insert into gruppen (verein_id, name, trainingszeiten, sortierung, geaendert_von) values ($1,$2,$3,$4,$5) returning ${GRUPPE}`, [g.vereinId, g.name, g.trainingszeiten, g.sortierung, g.von]);
export const gruppeAendern = (db, g) => eine(db,
  `update gruppen set name = $2, trainingszeiten = $3, sortierung = $4, geaendert_von = $5 where id = $1 returning ${GRUPPE}`, [g.id, g.name, g.trainingszeiten, g.sortierung, g.von]);
export const gruppeLoeschen = (db, { id, jetzt, von }) => db.query('update gruppen set geloescht_am = $2, geaendert_von = $3 where id = $1', [id, jetzt, von]);
export const gruppeLeeren = (db, { id, jetzt, von }) => db.query(
  'update mitglied_gruppen set geloescht_am = $2, geaendert_von = $3 where gruppe_id = $1 and geloescht_am is null', [id, jetzt, von]);
export const gruppenMitglieder = async (db, { id, vereinId }) => (await db.query(
  `select m.id, m.person_id, m.mitgliedsnr, m.vorname, m.nachname, m.status from mitglied_gruppen g join mitglieder m on m.id = g.mitglied_id
    where g.gruppe_id = $1 and g.verein_id = $2 and g.geloescht_am is null and m.geloescht_am is null order by lower(m.nachname), lower(m.vorname), m.id`, [id, vereinId])).rows;
/** Unveränderte Zuordnungen bleiben unberührt, damit der Abgleich sie nicht erneut liefert. */
export const gruppeEintragen = (db, g) => db.query(
  `insert into mitglied_gruppen (verein_id, mitglied_id, gruppe_id, geaendert_von) values ($1,$2,$3,$4)
   on conflict (mitglied_id, gruppe_id) do update set geloescht_am = null, geaendert_von = excluded.geaendert_von where mitglied_gruppen.geloescht_am is not null`,
  [g.vereinId, g.mitgliedId, g.id, g.von]);
export const gruppeAustragen = async (db, { id, mitgliedId, jetzt, von }) => (await db.query(
  'update mitglied_gruppen set geloescht_am = $3, geaendert_von = $4 where gruppe_id = $1 and mitglied_id = $2 and geloescht_am is null', [id, mitgliedId, jetzt, von])).rowCount === 1;
export const gruppenAustragen = (db, { mitgliedId, jetzt, von }) => db.query(
  'update mitglied_gruppen set geloescht_am = $2, geaendert_von = coalesce($3, geaendert_von) where mitglied_id = $1 and geloescht_am is null', [mitgliedId, jetzt, von]);

/** Aktive Mitglieder eines Vereins mit den Personendaten für die Turniermeldung. */
export const wettkaempferDesVereins = async (db, vereinId) => (await db.query(
  `select m.id as mitglied_id, m.person_id, m.mitgliedsnr, p.vorname, p.nachname, p.geburtsdatum::text as geburtsdatum, p.geschlecht, p.nationalitaet
     from mitglieder m join personen p on p.id = m.person_id and p.geloescht_am is null
    where m.verein_id = $1 and m.status = 'aktiv' and m.geloescht_am is null and m.anonymisiert_am is null
    order by lower(p.nachname), lower(p.vorname), m.id`, [vereinId])).rows;

// ---- Vereinswechsel ----
const VEREINSWECHSEL_SPALTEN = `id, person_id, von_verein_id, von_mitgliedschaft, nach_verein_id, nach_mitgliedschaft, art, status, wirksam_ab::text as wirksam_ab, reaktivieren, grund,
  gesendet_im_kontext, gesendet_von, erstellt_am, entschieden_am, aenderungs_nr`;
const MIT_PERSON = `select t.id, t.person_id, t.von_verein_id, t.von_mitgliedschaft, t.nach_verein_id, t.nach_mitgliedschaft, t.art, t.status, t.wirksam_ab::text as wirksam_ab, t.reaktivieren, t.grund,
  t.gesendet_im_kontext, t.erstellt_am, t.entschieden_am, t.aenderungs_nr, p.vorname, p.nachname, p.geburtsdatum::text as geburtsdatum from vereinswechsel t join personen p on p.id = t.person_id`;
export const vereinswechselAnlegen = (db, t) => eine(db,
  `insert into vereinswechsel (person_id, von_verein_id, von_mitgliedschaft, nach_verein_id, nach_mitgliedschaft, art, wirksam_ab, gesendet_von, gesendet_im_kontext, erstellt_am, geaendert_von)
   values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$8) returning ${VEREINSWECHSEL_SPALTEN}`,
  [t.personId, t.vonVereinId, t.vonMitgliedschaft, t.nachVereinId, t.nachMitgliedschaft, t.art, t.wirksamAb, t.von, t.kontext, t.jetzt]);
export const vereinswechselSperren = (db, id) => eine(db, `select ${VEREINSWECHSEL_SPALTEN} from vereinswechsel where id = $1 for update`, [id]);
export const vereinswechselMitPerson = (db, id) => eine(db, `${MIT_PERSON} where t.id = $1`, [id]);
export const vereinswechselVon = async (db, { vereinId, richtung, status }) => (await db.query(
  `${MIT_PERSON} where ${richtung === 'eingehend' ? 't.nach_verein_id' : 't.von_verein_id'} = $1 and ($2::text is null or t.status = $2) order by t.erstellt_am desc, t.id`, [vereinId, status])).rows;
/** Für Story 3.11: Zusammenführen ist gesperrt, solange die Person einen offenen Vereinswechsel hat. */
export const offenerVereinswechsel = (db, personId) => eine(db, `select ${VEREINSWECHSEL_SPALTEN} from vereinswechsel where person_id = $1 and status in ('gesendet', 'angenommen')`, [personId]);
export const vereinswechselEntscheiden = (db, t) => eine(db,
  `update vereinswechsel set status = $2, grund = coalesce($3, grund), reaktivieren = coalesce($4, reaktivieren), entschieden_von = coalesce($5, entschieden_von),
          entschieden_am = $6, geaendert_von = coalesce($5, geaendert_von) where id = $1 returning ${VEREINSWECHSEL_SPALTEN}`,
  [t.id, t.status, t.grund ?? null, t.reaktivieren ?? null, t.von, t.jetzt]);
export const faelligeVereinswechsel = async (db, tag) => (await db.query(
  `select id from vereinswechsel where status = 'angenommen' and wirksam_ab <= $1::date order by wirksam_ab, id`, [tag])).rows;
export const mitgliedLesen = (db, { id, personId }) => eine(db,
  `select ${MITGLIED} from mitglieder where id = $1 and person_id = $2 and geloescht_am is null and anonymisiert_am is null for update`, [id, personId]);
export const heimatSetzen = (db, { personId, vereinId, von }) => db.query('update personen set heimatverein_id = $2, geaendert_von = coalesce($3, geaendert_von) where id = $1', [personId, vereinId, von]);
export const austrittBeiVereinswechsel = (db, { id, tag, von }) => eine(db,
  `update mitglieder set austritt = least(coalesce(austritt, $2::date), $2::date), geaendert_von = coalesce($3, geaendert_von) where id = $1 returning ${MITGLIED}`, [id, tag, von]);

// ---- Personensuche des Landesverbands und Aufgaben ----
const wildcardFrei = (s) => s.replace(/[\\%_]/g, '\\$&');
/**
 * Höchstens `limit` Personen. Mit Judopass-ID gilt kein Gebiet (nur die Treffer der ID); sonst nur Personen mit Mitgliedschaft in `vereine`.
 * Status und Zeitraum beziehen sich auf eine solche Mitgliedschaft im Gebiet. Ohne Kontaktdaten.
 */
export async function personenSuchen(db, f) {
  const p = []; const w = ['pe.zusammengefuehrt_in is null', 'pe.geloescht_am is null']; const arg = (v) => { p.push(v); return `$${p.length}`; };
  const gebiet = arg(f.vereine);
  if (f.judopassId) w.push(`pe.id in (select personen_zu_judopass(${arg(f.judopassId)}))`);
  if (f.nachname) w.push(`lower(pe.nachname) like lower(${arg(`${wildcardFrei(f.nachname)}%`)}) escape '\\'`);
  if (f.vorname) w.push(`lower(pe.vorname) like lower(${arg(`${wildcardFrei(f.vorname)}%`)}) escape '\\'`);
  if (f.geburtsdatum) w.push(`pe.geburtsdatum = ${arg(f.geburtsdatum)}::date`);
  const m = ['m.person_id = pe.id', `m.verein_id = any(${gebiet}::uuid[])`, 'm.geloescht_am is null', 'm.anonymisiert_am is null'];
  if (f.vereinId) m.push(`m.verein_id = ${arg(f.vereinId)}::uuid`);
  if (f.status === 'aktiv') m.push(`m.status = 'aktiv'`);
  if (f.status === 'ausgetreten') m.push(`m.status = 'ausgetreten'`);
  if (f.zeitraumBis) m.push(`(m.eintritt is null or m.eintritt <= ${arg(f.zeitraumBis)}::date)`);
  if (f.zeitraumVon) m.push(`(m.austritt is null or m.austritt >= ${arg(f.zeitraumVon)}::date)`);
  const imGebiet = `exists (select 1 from mitglieder m where m.person_id = pe.id and m.verein_id = any(${gebiet}::uuid[]) and m.geloescht_am is null and m.anonymisiert_am is null)`;
  // Mit ID dürfen Treffer außerhalb liegen, solange kein Vereins-, Status- oder Zeitraumfilter ein Mitglied im Gebiet verlangt
  const mitMitgliedschaft = !f.judopassId || f.vereinId || f.status || f.zeitraumVon || f.zeitraumBis;
  if (mitMitgliedschaft) w.push(`exists (select 1 from mitglieder m where ${m.join(' and ')})`);
  return (await db.query(
    `select pe.id, pe.vorname, pe.nachname, pe.geburtsdatum::text as geburtsdatum, pe.heimatverein_id, ${imGebiet} as im_gebiet
       from personen pe where ${w.join(' and ')} order by lower(pe.nachname), lower(pe.vorname), pe.id limit ${arg(f.limit)}`, p)).rows;
}
export const suchenProtokollieren = (db, s) => db.query(
  'insert into personensuchen (benutzer_id, verband_id, zeitpunkt, kriterien, treffer) values ($1,$2,$3,$4,$5)', [s.benutzerId, s.verbandId, s.jetzt, s.kriterien, s.treffer]);

const AUFGABE = 'a.id, a.art, a.status, a.erstellt_am, a.erledigt_am, a.person_id, pe.vorname, pe.nachname, pe.geburtsdatum::text as geburtsdatum, pe.heimatverein_id, pe.judopass_hinweis';
export const aufgabenVon = async (db, { verbandIds, status }) => (await db.query(
  `select ${AUFGABE} from aufgaben a join personen pe on pe.id = a.person_id where a.verband_id = any($1::uuid[]) and ($2::text is null or a.status = $2) order by a.erstellt_am, a.id`, [verbandIds, status])).rows;
export const aufgabeSperren = (db, id) => eine(db, 'select id, verband_id, status from aufgaben where id = $1 for update', [id]);
export const aufgabeMitPerson = (db, id) => eine(db, `select ${AUFGABE} from aufgaben a join personen pe on pe.id = a.person_id where a.id = $1`, [id]);
export const aufgabeErledigen = (db, { id, von, jetzt }) => db.query(`update aufgaben set status = 'erledigt', erledigt_am = $3, erledigt_von = $2 where id = $1`, [id, von, jetzt]);

// ---- Zusammenführen ----
const ZPERSON = `id, vorname, nachname, geburtsdatum, geschlecht, nationalitaet, strasse, plz, ort, land, email, telefon, heimatverein_id, benutzer_id,
  erstellt_am, zusammengefuehrt_in, konto_unbestaetigt_seit, konto_vergeben_durch, aenderungs_nr`;
/** Sperrt beide Zeilen in fester Reihenfolge; fehlende fehlen im Ergebnis. */
export const personenSperrenZusammen = async (db, ids) => (await db.query(
  `select ${ZPERSON} from personen where id = any($1::uuid[]) and geloescht_am is null order by id for no key update`, [ids])).rows;
export const mitgliedschaftenAlle = async (db, personId) => (await db.query(
  'select id, verein_id, mitgliedsnr, status, geloescht_am from mitglieder where person_id = $1 order by erstellt_am, id', [personId])).rows;
export const passfotoVon = (db, personId) => eine(db, `select id from dokumente where person_id = $1 and art = 'passfoto' and geloescht_am is null`, [personId]);
export const zugriffeAktivAnzahl = async (db, personId) => (await eine(db, 'select count(*)::int n from personen_zugriffe where person_id = $1 and widerrufen_am is null', [personId])).n;
export const offeneAntraegeAnzahl = async (db, personId) => (await eine(db, `select count(*)::int n from mitgliedschaftsantraege where person_id = $1 and status = 'offen'`, [personId])).n;

export const personStammSetzen = (db, p) => db.query(
  `update personen set vorname = $2, nachname = $3, geburtsdatum = $4, geschlecht = $5, nationalitaet = $6, strasse = $7, plz = $8, ort = $9, email = $10, telefon = $11, geaendert_von = $12
    where id = $1`, [p.id, p.vorname, p.nachname, p.geburtsdatum, p.geschlecht, p.nationalitaet, p.strasse, p.plz, p.ort, p.email, p.telefon, p.von]);
/** Das Konto der Dublette geht an die führende Person; die Verknüpfung der Dublette endet (ein Konto, eine Person). */
export async function kontoUmhaengen(db, { von, nach, benutzerId, unbestaetigtSeit, vergebenDurch, vonBenutzer }) {
  await db.query('update personen set benutzer_id = null, konto_unbestaetigt_seit = null, konto_vergeben_durch = $2, geaendert_von = $3 where id = $1', [von, '{}', vonBenutzer]);
  await db.query('update personen set benutzer_id = $2, konto_unbestaetigt_seit = $3, konto_vergeben_durch = $4, geaendert_von = $5 where id = $1', [nach, benutzerId, unbestaetigtSeit, vergebenDurch, vonBenutzer]);
}
export const passfotoLoeschen = (db, { personId, jetzt, von }) => db.query(
  `update dokumente set geloescht_am = $2, geaendert_von = $3 where person_id = $1 and art = 'passfoto' and geloescht_am is null`, [personId, jetzt, von]);
export const dokumenteUmhaengen = (db, { von, nach, vonBenutzer }) => db.query('update dokumente set person_id = $2, geaendert_von = $3 where person_id = $1', [von, nach, vonBenutzer]);
/** Zugriffe, die die führende Person schon hat oder die ihr eigenes Konto betreffen, enden; die übrigen wandern. Beendete bleiben als Historie an der Dublette. */
export async function zugriffeUmhaengen(db, { von, nach, jetzt, vonBenutzer }) {
  await db.query(
    `update personen_zugriffe z set widerrufen_am = $3, widerrufen_von = $4
      where z.person_id = $1 and z.widerrufen_am is null
        and (z.benutzer_id = (select benutzer_id from personen where id = $2)
          or z.benutzer_id in (select benutzer_id from personen_zugriffe where person_id = $2 and widerrufen_am is null))`, [von, nach, jetzt, vonBenutzer]);
  return (await db.query('update personen_zugriffe set person_id = $2 where person_id = $1 and widerrufen_am is null', [von, nach])).rowCount;
}
export const mitgliedschaftenUmhaengen = async (db, { von, nach, vonBenutzer }) => (await db.query(
  'update mitglieder set person_id = $2, geaendert_von = $3 where person_id = $1', [von, nach, vonBenutzer])).rowCount;
/** Offene Anträge, die bei der führenden Person schon einen im selben Verein haben, entfallen; alle Anträge zeigen danach auf die führende Person. */
export async function antraegeUmhaengen(db, { von, nach, jetzt, vonBenutzer }) {
  await db.query(
    `update mitgliedschaftsantraege a set status = 'zurueckgezogen', grund = 'Zusammengeführt', entschieden_am = $3, geaendert_von = $4
      where a.person_id = $1 and a.status = 'offen' and exists (select 1 from mitgliedschaftsantraege n where n.person_id = $2 and n.verein_id = a.verein_id and n.status = 'offen')`,
    [von, nach, jetzt, vonBenutzer]);
  await db.query('update mitgliedschaftsantraege set person_id = $2, geaendert_von = $3 where person_id = $1', [von, nach, vonBenutzer]);
}
export const heimatSetzenOhnePruefung = (db, { id, vereinId, von }) => db.query('update personen set heimatverein_id = $2, geaendert_von = $3 where id = $1', [id, vereinId, von]);
export const verweisSetzen = (db, { id, fuehrend, jetzt, von }) => db.query(
  'update personen set heimatverein_id = null, zusammengefuehrt_in = $2, zusammengefuehrt_am = $3, geaendert_von = $4 where id = $1', [id, fuehrend, jetzt, von]);
/** Aufgaben „Person zusammenführen“ zu einer der beiden Personen sind damit erledigt. */
export const aufgabenErledigtDurchZusammenfuehren = (db, { personIds, verbandId, jetzt, von }) => db.query(
  `update aufgaben set status = 'erledigt', erledigt_am = $3, erledigt_von = $4 where person_id = any($1::uuid[]) and verband_id = $2 and status = 'offen' and art = 'person_zusammenfuehren'`,
  [personIds, verbandId, jetzt, von]);
/** Ketten gibt es nicht: wer auf die jetzt zusammengeführte Person verwies, verweist auf deren Ziel. */
export const verweiseUmschreiben = (db, { von, nach }) => db.query('update personen set zusammengefuehrt_in = $2 where zusammengefuehrt_in = $1', [von, nach]);

// ---- Leere Personen löschen ----
/** Gründe, aus denen die Person nicht leer ist (Datenbankfunktion person_daten); leer = löschbar. */
export const personDaten = async (db, id) => (await eine(db, 'select person_daten($1) as d', [id])).d;
export const mitgliedschaftenVon = async (db, personId) => (await db.query('select id, verein_id from mitglieder where person_id = $1', [personId])).rows;
/** Soft Delete: Person, ihre Mitgliedschaften und Gruppenzuordnungen; Aufgaben zu ihr sind erledigt. */
export async function personLoeschen(db, { id, jetzt, von, verbandId }) {
  await db.query('update personen set geloescht_am = $2, geaendert_von = $3 where id = $1', [id, jetzt, von]);
  await db.query('update mitglied_gruppen set geloescht_am = $2, geaendert_von = $3 where geloescht_am is null and mitglied_id in (select id from mitglieder where person_id = $1)', [id, jetzt, von]);
  await db.query('update mitglieder set geloescht_am = coalesce(geloescht_am, $2), geaendert_von = $3 where person_id = $1', [id, jetzt, von]);
  await db.query(`update aufgaben set status = 'erledigt', erledigt_am = $3, erledigt_von = $4 where person_id = $1 and verband_id is not distinct from $2 and status = 'offen'`, [id, verbandId, jetzt, von]);
}

// ---- Vereinsauflösung ----
export const personenAufgeloesterVereine = async (db, { vereine, limit }) => (await db.query(
  `select id, vorname, nachname, geburtsdatum, heimatverein_id from personen
    where heimatverein_id = any($1::uuid[]) and zusammengefuehrt_in is null and geloescht_am is null
    order by heimatverein_id, lower(nachname), lower(vorname), id limit $2`, [vereine, limit])).rows;

// ---- DSGVO-Auskunft: alles, auch Gelöschtes und Beendetes ----
export const auskunftMitgliedschaften = async (db, personId) => (await db.query(
  `select m.id, m.verein_id, m.mitgliedsnr, m.status, m.eintritt, m.austritt, m.kuendigung_am, m.geloescht_am, m.erstellt_am,
          coalesce((select jsonb_agg(jsonb_build_object('gruppe_id', g.id, 'name', g.name, 'geloescht_am', mg.geloescht_am) order by g.name)
                      from mitglied_gruppen mg join gruppen g on g.id = mg.gruppe_id where mg.mitglied_id = m.id), '[]'::jsonb) as gruppen
     from mitglieder m where m.person_id = $1 order by m.erstellt_am, m.id`, [personId])).rows;
export const auskunftDokumente = async (db, personId) => (await db.query(
  `select id, art, dateiname, mime_typ, groesse, erstellt_am, geloescht_am from dokumente where person_id = $1 order by erstellt_am, id`, [personId])).rows;
export const auskunftZugriffe = async (db, personId) => (await db.query(
  `select ${ZUGRIFF} from personen_zugriffe where person_id = $1 order by erteilt_am, id`, [personId])).rows;
export const auskunftAntraege = async (db, personId) => (await db.query(
  `select ${ANTRAG} from mitgliedschaftsantraege where person_id = $1 order by erstellt_am, id`, [personId])).rows;
export const auskunftVereinswechsel = async (db, personId) => (await db.query(
  `select id, von_verein_id, nach_verein_id, art, status, wirksam_ab::text as wirksam_ab, grund, erstellt_am from vereinswechsel where person_id = $1 order by erstellt_am, id`, [personId])).rows;
export const auskunftAltdaten = async (db, personId) => (await eine(db, 'select person_auskunft_altdaten($1) as d', [personId])).d;
export const auskunftStamm = (db, personId) => eine(db,
  `select id, vorname, nachname, geburtsdatum, geschlecht, nationalitaet, strasse, plz, ort, land, email, telefon, heimatverein_id, judopass_hinweis, benutzer_id is not null as hat_konto,
          erstellt_am, geaendert_am, zusammengefuehrt_in from personen where id = $1`, [personId]);

// ---- Abgleich /v2 (Story 7.2): Änderungen seit einer Transaktionsnummer ----
const X = (spalte) => `${spalte}::text::bigint`;
const IM_BEREICH = 'm.verein_id = any($1::uuid[]) and m.anonymisiert_am is null';
/** Personen mit Mitgliedschaft in den Vereinen der App und Verweise zusammengeführter Personen auf solche Personen. */
export const abgleichPersonen = async (db, { vereine, von, bis, limit, geburtsdatum }) => (await db.query(
  `select pe.id, pe.vorname, pe.nachname, ${geburtsdatum ? 'pe.geburtsdatum,' : ''} pe.zusammengefuehrt_in, pe.geloescht_am,
          not exists (select 1 from mitglieder m where m.person_id = coalesce(pe.zusammengefuehrt_in, pe.id) and ${IM_BEREICH} and m.status <> 'ausgetreten') as nur_ausgetreten,
          ${X('pe.aenderungs_xid')} as _x
     from personen pe
    where (exists (select 1 from mitglieder m where m.person_id = pe.id and ${IM_BEREICH})
        or exists (select 1 from mitglieder m where m.person_id = pe.zusammengefuehrt_in and ${IM_BEREICH}))
      and ${X('pe.aenderungs_xid')} >= $2::bigint and ${X('pe.aenderungs_xid')} <= $3::bigint order by _x${limit ? ` limit ${limit}` : ''}`, [vereine, von, bis])).rows;
export const abgleichMitgliedschaften = async (db, { vereine, von, bis, limit, email = false }) => (await db.query(
  `select m.id, m.person_id, m.verein_id, m.mitgliedsnr, m.djb_id, ${email ? 'm.email,' : ''} m.status, m.eintritt::text as eintritt, m.austritt::text as austritt, m.geloescht_am, m.anonymisiert_am, ${X('m.aenderungs_xid')} as _x
     from mitglieder m where m.verein_id = any($1::uuid[]) and ${X('m.aenderungs_xid')} >= $2::bigint and ${X('m.aenderungs_xid')} <= $3::bigint order by _x${limit ? ` limit ${limit}` : ''}`, [vereine, von, bis])).rows;
export const abgleichGruppen = async (db, { vereine, von, bis, limit }) => (await db.query(
  `select id, verein_id, name, sortierung, trainingszeiten, geloescht_am, ${X('aenderungs_xid')} as _x from gruppen
    where verein_id = any($1::uuid[]) and ${X('aenderungs_xid')} >= $2::bigint and ${X('aenderungs_xid')} <= $3::bigint order by _x${limit ? ` limit ${limit}` : ''}`, [vereine, von, bis])).rows;
export const abgleichMitgliedGruppen = async (db, { vereine, von, bis, limit }) => (await db.query(
  `select mitglied_id, gruppe_id, geloescht_am, ${X('aenderungs_xid')} as _x from mitglied_gruppen
    where verein_id = any($1::uuid[]) and ${X('aenderungs_xid')} >= $2::bigint and ${X('aenderungs_xid')} <= $3::bigint order by _x${limit ? ` limit ${limit}` : ''}`, [vereine, von, bis])).rows;

// ---- Migration der Bestandsdaten (Story 8.2) ----
export const migrationLaufAnlegen = (db, { quelle, trocken, abzug }) => eine(db, 'insert into migration_laeufe (quelle, trockenlauf, abzug_bestaetigt) values ($1,$2,$3) returning id', [quelle, trocken, abzug]);
export const migrationLaufBericht = (db, { id, bericht }) => db.query('update migration_laeufe set bericht = $2 where id = $1', [id, JSON.stringify(bericht)]);
export const migrationZuordnung = (db, { quelle, quelleId }) => eine(db, 'select person_id, mitglied_id from migration_zuordnung where quelle = $1 and quelle_id = $2', [quelle, quelleId]);
export const migrationZuordnen = (db, { quelle, quelleId, personId, mitgliedId, laufId }) => db.query(
  'insert into migration_zuordnung (quelle, quelle_id, person_id, mitglied_id, lauf_id) values ($1,$2,$3,$4,$5) on conflict (quelle, quelle_id) do nothing', [quelle, quelleId, personId, mitgliedId, laufId]);
/** Zuordnung nur über die DJB-ID (E37); Name und Geburtsdatum genügen nie. */
export const mitgliedZuDjbId = (db, djbId) => eine(db, 'select id, person_id, verein_id from mitglieder where djb_id = $1 and geloescht_am is null and anonymisiert_am is null order by erstellt_am limit 1', [djbId]);
export const aehnlichesMitglied = (db, { vereinId, vorname, nachname, geburtsdatum }) => eine(db,
  `select id from mitglieder where verein_id = $1 and lower(vorname) = lower($2) and lower(nachname) = lower($3) and geburtsdatum = $4::date and geloescht_am is null and anonymisiert_am is null limit 1`,
  [vereinId, vorname, nachname, geburtsdatum]);
export const djbIdSetzen = (db, { mitgliedId, djbId }) => db.query('update mitglieder set djb_id = $2 where id = $1 and djb_id is null', [mitgliedId, djbId]);
export const importKonfliktAnlegen = (db, k) => db.query(
  `insert into import_konflikte (quelle, verein_id, quelle_referenz, vorname, nachname, geburtsdatum, kandidat_mitglied_id) values ($1,$2,$3,$4,$5,$6::date,$7)`,
  [k.quelle, k.vereinId, k.quelleReferenz, k.vorname, k.nachname, k.geburtsdatum, k.kandidat]);
export const zaehlung = async (db) => (await eine(db,
  `select (select count(*)::int from personen where zusammengefuehrt_in is null and geloescht_am is null) as personen, (select count(*)::int from mitglieder where geloescht_am is null) as mitgliedschaften`));

/** Kerndaten (ohne Kontaktdaten) der Personen mit Mitgliedschaft in den Vereinen; optional ab einem Gürtelrang und nur aktive Mitglieder. */
export const personenKerndaten = async (db, { vereine, minRang, nurAktive, limit }) => (await db.query(
  `select distinct pe.id, pe.vorname, pe.nachname, pe.geburtsdatum from personen pe join mitglieder m on m.person_id = pe.id
    where m.verein_id = any($1::uuid[]) and m.geloescht_am is null and m.anonymisiert_am is null and pe.zusammengefuehrt_in is null and pe.geloescht_am is null
      and ($2::boolean is not true or m.status = 'aktiv') and ($3::int is null or coalesce(person_rang(pe.id), 0) >= $3)
    order by pe.nachname, pe.vorname, pe.id limit $4`, [vereine, nurAktive, minRang, limit])).rows;
// Personendaten aus Apps (PATCH /v2/mitglieder/:id)
export const mitgliedFuerApp = async (db, { id, verein_id }) => (await db.query(
  `select id, vorname, nachname, geburtsdatum, djb_id from mitglieder
    where id = $1 and verein_id = $2 and geloescht_am is null and anonymisiert_am is null for update`, [id, verein_id])).rows[0];
export const djbIdBelegt = async (db, { verein_id, djb_id, id }) => !!(await db.query(
  'select 1 from mitglieder where verein_id = $1 and djb_id = $2 and id <> $3 and geloescht_am is null', [verein_id, djb_id, id])).rows[0];
export const mitgliedAusAppSetzen = (db, { id, f, jetzt }) => db.query(
  `update mitglieder set vorname = coalesce($2, vorname), nachname = coalesce($3, nachname), geburtsdatum = coalesce($4::date, geburtsdatum),
     djb_id = coalesce($5, djb_id), geaendert_am = $6, geaendert_von = null where id = $1`,
  [id, f.vorname ?? null, f.nachname ?? null, f.geburtsdatum ?? null, f.djb_id ?? null, jetzt]);

/** Aktives (nicht gelöschtes, nicht anonymisiertes) Mitglied im Verein? */
export const mitgliedAktivImVerein = async (db, { mitgliedId, vereinId }) => !!(await db.query(
  'select 1 from mitglieder where id = $1 and verein_id = $2 and geloescht_am is null and anonymisiert_am is null', [mitgliedId, vereinId])).rows[0];

// ---- Super-Admin-Konsole ----
const muster = (suche) => (suche ? `%${suche.replace(/[%_\\]/g, '\\$&')}%` : null);
const ADMIN_PERSON = `id, vorname, nachname, geburtsdatum, geschlecht, nationalitaet, strasse, plz, ort, land, email, telefon, heimatverein_id, benutzer_id, zusammengefuehrt_in, aenderungs_nr`;
export const adminPersonen = async (db, { suche, ids, limit, offset }) => {
  const wo = `geloescht_am is null and ($1::text is null or vorname ilike $1 or nachname ilike $1 or (vorname || ' ' || nachname) ilike $1 or email ilike $1 or ort ilike $1) and ($2::uuid[] is null or id = any($2))`;
  const p = [muster(suche), ids];
  const gesamt = (await db.query(`select count(*)::int as n from personen where ${wo}`, p)).rows[0].n;
  const eintraege = (await db.query(`select ${ADMIN_PERSON} from personen where ${wo} order by lower(nachname), lower(vorname), id limit $3 offset $4`, [...p, limit, offset])).rows;
  return { eintraege, gesamt };
};
export const adminPersonAendern = (db, p) => eine(db,
  `update personen set vorname = $2, nachname = $3, geburtsdatum = $4, geschlecht = $5, nationalitaet = $6, strasse = $7, plz = $8, ort = $9, land = $10, email = $11, telefon = $12, geaendert_von = $13
    where id = $1 returning ${ADMIN_PERSON}`,
  [p.id, p.vorname, p.nachname, p.geburtsdatum, p.geschlecht, p.nationalitaet, p.strasse, p.plz, p.ort, p.land, p.email, p.telefon, p.von]);
export const adminPersonenZaehlen = async (db) => (await db.query('select count(*)::int as n from personen where geloescht_am is null and zusammengefuehrt_in is null')).rows[0].n;
export const adminMitgliederJeVerein = async (db, vereinIds) => (await db.query(
  `select verein_id, count(*)::int as n from mitglieder where verein_id = any($1::uuid[]) and geloescht_am is null and status <> 'ausgetreten' group by verein_id`, [vereinIds])).rows;
export const adminPersonenImVerein = async (db, vereinId) => (await db.query(
  `select distinct person_id from mitglieder where verein_id = $1 and geloescht_am is null and status <> 'ausgetreten' and person_id is not null`, [vereinId])).rows.map((r) => r.person_id);
export const adminOffeneDubletten = async (db) => (await db.query(`select count(*)::int as n from aufgaben where art = 'person_zusammenfuehren' and status = 'offen'`)).rows[0].n;
export const adminGruppen = async (db, { suche, ids, limit, offset }) => {
  const wo = `geloescht_am is null and ($1::text is null or name ilike $1) and ($2::uuid[] is null or id = any($2))`;
  const p = [muster(suche), ids];
  const gesamt = (await db.query(`select count(*)::int as n from gruppen where ${wo}`, p)).rows[0].n;
  const eintraege = (await db.query(`select ${GRUPPE} from gruppen where ${wo} order by lower(name), id limit $3 offset $4`, [...p, limit, offset])).rows;
  return { eintraege, gesamt };
};
