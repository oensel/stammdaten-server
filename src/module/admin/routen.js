// /v2/admin/…: Super-Admin-Konsole. Jede Route prüft im Dienst konsolenCtx: wer kein Super-Admin ist (oder ein Geräte-Token hat), bekommt 404.
import * as dienst from './dienst.js';
export { ADMIN_CSP, ADMIN_DATEIEN, ADMIN_VENDOR_DATEIEN, adminseite } from './seite.js';

const uuid = { type: 'string', format: 'uuid' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const grund = { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' };
const id = objekt({ id: uuid }, ['id']);
const schluessel = { type: 'string', pattern: '^[a-z][a-z0-9_:-]{1,59}$' };
const listenQuery = { suche: { type: 'string', maxLength: 100 }, seite: { type: 'integer', minimum: 1, maximum: 100000, default: 1 }, groesse: { type: 'integer', minimum: 1, maximum: 200, default: 50 } };
const liste = { querystring: objekt(listenQuery) };
const kontext = objekt({ art: { type: 'string', enum: ['verein', 'verband'] }, id: uuid }, ['art', 'id']);
const artParam = { type: 'string', pattern: '^[a-z]{3,20}$' };

export default function routen(v2) {
  const get = (url, schema, handler) => v2({ method: 'GET', url: `/admin${url}`, schema, handler });

  get('/uebersicht', undefined, (ctx, db) => dienst.uebersicht(ctx, db));
  get('/system-status', undefined, (ctx, db, { cfg }) => dienst.systemStatus(ctx, db, { cfg }));

  get('/vereine', liste, (ctx, db, { query: q }) => dienst.vereineLesen(ctx, db, q));
  get('/vereine/:id', { params: id }, (ctx, db, { params }) => dienst.vereinLesen(ctx, db, params));
  const anw = { params: objekt({ id: uuid, schluessel }, ['id', 'schluessel']) };
  v2({ method: 'PUT', url: '/admin/vereine/:id/anwendungen/:schluessel', schema: anw, handler: (ctx, db, { params }) => dienst.anwendungRegistrieren(ctx, db, { id: params.id, schluessel: params.schluessel }) });
  v2({ method: 'DELETE', url: '/admin/vereine/:id/anwendungen/:schluessel', schema: anw, handler: (ctx, db, { params }) => dienst.anwendungAbmelden(ctx, db, { id: params.id, schluessel: params.schluessel }) });

  get('/benutzer', liste, (ctx, db, { query: q }) => dienst.benutzerLesen(ctx, db, q));
  get('/benutzer/:id', { params: id }, (ctx, db, { params }) => dienst.benutzerEinzeln(ctx, db, params));
  const recht = {
    params: objekt({ id: uuid, schluessel: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,59}$' } }, ['id', 'schluessel']),
    body: objekt({ kontext, grund, gueltig_von: { type: 'string', format: 'date' }, gueltig_bis: { type: 'string', format: 'date' } }, ['kontext', 'grund']),
  };
  v2({ method: 'PUT', url: '/admin/benutzer/:id/rechte/:schluessel', schema: recht, handler: (ctx, db, { params, body }) => dienst.rechtVergeben(ctx, db, { benutzer_id: params.id, schluessel: params.schluessel, ...body }) });
  v2({
    method: 'DELETE', url: '/admin/benutzer/:id/rechte/:schluessel', schema: { params: recht.params, body: objekt({ kontext, grund }, ['kontext', 'grund']) },
    handler: (ctx, db, { params, body }) => dienst.rechtEntziehen(ctx, db, { benutzer_id: params.id, schluessel: params.schluessel, ...body }),
  });
  get('/rechte-katalog', undefined, (ctx, db) => dienst.rechteKatalog(ctx, db));

  get('/super-admins', undefined, (ctx, db) => dienst.superAdminsLesen(ctx, db));
  v2({
    method: 'POST', url: '/admin/super-admins', status: 201, schema: { body: objekt({ benutzer_id: uuid, grund }, ['benutzer_id', 'grund']) },
    handler: (ctx, db, { body, cfg, admin }) => dienst.superAdminErnennen(ctx, db, { ...body, cfg, admin }),
  });
  v2({
    method: 'DELETE', url: '/admin/super-admins/:benutzer_id', schema: { params: objekt({ benutzer_id: uuid }, ['benutzer_id']), body: objekt({ grund }, ['grund']) },
    handler: (ctx, db, { params, body }) => dienst.superAdminEntziehen(ctx, db, { benutzer_id: params.benutzer_id, grund: body.grund }),
  });

  get('/abrechnung/vorschau', { querystring: objekt({ monat: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' } }, ['monat']) }, (ctx, db, { query: q }) => dienst.abrechnungVorschau(ctx, db, { monat: q.monat }));
  get('/preise', undefined, (ctx, db) => dienst.preiseLesen(ctx, db));
  v2({
    method: 'PUT', url: '/admin/preise',
    schema: { body: objekt({ anwendung: schluessel, preis_cent: { type: 'integer', minimum: 0, maximum: 10000000 }, gueltig_ab: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])-01$' }, grund }, ['anwendung', 'preis_cent', 'gueltig_ab', 'grund']) },
    handler: (ctx, db, { body }) => dienst.preisSetzen(ctx, db, body),
  });
  // Turniere & Events: Preise je Stufe (Kosten je Turnier); Beträge in Cent, null = kein Deckel bzw. unbegrenzt
  get('/turnierpreise', undefined, (ctx, db) => dienst.turnierpreiseLesen(ctx, db));
  const cent = { type: 'integer', minimum: 0, maximum: 10000000 };
  const centOderNull = { type: ['integer', 'null'], minimum: 0, maximum: 10000000 };
  v2({
    method: 'PUT', url: '/admin/turnierpreise',
    schema: { body: objekt({
      stufe: { type: 'string', enum: ['randori', 'dojo', 'shiai', 'arena'] }, gueltig_ab: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])-01$' },
      grund_cent: cent, je_teilnehmer_cent: cent, max_teilnehmer: { type: ['integer', 'null'], minimum: 1, maximum: 100000 }, deckel_turnier_cent: centOderNull,
      rabatt_ab_turnier: { type: ['integer', 'null'], minimum: 1, maximum: 100 }, rabatt_prozent: { type: 'integer', minimum: 0, maximum: 100 }, deckel_jahr_cent: centOderNull, grund,
    }, ['stufe', 'gueltig_ab', 'grund_cent', 'je_teilnehmer_cent', 'max_teilnehmer', 'deckel_turnier_cent', 'rabatt_ab_turnier', 'rabatt_prozent', 'deckel_jahr_cent', 'grund']) },
    handler: (ctx, db, { body }) => dienst.turnierpreisSetzen(ctx, db, body),
  });
  v2({
    method: 'DELETE', url: '/admin/turnierpreise/:id', schema: { params: id, body: objekt({ grund }, ['grund']) },
    handler: (ctx, db, { params, body }) => dienst.turnierpreisLoeschen(ctx, db, { id: params.id, grund: body.grund }),
  });
  v2({
    method: 'DELETE', url: '/admin/preise/:id', schema: { params: id, body: objekt({ grund }, ['grund']) },
    handler: (ctx, db, { params, body }) => dienst.preisLoeschen(ctx, db, { id: params.id, grund: body.grund }),
  });
  v2({
    method: 'POST', url: '/admin/abrechnung/lauf', schema: { body: objekt({ monat: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' }, grund }, ['monat', 'grund']) },
    handler: (ctx, db, { body }) => dienst.abrechnungLauf(ctx, db, body),
  });

  get('/stammdaten/tabellen', undefined, (ctx) => dienst.stammdatenTabellen(ctx));
  const art = { params: objekt({ art: artParam }, ['art']), querystring: objekt({ ...listenQuery, verein_id: uuid }) };
  get('/stammdaten/:art', art, (ctx, db, { params, query: q }) => dienst.stammdatenListe(ctx, db, { art: params.art, ...q }));
  const einzeln = objekt({ art: artParam, id: uuid }, ['art', 'id']);
  get('/stammdaten/:art/:id', { params: einzeln }, (ctx, db, { params }) => dienst.stammdatenLesen(ctx, db, params));
  get('/stammdaten/:art/:id/historie', { params: einzeln, querystring: objekt({ seite: listenQuery.seite, groesse: listenQuery.groesse }) }, (ctx, db, { params, query: q }) => dienst.stammdatenHistorie(ctx, db, { ...params, ...q }));
  v2({
    method: 'PATCH', url: '/admin/stammdaten/:art/:id', ifMatch: true,
    schema: { params: einzeln, body: objekt({ felder: { type: 'object', minProperties: 1, maxProperties: 20 }, grund }, ['felder', 'grund']) },
    handler: (ctx, db, { params, body, version }) => dienst.stammdatenAendern(ctx, db, { art: params.art, id: params.id, version, felder: body.felder, grund: body.grund }),
  });

  get('/audit', { querystring: objekt({ ...listenQuery, akteur: { type: 'string', maxLength: 100 }, aktion: { type: 'string', maxLength: 60 }, von: { type: 'string', maxLength: 40 }, bis: { type: 'string', maxLength: 40 }, objekt_id: uuid }) }, (ctx, db, { query: q }) => dienst.auditLesen(ctx, db, q));

  v2({
    method: 'POST', url: '/admin/ansicht-als', schema: { body: objekt({ benutzer_id: uuid, anwendung: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,59}$' }, grund }, ['benutzer_id', 'anwendung', 'grund']) },
    handler: (ctx, db, { body, admin }) => dienst.ansichtAls(ctx, db, { ...body, admin }),
  });
}
