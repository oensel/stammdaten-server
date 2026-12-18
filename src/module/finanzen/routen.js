import * as dienst from './dienst.js';
import * as abrechnung from './abrechnung.js';
import * as zahlung from './zahlung.js';

const uuid = { type: 'string', format: 'uuid' };
const datum = { type: 'string', format: 'date' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const EBENE = { type: 'string', enum: ['djb', 'landesverband', 'bezirk', 'kreis', 'verein'] };
const ZAHLER = { type: 'string', enum: ['verein', 'person'] };
const EMPFAENGER = { type: 'string', enum: ['verein', 'kreis', 'bezirk', 'landesverband', 'djb', 'veranstalter'] };
const art = { type: 'string', pattern: '^[a-z][a-z0-9_]{1,59}$' };

export default function routen(v2) {
  // Turniere & Events: die App meldet ein Turnier am Turniertag (Client-Credentials, Scope turniere:abrechnen)
  v2({
    method: 'POST', url: '/turniere/abrechnung', anwendung: true,
    schema: { body: objekt({
      turnier_ref: { type: 'string', minLength: 1, maxLength: 100 }, bezeichnung: { type: ['string', 'null'], maxLength: 200 }, verein_id: uuid, turniertag: datum,
      stufe: { type: 'string', enum: ['randori', 'dojo', 'shiai', 'arena'] }, teilnehmer: { type: 'integer', minimum: 0, maximum: 100000 },
    }, ['turnier_ref', 'verein_id', 'turniertag', 'stufe', 'teilnehmer']) },
    status: (r) => (r.neu ? 201 : 200),
    handler: (ctx, db, { body }) => dienst.turnierAbrechnen(ctx, db, body),
  });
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
  // ---- Konten, Mandate, Zahlungsweise (Epic 10) ----
  const iban = { type: 'string', minLength: 15, maxLength: 42 };
  const mitId = objekt({ id: uuid }, ['id']);
  v2({
    method: 'POST', url: '/konten', status: 201,
    schema: { body: objekt({ inhaber: { type: 'string', enum: ['person', 'verein', 'verband'] }, verein_id: uuid, verband_id: uuid, kontoinhaber: { type: 'string', minLength: 1, maxLength: 140, pattern: '\\S' }, iban, bic: { type: 'string', maxLength: 11 } }, ['inhaber', 'kontoinhaber', 'iban']) },
    handler: (ctx, db, { body, cfg }) => zahlung.kontoAnlegen(ctx, db, { ...body, kek: cfg.schluesselKek }),
  });
  v2({ method: 'GET', url: '/konten', handler: (ctx, db) => zahlung.kontenLesen(ctx, db) });
  v2({ method: 'DELETE', url: '/konten/:id', schema: { params: mitId }, handler: (ctx, db, { params }) => zahlung.kontoLoeschen(ctx, db, { id: params.id }) });
  v2({
    method: 'POST', url: '/konten/:id/notfallzugriff', schema: { params: mitId, body: objekt({ grund: { type: 'string', minLength: 1, maxLength: 500, pattern: '\\S' } }, ['grund']) },
    handler: (ctx, db, { params, body, cfg }) => zahlung.notfallzugriff(ctx, db, { id: params.id, grund: body.grund, kek: cfg.schluesselKek }),
  });
  v2({
    method: 'POST', url: '/mandate', status: 201,
    schema: { body: objekt({ konto_id: uuid, glaeubiger_verband_id: uuid, glaeubiger_verein_id: uuid, art: { type: 'string', enum: ['core', 'b2b'] }, haekchen: { type: 'boolean' } }, ['konto_id', 'haekchen']) },
    handler: (ctx, db, { body }) => zahlung.mandatErteilen(ctx, db, body),
  });
  v2({ method: 'GET', url: '/mandate', handler: (ctx, db) => zahlung.mandateLesen(ctx, db) });
  v2({ method: 'GET', url: '/mandate/:id', schema: { params: mitId }, handler: (ctx, db, { params }) => zahlung.mandatLesen(ctx, db, { id: params.id }) });
  v2({ method: 'POST', url: '/mandate/:id/widerruf', schema: { params: mitId }, handler: (ctx, db, { params }) => zahlung.mandatWiderrufen(ctx, db, { id: params.id }) });
  v2({ method: 'POST', url: '/mandate/:id/bankbestaetigung', schema: { params: mitId }, handler: (ctx, db, { params }) => zahlung.bankBestaetigen(ctx, db, { id: params.id }) });
  v2({ method: 'POST', url: '/mandate/:id/nutzung', schema: { params: mitId }, handler: (ctx, db, { params }) => zahlung.mandatNutzungMelden(ctx, db, { id: params.id }) });
  v2({ method: 'GET', url: '/vereine/:id/vereinsmandate', schema: { params: mitId }, handler: (ctx, db, { params }) => zahlung.vereinsmandate(ctx, db, { verein_id: params.id }) });
  v2({
    method: 'PUT', url: '/vereine/:id/zahlungsweise', schema: { params: mitId, body: objekt({ art: { type: 'string', enum: ['ueberweisung', 'lastschrift'] } }, ['art']) },
    handler: (ctx, db, { params, body }) => zahlung.zahlungsweiseWechseln(ctx, db, { verein_id: params.id, art: body.art }),
  });
  v2({ method: 'GET', url: '/vereine/:id/zahlungsweise', schema: { params: mitId }, handler: (ctx, db, { params }) => zahlung.zahlungsweiseLesen(ctx, db, { verein_id: params.id }) });
  v2({
    method: 'PUT', url: '/verbaende/:id/glaeubiger', schema: { params: mitId, body: objekt({ glaeubiger_id: { type: 'string', minLength: 5, maxLength: 35 }, konto_id: uuid }, ['glaeubiger_id', 'konto_id']) },
    handler: (ctx, db, { params, body }) => zahlung.glaeubigerFestlegen(ctx, db, { verband_id: params.id, ...body }),
  });
  v2({ method: 'GET', url: '/verbaende/:id/glaeubiger', schema: { params: mitId }, handler: (ctx, db, { params }) => zahlung.glaeubigerStatus(ctx, db, { verband_id: params.id }) });
  // ---- Abrechnung und Rechnungslauf ----
  v2({ method: 'GET', url: '/verbaende/:id/abrechnungen', schema: { params: mitId, querystring: objekt({ status: { type: 'string', maxLength: 20 } }) }, handler: (ctx, db, { params, query: { status } }) => abrechnung.abrechnungenLesen(ctx, db, { verband_id: params.id, status: status ?? null }) });
  v2({ method: 'GET', url: '/abrechnungen/:id/beleg', schema: { params: mitId }, handler: (ctx, db, { params }) => abrechnung.abrechnungBeleg(ctx, db, { id: params.id }) });
  v2({ method: 'POST', url: '/abrechnungen/:id/status', schema: { params: mitId, body: objekt({ ziel: { type: 'string', enum: ['versendet', 'eingezogen', 'bezahlt', 'storniert'] } }, ['ziel']) }, handler: (ctx, db, { params, body }) => abrechnung.abrechnungWeiter(ctx, db, { id: params.id, ziel: body.ziel }) });
  v2({ method: 'POST', url: '/abrechnungen/:id/ruecklastschrift', schema: { params: mitId }, handler: (ctx, db, { params }) => abrechnung.abrechnungRuecklastschrift(ctx, db, { id: params.id }) });
  v2({
    method: 'POST', url: '/verbaende/:id/rechnungslaeufe', status: 201, schema: { params: mitId, body: objekt({ einzug_am: datum }, ['einzug_am']) },
    handler: (ctx, db, { params, body, cfg }) => abrechnung.rechnungslaufStarten(ctx, db, { verband_id: params.id, einzug_am: body.einzug_am, kek: cfg.schluesselKek }),
  });
  v2({ method: 'GET', url: '/rechnungslaeufe/:id', schema: { params: mitId }, handler: (ctx, db, { params }) => abrechnung.rechnungslaufLesen(ctx, db, { id: params.id }) });
  v2({ method: 'POST', url: '/rechnungslaeufe/:id/einreichen', schema: { params: mitId }, handler: (ctx, db, { params, cfg }) => abrechnung.rechnungslaufEinreichen(ctx, db, { id: params.id, kek: cfg.schluesselKek }) });
  v2({ method: 'POST', url: '/rechnungslaeufe/:id/storno', schema: { params: mitId }, handler: (ctx, db, { params }) => abrechnung.rechnungslaufStornieren(ctx, db, { id: params.id }) });
  v2({ method: 'POST', url: '/forderungen/:id/ruecklastschrift', schema: { params: mitId }, handler: (ctx, db, { params }) => abrechnung.forderungRuecklastschrift(ctx, db, { id: params.id }) });
  v2({ method: 'GET', url: '/verbaende/:id/mahnungen', schema: { params: mitId }, handler: (ctx, db, { params }) => abrechnung.mahnungenExportieren(ctx, db, { verband_id: params.id }) });
  v2({ method: 'GET', url: '/verbaende/:id/klaerliste', schema: { params: mitId }, handler: (ctx, db, { params }) => abrechnung.klaerlisteLesen(ctx, db, { verband_id: params.id }) });
  v2({ method: 'POST', url: '/personen/:id/forderungen/zahlung-uebernehmen', schema: { params: mitId }, handler: (ctx, db, { params }) => abrechnung.elternZahlungUebernehmen(ctx, db, { person_id: params.id }) });
}
