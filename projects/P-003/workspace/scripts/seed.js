// Creates the first director from env SEED_DIRECTOR_USER / SEED_DIRECTOR_PASSWORD. Idempotent.
import { loadConfig } from '../server/config.js';
import { openDb, migrate } from '../server/db.js';
import { packPassword } from '../server/auth.js';

const user = process.env.SEED_DIRECTOR_USER;
const pass = process.env.SEED_DIRECTOR_PASSWORD;
if (!user || !pass || pass.length < 10) {
  console.error('Set SEED_DIRECTOR_USER and SEED_DIRECTOR_PASSWORD (>= 10 chars)');
  process.exit(1);
}
const cfg = loadConfig();
const db = openDb(cfg.dbPath);
migrate(db);
if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(user)) {
  console.log('director already exists');
} else {
  db.prepare("INSERT INTO users (username, password_hash, role, full_name, active, created_at) VALUES (?,?,'director',?,1,?)")
    .run(user, packPassword(pass), user, new Date().toISOString());
  console.log('director created');
}
db.close();
