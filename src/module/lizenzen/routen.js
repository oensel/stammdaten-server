import * as dienst from './dienst.js';

const uuid = { type: 'string', format: 'uuid' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const mitId = objekt({ id: uuid }, ['id']);
const berechtigungen = {
  type: 'array', maxItems: 100,
  items: objekt({ recht: { type: 'string', pattern: '^[a-z_]+:[A-Z]+$' }, datenfilter_id: { type: ['string', 'null'], format: 'uuid' } }, ['recht']),
};
const ART = {
  name: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
  geltung: { type: 'string', enum: ['bundesweit', 'verband'] },
  ausstellende_ebenen: { type: 'array', uniqueItems: true, items: { type: 'string', enum: ['dachverband', 'landesverband', 'bezirk', 'kreis', 'verein'] } },
  standard_laufzeit_monate: { type: ['integer', 'null'], minimum: 1, maximum: 600 },
  gradart: { type: ['string', 'null'], enum: ['kyu', 'dan', null] },
  einmal_je_person: { type: 'boolean' }, aussetzbar: { type: 'boolean' }, im_abgleich: { type: 'boolean' }, braucht_verein: { type: 'boolean' }, hat_aztec_code: { type: 'boolean' },
  berechtigungen,
};

const datum = { type: 'string', format: 'date' };
const text = { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' };
const kurz = { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' };

export default function routen(v2) {
  v2({
    method: 'POST', url: '/personen/:id/lizenzen', status: 201,
    schema: {
      params: mitId,
      body: objekt({
        lizenzart_id: uuid, nummer: kurz, bezeichnung: kurz, gilt_in_verband_id: uuid, gueltig_von: datum, gueltig_bis: datum, fuer_verein_id: uuid, saison: { type: 'string', maxLength: 20 },
      }, ['lizenzart_id']),
    },
    handler: (ctx, db, { params, body }) => dienst.lizenzAusstellen(ctx, db, { person_id: params.id, ...body }),
  });
  v2({ method: 'POST', url: '/lizenzen/:id/verein', schema: { params: mitId, body: objekt({ verein_id: uuid }, ['verein_id']) }, handler: (ctx, db, { params, body }) => dienst.startrechtVereinAendern(ctx, db, { id: params.id, verein_id: body.verein_id }) });
  v2({ method: 'POST', url: '/lizenzen/:id/widerruf', schema: { params: mitId, body: objekt({ grund: text }, ['grund']) }, handler: (ctx, db, { params, body }) => dienst.lizenzWiderrufen(ctx, db, { id: params.id, grund: body.grund }) });
  v2({ method: 'POST', url: '/lizenzen/:id/verlaengerung', schema: { params: mitId, body: objekt({ gueltig_bis: datum }, ['gueltig_bis']) }, handler: (ctx, db, { params, body }) => dienst.lizenzVerlaengern(ctx, db, { id: params.id, gueltig_bis: body.gueltig_bis }) });
  v2({
    method: 'POST', url: '/lizenzen/:id/aussetzungen', status: 201, schema: { params: mitId, body: objekt({ von: datum, bis: datum, grund: text }, ['von']) },
    handler: (ctx, db, { params, body }) => dienst.lizenzAussetzen(ctx, db, { id: params.id, ...body }),
  });
  v2({ method: 'GET', url: '/lizenzarten', handler: (ctx, db) => dienst.lizenzartenLesen(ctx, db) });
  v2({
    method: 'POST', url: '/lizenzarten', status: 201,
    schema: { body: objekt({ ...ART, schluessel: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,59}$' } }, ['schluessel', 'name', 'geltung']) },
    handler: (ctx, db, { body }) => dienst.lizenzartAnlegen(ctx, db, body),
  });
  v2({
    method: 'PATCH', url: '/lizenzarten/:id', ifMatch: true, schema: { params: mitId, body: { ...objekt(ART), minProperties: 1 } },
    handler: (ctx, db, { params, body, version }) => dienst.lizenzartAendern(ctx, db, { id: params.id, version, aenderung: body }),
  });
  v2({ method: 'DELETE', url: '/lizenzarten/:id', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.lizenzartLoeschen(ctx, db, { id: params.id }) });
}
