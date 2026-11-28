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

export default function routen(v2) {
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
