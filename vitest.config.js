import { defineConfig } from 'vitest/config';
import { workerZahl } from './test/worker-zahl.js';

// Testdateien laufen parallel; jeder Worker hat seine eigene PostgreSQL-Instanz, denn Transaktionsnummern und
// Snapshots (Abgleich) gelten instanzweit und würden sich zwischen gleichzeitig laufenden Dateien stören.
export default defineConfig({
  test: {
    include: ['test/**/*.test.js'], globalSetup: ['test/globalSetup.js'],
    testTimeout: 30000, hookTimeout: 60000, teardownTimeout: 60000,
    pool: 'forks', maxWorkers: workerZahl,
  },
});
