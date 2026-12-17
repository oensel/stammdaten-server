import * as dienst from './dienst.js';
import * as lernzugang from './lernzugang.js';

const uuid = { type: 'string', format: 'uuid' };
const objekt = (properties, required = []) => ({ type: 'object', additionalProperties: false, required, properties });
const BASIS = '/vereine/:verein_id/zugehoerigkeiten';
const QR = '/vereine/:verein_id/qr-codes';
const mitVerein = objekt({ verein_id: uuid }, ['verein_id']);
const token = { type: 'string', minLength: 20, maxLength: 200 };
const name = { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' };

/** Brücke für den DokuMe-Import (routes/mitglieder.js, Altcode): Import-Auftrag der Registrierung einlösen */
export const bruecke = { importAuftragEinloesen: dienst.importAuftragEinloesen, moduleHerkuenfte: dienst.moduleHerkuenfte };
export { anmeldeseite } from './seite.js';

export default function routen(v2) {
  v2({ method: 'GET', url: '/ich', handler: (ctx, db) => dienst.ichLesen(ctx, db) });
  v2({
    method: 'POST', url: '/dokume/import-auftrag', ohneAnsicht: true, schema: { body: objekt({ verein_id: uuid }, ['verein_id']) },
    handler: (ctx, db, { body }) => dienst.dokumeImportAuftrag(ctx, db, body),
  });
  v2({
    method: 'GET', url: '/dokume/import-stand', schema: { querystring: objekt({ verein_id: uuid }, ['verein_id']) },
    handler: (ctx, db, { query: q }) => dienst.dokumeImportStand(ctx, db, q),
  });
  v2({
    method: 'POST', url: '/zugehoerigkeiten', ohneAnsicht: true, status: 201, schema: { body: objekt({ token }, ['token']) },
    handler: (ctx, db, { body }) => dienst.zugehoerigkeitAnfragen(ctx, db, body),
  });
  v2({
    method: 'POST', url: '/auth/zugehoerigkeit-anfragen', status: 201, oeffentlich: true,
    schema: { body: objekt({ token, benutzername: { type: 'string', minLength: 1, maxLength: 200 }, passwort: { type: 'string', minLength: 1, maxLength: 200 } }, ['token', 'benutzername', 'passwort']) },
    handler: (ctx, db, { body, cfg }) => dienst.anfragenMitPasswort(ctx, db, { ...body, cfg }),
  });
  v2({
    method: 'POST', url: '/auth/registrieren', status: 201, oeffentlich: true,
    schema: {
      body: objekt({
        token, benutzername: { type: 'string', minLength: 3, maxLength: 60, pattern: '^[A-Za-z0-9._-]+$' },
        vorname: name, nachname: name, passwort: { type: 'string', maxLength: 200 },
      }, ['token', 'benutzername', 'vorname', 'nachname', 'passwort']),
    },
    handler: (ctx, db, { body, cfg }) => dienst.registrieren(ctx, db, { ...body, nurDokume: cfg.nurDokumeRegistrierung }),
  });
  const profil = { type: 'integer', minimum: 1 };
  v2({
    method: 'POST', url: '/registrierung/start', status: 201, oeffentlich: true,
    schema: { body: objekt({ anwendung: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,59}$' }, benutzername: { type: 'string', minLength: 3, maxLength: 60, pattern: '^[A-Za-z0-9._@-]+$' }, passwort: { type: 'string', maxLength: 200 } }, ['anwendung', 'benutzername', 'passwort']) },
    handler: (ctx, db, { body }) => dienst.registrierungStarten(ctx, db, body),
  });
  v2({
    method: 'GET', url: '/registrierung/stand', oeffentlich: true, schema: { querystring: objekt({ auftrag: token }, ['auftrag']) },
    handler: (ctx, db, { query: q }) => dienst.registrierungStand(ctx, db, q),
  });
  v2({
    method: 'POST', url: '/registrierung/dokume', status: 201, oeffentlich: true,
    schema: {
      body: objekt({
        auftrag: token,
        person: objekt({ dokume_benutzer_id: { type: ['string', 'integer'] }, vorname: { type: 'string', maxLength: 100 }, nachname: { type: 'string', maxLength: 100 } }, ['dokume_benutzer_id']),
        // neu: alle Vereine des DokuMe-Kontos mit eigener Rolle + Stammverein; alt (eine Erweiterung vor 0.2): verein + administrator
        vereine: { type: 'array', minItems: 1, maxItems: 50, items: objekt({ profil, name: { type: 'string', minLength: 1, maxLength: 200 }, vereinsnummer: { type: ['string', 'null'], maxLength: 40 }, lv: { type: ['string', 'null'], maxLength: 20 }, administrator: { type: 'boolean' } }, ['profil', 'name', 'administrator']) },
        stammverein: profil,
        verein: objekt({ profil, name: { type: 'string', minLength: 1, maxLength: 200 }, vereinsnummer: { type: ['string', 'null'], maxLength: 40 }, lv: { type: ['string', 'null'], maxLength: 20 } }, ['profil', 'name']),
        administrator: { type: 'boolean' },
        konto_vereine: { type: 'array', minItems: 1, maxItems: 500, items: { type: 'object', required: ['profil'], properties: { profil, name: { type: 'string', maxLength: 200 } } } },
      }, ['auftrag', 'person', 'konto_vereine']),
    },
    handler: (ctx, db, { body, cfg, konten }) => dienst.registrierungAusDokume(ctx, db, body, { cfg, konten }),
  });
  // Passwort vergessen über DokuMe: Start (Auftrag für die Erweiterung, die wie bei der Registrierung POST /registrierung/dokume schickt;
  // Stand über GET /registrierung/stand) und Abbruch per Mail-Link. Aktivierung nach Frist: träge in /auth/login.
  v2({
    method: 'POST', url: '/passwort-vergessen/dokume', status: 201, oeffentlich: true, schema: { body: objekt({ passwort_neu: { type: 'string', maxLength: 200 } }, ['passwort_neu']) },
    handler: (ctx, db, { body }) => dienst.passwortZuruecksetzenStarten(ctx, db, { passwort: body.passwort_neu }),
  });
  v2({
    method: 'POST', url: '/passwort-vergessen/dokume/abbrechen', oeffentlich: true, schema: { body: objekt({ token }, ['token']) },
    handler: (ctx, db, { body }) => dienst.dokumeZuruecksetzenAbbrechen(ctx, db, body),
  });
  v2({
    method: 'POST', url: '/auth/konto-bestaetigen', oeffentlich: true, schema: { body: objekt({ token, passwort_neu: { type: 'string', maxLength: 200 } }, ['token', 'passwort_neu']) },
    handler: (ctx, db, { body, konten }) => dienst.kontoBestaetigen(ctx, db, { ...body, sitzungenBeenden: konten.sitzungenBeenden }),
  });
  v2({
    method: 'POST', url: QR, status: 201,
    schema: { params: mitVerein, body: objekt({ gueltig_tage: { type: 'integer', minimum: 1, maximum: 365 } }) },
    handler: (ctx, db, { params, body }) => dienst.qrCodeAnlegen(ctx, db, { ...params, ...body }),
  });
  v2({ method: 'GET', url: QR, schema: { params: mitVerein }, handler: (ctx, db, { params }) => dienst.qrCodesLesen(ctx, db, params) });
  v2({
    method: 'POST', url: `${QR}/:id/widerrufen`, schema: { params: objekt({ verein_id: uuid, id: uuid }, ['verein_id', 'id']) },
    handler: (ctx, db, { params }) => dienst.qrCodeWiderrufen(ctx, db, params),
  });
  v2({
    method: 'GET', url: BASIS,
    schema: {
      params: objekt({ verein_id: uuid }, ['verein_id']),
      querystring: objekt({ status: { type: 'string', enum: ['angefragt', 'freigegeben', 'abgelehnt', 'gesperrt'] } }),
    },
    handler: (ctx, db, { params, query }) => dienst.zugehoerigkeitenLesen(ctx, db, { verein_id: params.verein_id, status: query.status }),
  });
  v2({
    method: 'PATCH', url: `${BASIS}/:id`, ifMatch: true,
    schema: {
      params: objekt({ verein_id: uuid, id: uuid }, ['verein_id', 'id']),
      body: objekt({ entscheidung: { type: 'string', enum: ['freigeben', 'ablehnen', 'entziehen'] }, grund: { type: 'string', maxLength: 500 } }, ['entscheidung']),
    },
    handler: (ctx, db, { params, body, version }) => dienst.zugehoerigkeitEntscheiden(ctx, db, { ...params, ...body, version }),
  });
  // Zentrale Anmeldung (docs/zentrale-anmeldung.md)
  const client = { type: 'string', pattern: '^[a-z][a-z0-9-]{1,59}$' };
  const redirectUri = { type: 'string', minLength: 1, maxLength: 300 };
  const pkce = { type: 'string', pattern: '^[A-Za-z0-9_-]{43,128}$' };
  v2({
    method: 'GET', url: '/anmeldung/client', oeffentlich: true, schema: { querystring: objekt({ client, redirect_uri: redirectUri }, ['client', 'redirect_uri']) },
    handler: (ctx, db, { query: q }) => dienst.anmeldeClientLesen(ctx, db, q),
  });
  v2({
    method: 'POST', url: '/anmeldung/code', ohneAnsicht: true, status: 201,
    schema: { body: objekt({ client, redirect_uri: redirectUri, code_challenge: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' }, code_challenge_method: { type: 'string', enum: ['S256'] } }, ['client', 'redirect_uri']) },
    handler: (ctx, db, { body, konten }) => dienst.anmeldeCodeErzeugen(ctx, db, body, konten),
  });
  v2({
    method: 'POST', url: '/anmeldung/token', oeffentlich: true,
    schema: { body: objekt({ client, code: token, redirect_uri: redirectUri, code_verifier: pkce, client_secret: { type: 'string', minLength: 1, maxLength: 200 } }, ['client', 'code', 'redirect_uri']) },
    handler: (ctx, db, { body, konten }) => dienst.anmeldeCodeEinloesen(ctx, db, body, konten),
  });
  v2({ method: 'GET', url: '/pruefer-pin', handler: (ctx, db, { konten }) => dienst.prueferPinLesen(ctx, db, {}, konten) });
  v2({
    method: 'PUT', url: '/pruefer-pin', ohneAnsicht: true, schema: { body: objekt({ pin: { type: 'string', maxLength: 20 }, passwort: { type: 'string', minLength: 1, maxLength: 200 } }, ['pin', 'passwort']) },
    handler: (ctx, db, { body }) => dienst.prueferPinSetzen(ctx, db, body),
  });
  v2({
    method: 'GET', url: '/vereine/:verein_id/pruefer', schema: { params: mitVerein },
    handler: (ctx, db, { params, konten }) => dienst.prueferDesVereins(ctx, db, params, konten),
  });
  const scope = { type: 'string', pattern: '^[a-z_]+:[a-z_]+$' };
  const anwendung = {
    name: { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' }, scopes: { type: 'array', items: scope, uniqueItems: true }, client_scopes: { type: 'array', items: scope, uniqueItems: true },
    lizenz_arten: { type: ['array', 'null'], items: { type: 'string', maxLength: 60 } }, redirect_uris: { type: 'array', items: { type: 'string', format: 'uri', maxLength: 300 } },
    port: { type: ['integer', 'null'], minimum: 1, maximum: 65535 }, url: { type: ['string', 'null'], format: 'uri', maxLength: 300 },
  };
  const schluessel = { type: 'string', pattern: '^[a-z][a-z0-9-]{1,59}$' };
  v2({ method: 'GET', url: '/anwendungen', handler: (ctx, db) => dienst.anwendungenLesen(ctx, db) });
  v2({ method: 'GET', url: '/anwendungen/umschalter', oeffentlich: true, handler: (ctx, db) => dienst.umschalterLesen(ctx, db) });
  v2({
    method: 'POST', url: '/anwendungen', ohneAnsicht: true, status: 201, schema: { body: objekt({ ...anwendung, schluessel }, ['schluessel', 'name']) },
    handler: (ctx, db, { body }) => dienst.anwendungAnlegen(ctx, db, body),
  });
  v2({
    method: 'PATCH', url: '/anwendungen/:schluessel', ohneAnsicht: true,
    schema: { params: objekt({ schluessel }, ['schluessel']), body: { ...objekt({ ...anwendung, aktiv: { type: 'boolean' } }), minProperties: 1 } },
    handler: (ctx, db, { params, body }) => dienst.anwendungAendern(ctx, db, { schluessel: params.schluessel, aenderung: body }),
  });
  for (const [method, freigeben] of [['PUT', true], ['DELETE', false]]) {
    v2({
      method, url: '/anwendungen/:schluessel/vereine/:verein_id', ohneAnsicht: true, schema: { params: objekt({ schluessel, verein_id: uuid }, ['schluessel', 'verein_id']) },
      handler: (ctx, db, { params }) => dienst.freigabeSetzen(ctx, db, { schluessel: params.schluessel, verein_id: params.verein_id, freigeben }),
    });
  }
  // Lernzugang (lernzugang.js): Einladung durch eine Anwendung, Einlösen öffentlich (der Link ist der Nachweis)
  v2({
    method: 'POST', url: '/lernzugang/einladungen', status: 202, anwendung: true,
    schema: {
      body: objekt({
        verein_id: uuid, email: { type: 'string', format: 'email', maxLength: 200 }, anrede: { type: 'string', enum: ['direkt', 'eltern'] },
        empfaenger_id: { anyOf: [uuid, { type: 'null' }] }, elternteil_id: { anyOf: [uuid, { type: 'null' }] },
        kinder_ids: { type: 'array', maxItems: 10, uniqueItems: true, items: uuid },
        versand: { type: 'string', enum: ['mail', 'link'] },
      }, ['verein_id', 'email', 'anrede', 'kinder_ids']),
    },
    handler: (ctx, db, { body, cfg, fremd }) => lernzugang.einladen(ctx, db, body, { cfg, fremd }),
  });
  v2({
    method: 'POST', url: '/auth/lernzugang-einloesen', oeffentlich: true,
    schema: {
      body: objekt({
        token: { type: 'string', minLength: 10, maxLength: 200 }, client_id: { type: 'string', maxLength: 100 }, client_typ: { type: 'string', enum: ['web', 'app'] },
        geraet: objekt({ id: uuid, name: { type: 'string', maxLength: 100 }, typ: { type: 'string', enum: ['pc', 'phone', 'tablet'] } }),
      }, ['token', 'client_id']),
    },
    handler: (ctx, db, { body, cfg, fremd }) => lernzugang.einloesen(ctx, db, body, { cfg, fremd }),
  });
}
