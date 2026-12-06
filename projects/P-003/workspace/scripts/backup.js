// Consistent backup via VACUUM INTO into BACKUP_DIR/app-YYYY-MM-DD.db; keeps the newest 30.
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { openDb } from '../server/db.js';

const cfg = loadConfig();
fs.mkdirSync(cfg.backupDir, { recursive: true });
const file = path.resolve(cfg.backupDir, `app-${new Date().toISOString().slice(0, 10)}.db`);
if (fs.existsSync(file)) fs.rmSync(file);
const db = openDb(cfg.dbPath);
db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
db.close();
const old = fs.readdirSync(cfg.backupDir).filter((f) => /^app-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -30);
for (const f of old) fs.rmSync(path.join(cfg.backupDir, f));
console.log('backup written');
