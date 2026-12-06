import http from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { loadConfig } from './config.js';
import { openDb, migrate } from './db.js';
import { createHandler } from './router.js';
import { purgeOld } from './audit.js';
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import halaqaRoutes from './routes/halaqat.js';
import studentRoutes from './routes/students.js';
import guardianRoutes from './routes/guardians.js';
import recordRoutes from './routes/records.js';
import reportRoutes from './routes/reports.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// Builds the HTTP server without listening. config: see config.js (+ optional clock(), log()).
export function createApp(config) {
  const db = openDb(config.dbPath);
  migrate(db);
  const tick = () => purgeOld(db, config.clock ? config.clock() : new Date());
  tick();
  const timer = setInterval(tick, 3600e3);
  timer.unref();
  const routes = [...authRoutes, ...userRoutes, ...halaqaRoutes, ...studentRoutes, ...guardianRoutes, ...recordRoutes, ...reportRoutes];
  const handler = createHandler({ routes, db, config, publicDir: path.join(ROOT, 'public') });
  const server = http.createServer((req, res) => { handler(req, res); });
  server.on('close', () => { clearInterval(timer); try { db.close(); } catch { /* already closed */ } });
  return { server, db };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = { ...loadConfig(), log: (...a) => console.error(...a) };
  const { server } = createApp(config);
  server.listen(config.port, () => console.log(`listening on :${config.port}`));
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
