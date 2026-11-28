import * as dienst from './dienst.js';

const uuid = { type: 'string', format: 'uuid' };
const datum = { type: 'string', format: 'date' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const EBENE = { type: 'string', enum: ['djb', 'landesverband', 'bezirk', 'kreis', 'verein'] };
const ZAHLER = { type: 'string', enum: ['verein', 'person'] };
const EMPFAENGER = { type: 'string', enum: ['verein', 'kreis', 'bezirk', 'landesverband', 'djb', 'veranstalter'] };
const art = { type: 'string', pattern: '^[a-z][a-z0-9_]{1,59}$' };

export default function routen(v2) {
  v2({ method: 'GET', url: '/gebuehrenarten', handler: (ctx, db) => dienst.gebuehrenartenLesen(ctx, db) });
  v2({
    method: 'PATCH', url: '/gebuehrenarten/:schluessel',
    schema: {
      params: objekt({ schluessel: art }, ['schluessel']),
      body: { ...objekt({ setzende_ebene: EBENE, entscheidungsebene: EBENE, standard_zahler: ZAHLER, standard_empfaenger: EMPFAENGER }), minProperties: 1 },
    },
    handler: (ctx, db, { params, body }) => dienst.gebuehrenartAendern(ctx, db, { schluessel: params.schluessel, aenderung: body }),
  });
  v2({
    method: 'POST', url: '/gebuehrenregeln', status: 201,
    schema: {
      body: objekt({
        art, preis_cent: { type: 'integer', minimum: 0, maximum: 100_000_000 }, modul: { type: 'string', minLength: 1, maxLength: 60 }, ziel_stufe: { type: 'integer', minimum: 1, maximum: 10 },
        zahler: ZAHLER, empfaenger: EMPFAENGER, gueltig_ab: datum,
      }, ['art', 'preis_cent', 'gueltig_ab']),
    },
    handler: (ctx, db, { body }) => dienst.regelAnlegen(ctx, db, body),
  });
  v2({
    method: 'GET', url: '/gebuehrenregeln/geltend',
    schema: { querystring: objekt({ art, datum, modul: { type: 'string', maxLength: 60 }, ziel_stufe: { type: 'integer', minimum: 1, maximum: 10 } }, ['art']) },
    handler: (ctx, db, { query: { art: a, datum: d, modul, ziel_stufe } }) => dienst.geltendeRegel(ctx, db, { art: a, datum: d, modul, ziel_stufe }),
  });
  v2({
    method: 'GET', url: '/vereine/:id/forderungen',
    schema: { params: objekt({ id: uuid }, ['id']), querystring: objekt({ status: { type: 'string', maxLength: 30 } }) },
    handler: (ctx, db, { params, query: { status } }) => dienst.vereinsforderungenLesen(ctx, db, { verein_id: params.id, status: status ?? null }),
  });
  v2({
    method: 'POST', url: '/forderungen/:id/zahlstatus',
    schema: { params: objekt({ id: uuid }, ['id']), body: objekt({ status: { type: 'string', maxLength: 30 } }, ['status']) },
    handler: (ctx, db, { params, body }) => dienst.zahlstatusMelden(ctx, db, { id: params.id, status: body.status }),
  });
}
