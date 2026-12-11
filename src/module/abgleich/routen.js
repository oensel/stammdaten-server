import * as dienst from './dienst.js';

const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });

export default function routen(v2) {
  v2({
    method: 'GET', url: '/abgleich', anwendung: true,
    schema: { querystring: objekt({ seit: { type: 'string', maxLength: 100 }, hoechstens: { type: 'integer', minimum: 1, maximum: 1000, default: 500 } }) },
    handler: (ctx, db, { query: { seit, hoechstens } }) => dienst.abgleichLesen(ctx, db, { seit, limit: hoechstens }),
  });
}
