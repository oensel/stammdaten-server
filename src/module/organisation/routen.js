import * as dienst from './dienst.js';

/** Brücke für den DokuMe-Import im Altcode (app.js → routes/mitglieder.js) */
export const bruecke = { dokumeProfilLesen: dienst.dokumeProfilLesen, dokumeProfilVerknuepfen: dienst.dokumeProfilVerknuepfen, dokumeImportMerken: dienst.dokumeImportMerken };

const uuid = { type: 'string', format: 'uuid' };
const uuidOderNull = { type: ['string', 'null'], format: 'uuid' };
const text = { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' };
const textOderNull = { type: ['string', 'null'], minLength: 1, maxLength: 200 };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const mitId = objekt({ id: uuid }, ['id']);

const verband = { name: text, kurzname: textOderNull, uebergeordnet_id: uuidOderNull };
const verein = { name: text, kurzname: textOderNull, vereinsnummer: textOderNull, ort: textOderNull, verband_id: uuidOderNull };

export default function routen(v2) {
  v2({
    method: 'GET', url: '/dokume/verein', anwendung: true, schema: { querystring: objekt({ verein_id: uuid }, ['verein_id']) },
    handler: (ctx, db, { query: q }) => dienst.dokumeVereinLesen(ctx, db, q),
  });
  v2({ method: 'GET', url: '/verbandsbaum', handler: (ctx, db) => dienst.baumLesen(ctx, db) });
  v2({
    method: 'POST', url: '/verbaende', status: 201,
    schema: { body: objekt({ ...verband, typ: { type: 'string', enum: ['dachverband', 'landesverband', 'bezirk', 'kreis'] } }, ['name', 'typ']) },
    handler: (ctx, db, { body }) => dienst.verbandAnlegen(ctx, db, body),
  });
  v2({
    method: 'PATCH', url: '/verbaende/:id', ifMatch: true, schema: { params: mitId, body: { ...objekt(verband), minProperties: 1 } },
    handler: (ctx, db, { params, body, version }) => dienst.verbandAendern(ctx, db, { id: params.id, version, aenderung: body }),
  });
  v2({
    method: 'POST', url: '/vereine', status: 201, schema: { body: objekt(verein, ['name']) },
    handler: (ctx, db, { body }) => dienst.vereinAnlegen(ctx, db, body),
  });
  v2({
    method: 'PATCH', url: '/vereine/:id', ifMatch: true,
    schema: { params: mitId, body: { ...objekt({ ...verein, aufgeloest_am: { type: ['string', 'null'], format: 'date' } }), minProperties: 1 } },
    handler: (ctx, db, { params, body, version }) => dienst.vereinAendern(ctx, db, { id: params.id, version, aenderung: body }),
  });
  v2({
    method: 'GET', url: '/verbaende/:id/fristen', schema: { params: mitId },
    handler: (ctx, db, { params }) => dienst.fristenLesen(ctx, db, { verband_id: params.id }),
  });
  v2({
    method: 'PUT', url: '/verbaende/:id/fristen/:art',
    schema: { params: objekt({ id: uuid, art: { type: 'string', maxLength: 60 } }, ['id', 'art']), body: objekt({ wert: { type: 'integer', minimum: 1, maximum: 1000 } }, ['wert']) },
    handler: (ctx, db, { params, body }) => dienst.fristSetzen(ctx, db, { verband_id: params.id, art: params.art, wert: body.wert }),
  });
  v2({ method: 'GET', url: '/vereine', handler: (ctx, db) => dienst.vereineLesen(ctx, db) });
  v2({ method: 'GET', url: '/vereine/:id', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.vereinLesen(ctx, db, params) });
}
