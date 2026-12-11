import * as dienst from './dienst.js';

const uuid = { type: 'string', format: 'uuid' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });

const datum = { type: 'string', format: 'date' };
const key = { type: 'string', pattern: '^[A-Za-z0-9_.-]{1,40}$' };
const GRAD = objekt({
  ziel_stufe: { type: 'integer', minimum: 1, maximum: 10 }, wartezeit_monate: { type: 'integer', minimum: 0 }, mindestalter_jahre: { type: 'integer', minimum: 0 },
  lehrgaenge: { type: 'array', maxItems: 20, items: objekt({ lehrgangstyp: { type: 'string', minLength: 1, maxLength: 60 }, hoechstens_monate_alt: { type: 'integer', minimum: 1 } }, ['lehrgangstyp']) },
  module: { type: 'array', maxItems: 40, items: objekt({ schluessel: key, name: { type: 'string', minLength: 1, maxLength: 200 }, pflicht: { type: 'boolean' }, sortierung: { type: 'integer' } }, ['schluessel', 'name']) },
}, ['ziel_stufe', 'module']);

const PRUEFUNG = {
  verein_id: uuid, verband_id: uuid, art: { type: 'string', enum: ['kyu', 'dan'] }, ist_1_kyu_pruefung: { type: 'boolean' }, datum, ort: { type: 'string', minLength: 1, maxLength: 200 },
  titel: { type: 'string', minLength: 1, maxLength: 200 },
};
const mitId = objekt({ id: uuid }, ['id']);
const person = objekt({ id: uuid, person_id: uuid }, ['id', 'person_id']);


export default function routen(v2) {
  // Apps (Client-Credentials) löschen eigene Graduierungen; das Schreiben liegt im Modul personen (prüft das Mitglied)
  v2({
    method: 'DELETE', url: '/graduierungen/:id', anwendung: true, status: 204,
    schema: { params: mitId, querystring: objekt({ verein_id: uuid }, ['verein_id']) },
    handler: (ctx, db, { params, query }) => dienst.appGraduierungLoeschen(ctx, db, { id: params.id, verein_id: query.verein_id }),
  });
  v2({
    method: 'GET', url: '/pruefungen',
    schema: { querystring: objekt({ verein_id: uuid, verband_id: uuid, art: PRUEFUNG.art, status: { type: 'string', enum: ['geplant', 'durchgefuehrt', 'abgeschlossen', 'abgesagt', 'korrigiert'] } }) },
    handler: (ctx, db, { query: { verein_id, verband_id, art, status } }) => dienst.pruefungenLesen(ctx, db, { verein_id, verband_id, art, status }),
  });
  v2({
    method: 'POST', url: '/pruefungen/:id/korrektur',
    schema: { params: mitId, body: objekt({ grund: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' } }, ['grund']) },
    handler: (ctx, db, { params, body }) => dienst.pruefungKorrigieren(ctx, db, { id: params.id, grund: body.grund }),
  });
  v2({ method: 'POST', url: '/pruefungen', status: 201, schema: { body: objekt(PRUEFUNG, ['art']) }, handler: (ctx, db, { body }) => dienst.pruefungAnlegen(ctx, db, body) });
  v2({ method: 'GET', url: '/pruefungen/:id', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.pruefungLesen(ctx, db, { id: params.id }) });
  v2({
    method: 'PATCH', url: '/pruefungen/:id', schema: { params: mitId, body: { ...objekt({ datum, ort: PRUEFUNG.ort, titel: PRUEFUNG.titel }), minProperties: 1 } },
    handler: (ctx, db, { params, body }) => dienst.pruefungPlanen(ctx, db, { id: params.id, ...body }),
  });
  v2({ method: 'POST', url: '/pruefungen/:id/durchfuehrung', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.pruefungDurchfuehren(ctx, db, { id: params.id }) });
  v2({ method: 'POST', url: '/pruefungen/:id/absage', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.pruefungAbsagen(ctx, db, { id: params.id }) });
  v2({ method: 'POST', url: '/pruefungen/:id/abschluss', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.pruefungAbschliessen(ctx, db, { id: params.id }) });
  v2({
    method: 'POST', url: '/pruefungen/:id/teilnehmer', status: 201,
    schema: { params: mitId, body: objekt({ person_id: uuid, verein_id: uuid, module: { type: 'array', minItems: 1, maxItems: 40, items: uuid } }, ['person_id', 'verein_id']) },
    handler: (ctx, db, { params, body }) => dienst.teilnehmerAnmelden(ctx, db, { pruefung_id: params.id, ...body }),
  });
  v2({ method: 'DELETE', url: '/pruefungen/:id/teilnehmer/:person_id', schema: { params: person }, handler: (ctx, db, { params }) => dienst.teilnehmerAbmelden(ctx, db, { pruefung_id: params.id, person_id: params.person_id }) });
  v2({
    method: 'PUT', url: '/pruefungen/:id/teilnehmer/:person_id/module/:modul_id',
    schema: { params: objekt({ id: uuid, person_id: uuid, modul_id: uuid }, ['id', 'person_id', 'modul_id']), body: objekt({ ergebnis: { type: 'string', enum: ['bestanden', 'nicht_bestanden', 'nicht_erschienen'] } }, ['ergebnis']) },
    handler: (ctx, db, { params, body }) => dienst.ergebnisErfassen(ctx, db, { pruefung_id: params.id, person_id: params.person_id, modul_id: params.modul_id, ergebnis: body.ergebnis }),
  });
  v2({ method: 'GET', url: '/pruefungsordnungen', handler: (ctx, db) => dienst.ordnungenLesen(ctx, db) });
  v2({ method: 'GET', url: '/pruefungsordnungen/:id', schema: { params: objekt({ id: uuid }, ['id']) }, handler: (ctx, db, { params }) => dienst.ordnungLesen(ctx, db, { id: params.id }) });
  v2({
    method: 'POST', url: '/pruefungsordnungen', status: 201,
    schema: { body: objekt({ name: { type: 'string', minLength: 1, maxLength: 200 }, art: { type: 'string', enum: ['kyu', 'dan'] }, gueltig_ab: datum, grade: { type: 'array', minItems: 1, maxItems: 10, items: GRAD } }, ['name', 'art', 'gueltig_ab', 'grade']) },
    handler: (ctx, db, { body }) => dienst.ordnungAnlegen(ctx, db, body),
  });
  v2({
    method: 'POST', url: '/pruefungsordnungen/paket', status: 201, bodyLimit: 2 * 1024 * 1024,
    schema: { body: { type: 'object', required: ['paket'], properties: { paket: { type: 'object' } } } },
    handler: (ctx, db, { body }) => dienst.paketUebernehmen(ctx, db, { paket: body.paket }),
  });
  v2({
    method: 'PATCH', url: '/pruefungsordnungen/:id/voraussetzungen/:art/:stufe',
    schema: {
      params: objekt({ id: uuid, art: { type: 'string', enum: ['kyu', 'dan'] }, stufe: { type: 'integer', minimum: 1, maximum: 10 } }, ['id', 'art', 'stufe']),
      body: { ...objekt({ wartezeit_monate: { type: 'integer', minimum: 0 }, mindestalter_jahre: { type: 'integer', minimum: 0 } }), minProperties: 1 },
    },
    handler: (ctx, db, { params, body }) => dienst.voraussetzungAendern(ctx, db, { ordnung_id: params.id, ziel_art: params.art, ziel_stufe: params.stufe, ...body }),
  });
  v2({
    method: 'POST', url: '/pruefungsordnungen/anrechnungen', status: 201,
    schema: { body: objekt({ altes_modul_id: uuid, neues_modul_id: uuid }, ['altes_modul_id', 'neues_modul_id']) },
    handler: (ctx, db, { body }) => dienst.anrechnungAnlegen(ctx, db, body),
  });
  v2({
    method: 'GET', url: '/graduierungskonflikte',
    schema: { querystring: objekt({ status: { type: 'string', enum: ['offen', 'bestehend_behalten', 'uebernommen'] } }) },
    handler: (ctx, db, { query: { status } }) => dienst.konflikteLesen(ctx, db, { status: status ?? 'offen' }),
  });
  v2({
    method: 'POST', url: '/graduierungskonflikte/:id/entscheidung',
    schema: { params: objekt({ id: uuid }, ['id']), body: objekt({ entscheidung: { type: 'string', enum: ['behalten', 'uebernehmen'] } }, ['entscheidung']) },
    handler: (ctx, db, { params, body }) => dienst.konfliktEntscheiden(ctx, db, { id: params.id, entscheidung: body.entscheidung }),
  });
}
