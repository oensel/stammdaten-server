import * as dienst from './dienst.js';

const uuid = { type: 'string', format: 'uuid' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });

export default function routen(v2) {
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
