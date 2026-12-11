import * as dienst from './dienst.js';

/** Brücke für den DokuMe-Import im Altcode (app.js → routes/mitglieder.js) */
export const bruecke = { sitzungsToken: dienst.sitzungsToken, guthabenAktualisieren: dienst.guthabenAktualisieren, guthabenSpeichern: dienst.guthabenSpeichern,
  pruefungenAktualisieren: dienst.pruefungenAktualisieren, pruefungenSpeichern: dienst.pruefungenSpeichern };

const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const uuid = { type: 'string', format: 'uuid' };
const kurz = { type: 'string', minLength: 1, maxLength: 200 };

/** DokuMe-Tor und Guthaben – nur für Anwendungen (Client-Credentials) */
export default function routen(v2) {
  v2({
    method: 'POST', url: '/dokume/anmelden', anwendung: true, schema: { body: objekt({ verein_id: uuid, benutzer: kurz, passwort: kurz }, ['verein_id', 'benutzer', 'passwort']) },
    handler: (ctx, db, { body, cfg }) => dienst.anmelden(ctx, db, { ...body, cfg }),
  });
  v2({
    method: 'GET', url: '/dokume/vereine', anwendung: true, schema: { querystring: objekt({ verein_id: uuid, sitzung: uuid }, ['verein_id', 'sitzung']) },
    handler: (ctx, db, { query: q, cfg }) => dienst.vereine(ctx, db, { ...q, cfg }),
  });
  v2({
    method: 'POST', url: '/dokume/aufruf', anwendung: true,
    schema: {
      body: objekt({
        verein_id: uuid, sitzung: uuid, profil: { type: 'integer', minimum: 1 }, methode: { enum: ['GET', 'POST', 'DELETE'] },
        pfad: { type: 'string', minLength: 1, maxLength: 300 }, abfrage: { type: 'object' }, body: {},
      }, ['verein_id', 'sitzung', 'methode', 'pfad']),
    },
    handler: (ctx, db, { body, cfg }) => dienst.aufruf(ctx, db, { ...body, cfg }),
  });
  v2({
    method: 'POST', url: '/dokume/abmelden', anwendung: true, schema: { body: objekt({ verein_id: uuid, sitzung: uuid }, ['verein_id', 'sitzung']) },
    handler: (ctx, db, { body }) => dienst.abmelden(ctx, db, body),
  });
  v2({
    method: 'GET', url: '/dokume/guthaben', anwendung: true, schema: { querystring: objekt({ verein_id: uuid }, ['verein_id']) },
    handler: (ctx, db, { query: q }) => dienst.guthaben(ctx, db, q),
  });
  v2({
    method: 'GET', url: '/dokume/pruefungen', anwendung: true, schema: { querystring: objekt({ verein_id: uuid }, ['verein_id']) },
    handler: (ctx, db, { query: q }) => dienst.pruefungen(ctx, db, q),
  });
  v2({
    method: 'PUT', url: '/dokume/pruefungen/:dokume_pruefung_nr/guertel', anwendung: true,
    schema: {
      params: objekt({ dokume_pruefung_nr: { type: 'string', pattern: '^[0-9]{1,15}$' } }, ['dokume_pruefung_nr']),
      body: objekt({
        verein_id: uuid,
        prueflinge: { type: 'array', maxItems: 500, items: objekt({ djb_id: { type: 'string', pattern: '^[0-9]{1,15}$' }, mit_guertel: { type: 'boolean' } }, ['djb_id', 'mit_guertel']) },
      }, ['verein_id', 'prueflinge']),
    },
    handler: (ctx, db, { params, body }) => dienst.guertelMelden(ctx, db, { ...body, dokume_pruefung_nr: params.dokume_pruefung_nr }),
  });
}
