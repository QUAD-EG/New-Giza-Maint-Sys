// Acceptance: server/db.js (connection pragmas, migrations, transactions). Spec: NFR-5 (no silent loss), NFR-9 (no schema change needed for scale).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, migrate, tx } from '../../server/db.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'halaqa-db-'));

test('openDb creates missing parent folders and enables WAL and foreign keys', () => {
  const dir = path.join(tmp(), 'nested', 'deeper');
  const file = path.join(dir, 'app.db');
  const db = openDb(file);
  try {
    assert.ok(fs.existsSync(file));
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
    assert.equal(db.prepare('PRAGMA busy_timeout').get().timeout, 5000);
  } finally { db.close(); fs.rmSync(path.dirname(path.dirname(dir)), { recursive: true, force: true }); }
});

test('openDb(":memory:") works without WAL', () => {
  const db = openDb(':memory:');
  try { assert.notEqual(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal'); } finally { db.close(); }
});

test('migrate applies 001 once, records it, and is a no-op on second run', () => {
  const file = path.join(tmp(), 'app.db');
  const db = openDb(file);
  try {
    assert.deepEqual(migrate(db), [1]);
    assert.deepEqual(migrate(db), []);
    assert.deepEqual(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version), [1]);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    for (const t of ['users', 'halaqat', 'students', 'student_halaqa_history', 'guardians', 'student_guardians',
      'daily_records', 'memorization_entries', 'sessions', 'login_attempts', 'audit_log']) assert.ok(tables.includes(t), t);
  } finally { db.close(); }
});

test('schema constraints hold: foreign keys, ayah ranges, kind/rating enums, one open halaqa history row', () => {
  const db = openDb(':memory:');
  try {
    migrate(db);
    const now = '2026-12-06T10:00:00Z';
    assert.throws(() => db.prepare('INSERT INTO students (full_name, halaqa_id, active, created_at) VALUES (?,?,1,?)').run('x', 999, now), /FOREIGN KEY/);
    db.prepare("INSERT INTO users (username, password_hash, role, full_name, active, created_at) VALUES ('teach1','h','teacher','T',1,?)").run(now);
    db.prepare("INSERT INTO halaqat (name, teacher_id, active) VALUES ('A', 1, 1)").run();
    db.prepare("INSERT INTO students (full_name, halaqa_id, active, created_at) VALUES ('S', 1, 1, ?)").run(now);
    db.prepare("INSERT INTO daily_records (student_id, record_date, halaqa_id, attendance, recorded_by, created_at, updated_at) VALUES (1,'2026-12-06',1,'present',1,?,?)").run(now, now);
    const ins = (over) => db.prepare('INSERT INTO memorization_entries (daily_record_id, kind, start_surah, start_ayah, end_surah, end_ayah, rating, ayah_count) VALUES (?,?,?,?,?,?,?,?)')
      .run(...[1, over.kind ?? 'new', over.ss ?? 2, over.sa ?? 1, over.es ?? 2, over.ea ?? 5, over.rating ?? 'good', over.count ?? 5]);
    assert.throws(() => ins({ kind: 'other' }), /CHECK/);
    assert.throws(() => ins({ rating: 'ممتاز' }), /CHECK/);
    assert.throws(() => ins({ ss: 115 }), /CHECK/);
    assert.throws(() => ins({ ss: 2, sa: 5, ea: 1 }), /CHECK/, 'end before start in same surah');
    assert.throws(() => db.prepare("INSERT INTO daily_records (student_id, record_date, halaqa_id, attendance, recorded_by, created_at, updated_at) VALUES (1,'2026-12-06',1,'present',1,?,?)").run(now, now), /UNIQUE/, 'one record per student per date');
    db.prepare("INSERT INTO student_halaqa_history (student_id, halaqa_id, from_date) VALUES (1,1,'2026-12-01')").run();
    assert.throws(() => db.prepare("INSERT INTO student_halaqa_history (student_id, halaqa_id, from_date) VALUES (1,1,'2026-12-02')").run(), /UNIQUE/, 'one open assignment');
  } finally { db.close(); }
});

test('tx commits on success and rolls back on error (no partial writes)', () => {
  const db = openDb(':memory:');
  try {
    migrate(db);
    const ins = () => db.prepare("INSERT INTO users (username, password_hash, role, full_name, active, created_at) VALUES (?,?,'teacher','T',1,'2026-01-01T00:00:00Z')");
    assert.equal(tx(db, () => { ins().run('ok1', 'h'); return 42; }), 42);
    assert.throws(() => tx(db, () => { ins().run('partial', 'h'); throw new Error('boom'); }), /boom/);
    const names = db.prepare('SELECT username FROM users ORDER BY username').all().map((r) => r.username);
    assert.deepEqual(names, ['ok1']);
    db.exec('SELECT 1'); // connection still usable after rollback
  } finally { db.close(); }
});
