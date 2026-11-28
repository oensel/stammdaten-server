import * as dienst from './dienst.js';

const uuid = { type: 'string', format: 'uuid' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const mitId = objekt({ id: uuid }, ['id']);
const grund = { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' };
const STATUS = { type: 'string', enum: ['offen', 'genehmigt', 'abgelehnt', 'zurueckgezogen'] };
const PASSDATEN = {
  vorname: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' }, nachname: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' },
  geburtsdatum: { type: 'string', format: 'date' }, nationalitaet: { type: 'string', minLength: 2, maxLength: 60 },
};

export default function routen(v2) {
  v2({
    method: 'POST', url: '/personen/:id/judopass/antraege', status: 201,
    schema: { params: mitId, body: objekt({ art: { type: 'string', enum: ['erteilung', 'aenderung', 'verlaengerung'] }, daten: objekt(PASSDATEN), jahr: { type: 'integer', minimum: 2020, maximum: 2100 } }, ['art']) },
    handler: (ctx, db, { params, body }) => dienst.antragStellen(ctx, db, { person_id: params.id, ...body }),
  });
  v2({ method: 'POST', url: '/judopass/antraege/:id/zurueckziehen', schema: { params: mitId }, handler: (ctx, db, { params }) => dienst.antragZurueckziehen(ctx, db, { id: params.id }) });
  v2({
    method: 'GET', url: '/vereine/:id/judopass/antraege', schema: { params: mitId, querystring: objekt({ status: STATUS }) },
    handler: (ctx, db, { params, query: { status } }) => dienst.antraegeLesen(ctx, db, { verein_id: params.id, status: status ?? null }),
  });
  v2({ method: 'GET', url: '/judopass/eingang', schema: { querystring: objekt({ status: STATUS }) }, handler: (ctx, db, { query: { status } }) => dienst.eingangLesen(ctx, db, { status: status ?? 'offen' }) });
  v2({
    method: 'POST', url: '/judopass/antraege/:id/entscheidung',
    schema: { params: mitId, body: objekt({ entscheidung: { type: 'string', enum: ['genehmigen', 'ablehnen'] }, grund }, ['entscheidung']) },
    handler: (ctx, db, { params, body, cfg }) => dienst.antragEntscheiden(ctx, db, { id: params.id, ...body, kek: cfg.schluesselKek }),
  });
  v2({
    method: 'POST', url: '/personen/:id/judopass/aenderung',
    schema: { params: mitId, body: { ...objekt({ daten: { ...objekt(PASSDATEN), minProperties: 1 }, grund }, ['daten', 'grund']) } },
    handler: (ctx, db, { params, body, cfg }) => dienst.direktAendern(ctx, db, { person_id: params.id, ...body, kek: cfg.schluesselKek }),
  });
  v2({
    method: 'POST', url: '/vereine/:id/judopass/sammelverlaengerung', status: 201,
    schema: { params: mitId, body: objekt({ jahr: { type: 'integer', minimum: 2020, maximum: 2100 }, abgewaehlt: { type: 'array', maxItems: 5000, items: uuid } }, ['jahr']) },
    handler: (ctx, db, { params, body }) => dienst.sammelverlaengerung(ctx, db, { verein_id: params.id, ...body }),
  });
  v2({
    method: 'POST', url: '/judopass/:id/sichtmarken/:jahr/storno',
    schema: { params: objekt({ id: uuid, jahr: { type: 'integer', minimum: 2020, maximum: 2100 } }, ['id', 'jahr']), body: objekt({ grund }, ['grund']) },
    handler: (ctx, db, { params, body, cfg }) => dienst.sichtmarkeStornieren(ctx, db, { lizenz_id: params.id, jahr: params.jahr, grund: body.grund, kek: cfg.schluesselKek }),
  });
  v2({ method: 'GET', url: '/judopass/pruefdaten', anwendung: true, handler: (ctx, db, { cfg }) => dienst.pruefdaten(ctx, db, { kek: cfg.schluesselKek }) });
  v2({ method: 'POST', url: '/judopass/schluessel/rotation', status: 201, handler: (ctx, db, { cfg }) => dienst.schluesselRotieren(ctx, db, { kek: cfg.schluesselKek }) });
}
