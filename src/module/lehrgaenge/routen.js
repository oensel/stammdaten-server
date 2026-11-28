import * as dienst from './dienst.js';

const uuid = { type: 'string', format: 'uuid' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const zeit = { type: 'string', format: 'date-time' };
const text = (max) => ({ type: 'string', minLength: 1, maxLength: max });
const mitId = objekt({ id: uuid }, ['id']);
const person = objekt({ id: uuid, person_id: uuid }, ['id', 'person_id']);

const VORAUSSETZUNG = objekt({
  art: { type: 'string', enum: ['graduierung', 'lizenz', 'mindestalter'] }, min_rang: { type: 'integer', minimum: 1, maximum: 19 }, lizenzart_id: uuid,
  lizenz_muss_gueltig_sein: { type: 'boolean' }, mindestalter_jahre: { type: 'integer', minimum: 0, maximum: 120 },
}, ['art']);
const TYP = {
  name: text(200), beschreibung: { type: 'string', maxLength: 2000 }, mit_erfolgskontrolle: { type: 'boolean' }, lerneinheiten: { type: 'number', minimum: 0, maximum: 999 },
  voraussetzungen: { type: 'array', maxItems: 20, items: VORAUSSETZUNG },
  ergebnis: { type: ['object', 'null'], additionalProperties: false, required: ['lizenzart_id'], properties: { lizenzart_id: uuid, laufzeit_monate: { type: 'integer', minimum: 1, maximum: 600 } } },
  befugnisse: { type: 'array', maxItems: 10, items: objekt({ rolle: text(60), lizenzart_id: uuid }) },
};
const LEHRGANG = {
  titel: text(200), beschreibung: { type: 'string', maxLength: 4000 }, beginn: zeit, ende: zeit, ort: text(200), leitung: text(200), max_teilnehmer: { type: 'integer', minimum: 1, maximum: 10000 },
  anmeldeschluss: zeit, mindestalter_jahre: { type: 'integer', minimum: 0, maximum: 120 }, gebuehr_cent: { type: 'integer', minimum: 0, maximum: 10000000 }, offen_fuer_verband_id: uuid,
};

export default function routen(v2) {
  // Typen
  v2({ method: 'GET', url: '/lehrgangstypen', handler: (ctx, db) => dienst.typenLesen(ctx, db) });
  v2({
    method: 'POST', url: '/lehrgangstypen', status: 201,
    schema: { body: objekt({ schluessel: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,59}$' }, ...TYP }, ['schluessel', 'name']) },
    handler: (ctx, db, { body }) => dienst.typAnlegen(ctx, db, body),
  });
  v2({
    method: 'PATCH', url: '/lehrgangstypen/:id',
    schema: { params: mitId, body: { ...objekt({ ...TYP, aktiv: { type: 'boolean' } }), minProperties: 1 } },
    handler: (ctx, db, { params, body }) => dienst.typAendern(ctx, db, { id: params.id, ...body }),
  });
  v2({ method: 'DELETE', url: '/lehrgangstypen/:id', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.typLoeschen(ctx, db, { id: params.id }) });

  // Lehrgänge
  v2({
    method: 'GET', url: '/lehrgaenge',
    schema: { querystring: objekt({ status: { type: 'string', enum: ['entwurf', 'eingereicht', 'freigegeben', 'abgelehnt', 'veroeffentlicht', 'durchgefuehrt', 'abgeschlossen', 'abgesagt'] } }) },
    handler: (ctx, db, { query }) => dienst.lehrgaengeLesen(ctx, db, { status: query.status ?? null }),
  });
  v2({
    method: 'POST', url: '/lehrgaenge', status: 201,
    schema: { body: objekt({ lehrgangstyp_id: uuid, verein_id: uuid, verband_id: uuid, einreichen: { type: 'boolean' }, ...LEHRGANG }, ['lehrgangstyp_id', 'titel', 'beginn', 'ende']) },
    handler: (ctx, db, { body }) => dienst.lehrgangAnlegen(ctx, db, body),
  });
  v2({ method: 'GET', url: '/lehrgaenge/:id', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.lehrgangLesen(ctx, db, { id: params.id }) });
  v2({
    method: 'PATCH', url: '/lehrgaenge/:id',
    schema: { params: mitId, body: { ...objekt(LEHRGANG), minProperties: 1 } },
    handler: (ctx, db, { params, body }) => dienst.lehrgangAendern(ctx, db, { id: params.id, ...body }),
  });
  v2({ method: 'POST', url: '/lehrgaenge/:id/einreichung', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.lehrgangEinreichen(ctx, db, { id: params.id }) });
  v2({
    method: 'POST', url: '/lehrgaenge/:id/freigabe',
    schema: { params: mitId, body: objekt({ gebuehr_cent: LEHRGANG.gebuehr_cent }) },
    handler: (ctx, db, { params, body }) => dienst.lehrgangFreigeben(ctx, db, { id: params.id, gebuehr_cent: body?.gebuehr_cent ?? null }),
  });
  v2({
    method: 'POST', url: '/lehrgaenge/:id/ablehnung',
    schema: { params: mitId, body: objekt({ grund: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' } }, ['grund']) },
    handler: (ctx, db, { params, body }) => dienst.lehrgangAblehnen(ctx, db, { id: params.id, grund: body.grund }),
  });
  v2({
    method: 'POST', url: '/lehrgaenge/:id/absage',
    schema: { params: mitId, body: objekt({ grund: { type: 'string', maxLength: 500 } }) },
    handler: (ctx, db, { params, body }) => dienst.lehrgangAbsagen(ctx, db, { id: params.id, grund: body?.grund ?? null }),
  });
  v2({
    method: 'POST', url: '/lehrgaenge/:id/abschluss',
    schema: { params: mitId },
    handler: (ctx, db, { params, cfg }) => dienst.lehrgangAbschliessen(ctx, db, { id: params.id, kek: cfg.schluesselKek }),
  });
  v2({
    method: 'PUT', url: '/lehrgaenge/:id/organisatoren/:benutzer_id',
    schema: { params: objekt({ id: uuid, benutzer_id: uuid }, ['id', 'benutzer_id']) },
    handler: (ctx, db, { params }) => dienst.organisatorSetzen(ctx, db, { id: params.id, benutzer_id: params.benutzer_id }),
  });
  v2({
    method: 'DELETE', url: '/lehrgaenge/:id/organisatoren/:benutzer_id',
    schema: { params: objekt({ id: uuid, benutzer_id: uuid }, ['id', 'benutzer_id']) },
    handler: (ctx, db, { params }) => dienst.organisatorEntfernen(ctx, db, { id: params.id, benutzer_id: params.benutzer_id }),
  });

  // Anmeldungen
  v2({ method: 'GET', url: '/lehrgaenge/:id/anmeldungen', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.anmeldungenLesen(ctx, db, { lehrgang_id: params.id }) });
  v2({
    method: 'POST', url: '/lehrgaenge/:id/anmeldungen', status: 201,
    schema: { params: mitId, body: objekt({ person_id: uuid, verein_id: uuid }, ['person_id']) },
    handler: (ctx, db, { params, body }) => dienst.anmelden(ctx, db, { lehrgang_id: params.id, person_id: body.person_id, verein_id: body.verein_id ?? null }),
  });
  v2({ method: 'DELETE', url: '/lehrgaenge/:id/anmeldungen/:person_id', schema: { params: person }, handler: (ctx, db, { params }) => dienst.abmelden(ctx, db, { lehrgang_id: params.id, person_id: params.person_id }) });
  v2({
    method: 'POST', url: '/lehrgaenge/:id/anmeldungen/:person_id/erlass',
    schema: { params: person, body: objekt({ grund: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' } }, ['grund']) },
    handler: (ctx, db, { params, body }) => dienst.gebuehrErlassen(ctx, db, { lehrgang_id: params.id, person_id: params.person_id, grund: body.grund }),
  });
  v2({
    method: 'PUT', url: '/lehrgaenge/:id/anmeldungen/:person_id/ergebnis',
    schema: { params: person, body: { ...objekt({ anwesend: { type: 'boolean' }, ergebnis: { type: 'string', enum: ['erfolgreich', 'nicht_erfolgreich'] } }), minProperties: 1 } },
    handler: (ctx, db, { params, body }) => dienst.anwesenheitErfassen(ctx, db, { lehrgang_id: params.id, person_id: params.person_id, anwesend: body.anwesend, ergebnis: body.ergebnis }),
  });
  v2({
    method: 'POST', url: '/lehrgaenge/:id/benachrichtigung',
    schema: { params: mitId, body: objekt({ titel: text(200), text: text(2000) }, ['titel', 'text']) },
    handler: (ctx, db, { params, body }) => dienst.teilnehmerBenachrichtigen(ctx, db, { lehrgang_id: params.id, titel: body.titel, text: body.text }),
  });

  // Nachweise
  v2({
    method: 'GET', url: '/lehrgang-nachweise',
    schema: { querystring: objekt({ person_id: uuid }, ['person_id']) },
    handler: (ctx, db, { query }) => dienst.nachweiseLesen(ctx, db, { person_id: query.person_id }),
  });
  v2({
    method: 'GET', url: '/lehrgang-nachweise/pruefung/:pruefcode',
    schema: { params: objekt({ pruefcode: { type: 'string', pattern: '^[A-Za-z0-9-]{8,20}$' } }, ['pruefcode']) },
    handler: (ctx, db, { params }) => dienst.nachweisPruefen(ctx, db, { pruefcode: params.pruefcode }),
  });
  v2({
    method: 'POST', url: '/lehrgang-nachweise/:id/widerruf',
    schema: { params: mitId, body: objekt({ grund: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' } }, ['grund']) },
    handler: (ctx, db, { params, body }) => dienst.nachweisWiderrufen(ctx, db, { id: params.id, grund: body.grund }),
  });
}
