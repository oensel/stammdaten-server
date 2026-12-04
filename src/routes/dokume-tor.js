// DokuMe-Tor: Der Stammdaten-Server ist der einzige Teil des Verbunds, der mit DokuMe (DJB-Portal) spricht.
// Apps (Client-Credentials, Scope mitglieder:abgleich, Verein freigegeben) melden ihre Benutzer hier an und lassen
// einzelne, fest freigegebene DokuMe-Aufrufe ausführen (Prüfung anlegen, Prüflinge, Prüfer, Prüfersuche).
//
//   POST /v1/dokume/anmelden   { verein_id, benutzer, passwort } → { sitzung }   (Passwort nur für die Anmeldung, nie gespeichert)
//   GET  /v1/dokume/vereine    ?verein_id=&sitzung=              → { vereine: [{ profil, name }] }
//   POST /v1/dokume/aufruf     { verein_id, sitzung, profil?, methode, pfad, query?, body? } → { ergebnis }  (MESSAGE der DokuMe-Antwort)
//   POST /v1/dokume/abmelden   { verein_id, sitzung }
//
// Das DokuMe-Token lebt nur im Speicher dieses Servers (45 Min. ohne Nutzung, weg nach Neustart) und verlässt ihn nie.
// Nie freigegeben: …/pay (Bestellen/Bezahlen bleibt ein Klick in DokuMe) und alles außerhalb der Liste unten.
import { randomUUID } from 'node:crypto';
import { fehler, forbidden } from '../errors.js';
import { pruefeAnwendungsToken } from '../auth.js';
import { DOKUME_API, dokumeAnmelden, dokumeVereine } from '../import.js';

const DAUER_MS = 45 * 60 * 1000;
const SCOPE = 'mitglieder:abgleich';

/** Freigegebene Aufrufe (Methode + Pfad unter protected.php/) */
const FREI = [
  ['GET', /^general\/access\/info$/],
  ['GET', /^licensemanager\/reviews\/host\/exams$/],
  ['POST', /^licensemanager\/reviews\/host\/exams$/],
  ['GET', /^licensemanager\/reviews\/host\/exams\/\d+$/],
  ['DELETE', /^licensemanager\/reviews\/host\/exams\/\d+$/],
  ['POST', /^licensemanager\/reviews\/host\/exams\/\d+\/positions$/],
  ['POST', /^licensemanager\/reviews\/host\/exams\/\d+\/examiner$/],
  ['GET', /^djb\/judoportal\/search\/examiner\/\[[\d,]*\]$/],
];
export const freigegeben = (methode, pfad) => !/(^|\/)pay(\/|$)/.test(pfad) && FREI.some(([m, re]) => m === methode && re.test(pfad));

/** Sitzungsspeicher (nur im Speicher) – auch für POST /mitglieder/import-dokume { sitzung } */
export function dokumeSitzungen({ jetzt = () => Date.now() } = {}) {
  const map = new Map(); // sitzung → { token, anwendung, verein_id, bis }
  return {
    anlegen(token, anwendung, vereinId) {
      const id = randomUUID();
      map.set(id, { token, anwendung, verein_id: vereinId, bis: jetzt() + DAUER_MS });
      return id;
    },
    /** Token der Sitzung oder 401 dokume_anmelden; nur für dieselbe App und denselben Verein */
    token(id, anwendung, vereinId) {
      const s = map.get(id);
      if (!s || s.bis < jetzt()) { map.delete(id); throw fehler(401, 'DokuMe-Anmeldung abgelaufen, bitte neu anmelden', 'dokume_anmelden'); }
      if (s.anwendung !== anwendung || s.verein_id !== vereinId) throw forbidden('Diese DokuMe-Sitzung gehört nicht zu dieser Anwendung', 'dokume_fremde_sitzung');
      s.bis = jetzt() + DAUER_MS;
      return s.token;
    },
    entfernen(id) { map.delete(id); },
    _groesse: () => map.size,
  };
}

export default async function dokumeTorRoutes(app) {
  const S = app.dokumeSitzungen;
  const cfg = () => ({ fetch: app.cfg.dokumeFetch || fetch, url: app.cfg.dokumeUrl || DOKUME_API });
  const kurz = { type: 'string', minLength: 1, maxLength: 200 };
  const vid = { type: 'string', format: 'uuid' };
  const sid = { type: 'string', format: 'uuid' };

  app.post('/v1/dokume/anmelden', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['verein_id', 'benutzer', 'passwort'], properties: { verein_id: vid, benutzer: kurz, passwort: kurz } } },
  }, async (req) => {
    const { anw } = await pruefeAnwendungsToken(app, req, { vereinId: req.body.verein_id, scope: SCOPE });
    const token = await dokumeAnmelden({ benutzer: req.body.benutzer.trim(), passwort: req.body.passwort, ...cfg() });
    return { sitzung: S.anlegen(token, anw.schluessel, req.body.verein_id) };
  });

  app.get('/v1/dokume/vereine', {
    schema: { querystring: { type: 'object', required: ['verein_id', 'sitzung'], properties: { verein_id: vid, sitzung: sid } } },
  }, async (req) => {
    const { anw } = await pruefeAnwendungsToken(app, req, { vereinId: req.query.verein_id, scope: SCOPE });
    const token = S.token(req.query.sitzung, anw.schluessel, req.query.verein_id);
    return { vereine: await dokumeVereine({ token, ...cfg() }) };
  });

  app.post('/v1/dokume/aufruf', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['verein_id', 'sitzung', 'methode', 'pfad'],
        properties: {
          verein_id: vid, sitzung: sid, profil: { type: 'integer', minimum: 1 }, methode: { enum: ['GET', 'POST', 'DELETE'] },
          pfad: { type: 'string', minLength: 1, maxLength: 300 }, query: { type: 'object' }, body: {},
        },
      },
    },
  }, async (req) => {
    const b = req.body;
    const { anw } = await pruefeAnwendungsToken(app, req, { vereinId: b.verein_id, scope: SCOPE });
    if (!freigegeben(b.methode, b.pfad)) throw forbidden('Dieser DokuMe-Aufruf ist nicht freigegeben', 'dokume_nicht_freigegeben');
    const token = S.token(b.sitzung, anw.schluessel, b.verein_id);
    const { fetch: f, url } = cfg();
    const u = new URL(`${url}/protected.php/${b.pfad}`);
    for (const [k, v] of Object.entries({ ...(b.query || {}), include_data: 'true' })) u.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    const headers = { authorization: `Bearer ${token}`, accept: 'application/json' };
    if (b.profil) headers['X-DOKUME-PROFILEID'] = String(b.profil);
    if (b.body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try { res = await f(u.toString(), { method: b.methode, headers, ...(b.body !== undefined ? { body: JSON.stringify(b.body) } : {}) }); }
    catch (e) { throw fehler(502, `DokuMe nicht erreichbar (${e.message})`, 'dokume_fehler'); }
    const j = await Promise.resolve(res.json()).catch(() => null);
    if (res.status === 401 || j?.MESSAGE === 'OAuth verification failed') { S.entfernen(b.sitzung); throw fehler(401, 'DokuMe-Anmeldung abgelaufen, bitte neu anmelden', 'dokume_anmelden'); }
    if (!res.ok) throw fehler(502, `DokuMe antwortet mit Status ${res.status}`, 'dokume_fehler');
    if (j && j.SUCCESS === false) throw fehler(502, `DokuMe: ${typeof j.MESSAGE === 'string' ? j.MESSAGE : 'Fehler'}`, 'dokume_abgelehnt');
    return { ergebnis: j ? j.MESSAGE ?? null : null };
  });

  app.post('/v1/dokume/abmelden', {
    schema: { body: { type: 'object', additionalProperties: false, required: ['verein_id', 'sitzung'], properties: { verein_id: vid, sitzung: sid } } },
  }, async (req) => {
    await pruefeAnwendungsToken(app, req, { vereinId: req.body.verein_id, scope: SCOPE });
    S.entfernen(req.body.sitzung);
    return { abgemeldet: true };
  });
}

