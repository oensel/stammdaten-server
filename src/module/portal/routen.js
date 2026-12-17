// /v2/portal: Dashboard und Modulbuchung auf hajime-pro.de. Den Verein wählt der Header X-Verein (sonst Standardverein des Kontos).
import * as dienst from './dienst.js';
export { PORTAL_CSP, portalCsp, PORTAL_DATEIEN, portalseite } from './seite.js';

export default function routen(v2) {
  v2({ method: 'GET', url: '/portal', handler: (ctx, db) => dienst.uebersicht(ctx, db) });
  v2({
    method: 'PUT', url: '/portal/module',
    schema: { body: { type: 'object', additionalProperties: false, required: ['module', 'bestaetigt'], properties: {
      module: { type: 'array', maxItems: 10, uniqueItems: true, items: { type: 'string', pattern: '^[a-z][a-z0-9-]{1,59}$' } },
      bestaetigt: { type: 'boolean' },
    } } },
    handler: (ctx, db, { body }) => dienst.moduleSetzen(ctx, db, body),
  });
}
