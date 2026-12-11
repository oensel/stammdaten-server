import { appBauen } from './app.js';

import { konfigurationLaden } from './config.js';
import { poolErzeugen } from './db.js';
import { verlangeAktuellesSchema } from './migrate.js';

const pruefPool = poolErzeugen(konfigurationLaden().databaseUrl);
await verlangeAktuellesSchema(pruefPool);
await pruefPool.end();
const app = await appBauen({ logger: true });
await app.listen({ port: app.cfg.port, host: app.cfg.host });
const zu = async () => { await app.close(); process.exit(0); };
process.on('SIGINT', zu);
process.on('SIGTERM', zu);
