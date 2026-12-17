// Zahl der parallelen Testprozesse; jeder bekommt eine eigene PostgreSQL-Instanz (siehe globalSetup.js).
// TEST_WORKER überschreibt sie (z. B. 1 zum Eingrenzen eines Fehlers).
import os from 'node:os';

export const workerZahl = Number(process.env.TEST_WORKER) || Math.max(1, Math.min(6, Math.floor(os.availableParallelism() / 2)));
