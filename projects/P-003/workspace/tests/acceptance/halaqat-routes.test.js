// Acceptance: halaqa management (routes/halaqat.js, services/halaqat.js). Spec: FR-10, FR-11 (teacher scope), US-7 AC-7.3, edge: teacher reassignment.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, ENTRY } from './setup.js';
import { todayIn } from '../../server/time.js';

test('FR-10: teacher lists only own halaqa; director lists all with teacher and student_count', async () => {
  const w = await setup();
  try {
    const t = w.app.client(); await t.login('teacher1');
    const mine = (await t.get('/api/halaqat')).json.halaqat;
    assert.deepEqual(mine.map((h) => h.id), [w.hA]);
    assert.equal(mine[0].teacher.id, w.t1);
    const all = (await w.d.get('/api/halaqat')).json.halaqat;
    assert.deepEqual(all.map((h) => h.id), [w.hA, w.hB]);
    const a = all.find((h) => h.id === w.hA);
    assert.equal(a.student_count, 1); assert.equal(a.active, true); assert.equal(a.teacher.full_name, 'name-teacher1');
  } finally { await w.app.close(); }
});

test('admin: create halaqa validation (name length, teacher_id, unknown key, duplicate name -> 409 on field name)', async () => {
  const w = await setup();
  try {
    const d = w.d;
    const ok = await d.post('/api/halaqat', { name: '  C  ', teacher_id: w.t1 });
    assert.equal(ok.status, 201); assert.ok(Number.isInteger(ok.json.id));
    const stored = w.app.db.prepare('SELECT name FROM halaqat WHERE id = ?').get(ok.json.id);
    assert.equal(stored.name, 'C', 'name is trimmed');
    assert.equal((await d.post('/api/halaqat', { name: '', teacher_id: w.t1 })).json.error.field, 'name');
    assert.equal((await d.post('/api/halaqat', { name: 'x'.repeat(81), teacher_id: w.t1 })).json.error.field, 'name');
    assert.equal((await d.post('/api/halaqat', { name: 'Y' })).json.error.field, 'teacher_id');
    assert.equal((await d.post('/api/halaqat', { name: 'Y', teacher_id: w.t1, color: 'red' })).json.error.field, 'color');
    const dup = await d.post('/api/halaqat', { name: 'A', teacher_id: w.t2 });
    assert.equal(dup.status, 409); assert.equal(dup.json.error.field, 'name');
    assert.equal(w.app.db.prepare("SELECT COUNT(*) c FROM halaqat WHERE name = 'A'").get().c, 1);
  } finally { await w.app.close(); }
});

test('admin: halaqa teacher must be an existing active teacher (inactive user refused)', async () => {
  const w = await setup();
  try {
    const u = (await w.d.post('/api/users', { username: 'gone', password: 'password-12345', role: 'teacher', full_name: 'Gone' })).json.id;
    assert.equal((await w.d.patch(`/api/users/${u}`, { active: false })).status, 200);
    const r = await w.d.post('/api/halaqat', { name: 'Z', teacher_id: u });
    assert.equal(r.status, 400); assert.equal(r.json.error.field, 'teacher_id');
  } finally { await w.app.close(); }
});

test('FR-10 (spec gap check): a halaqa teacher must have role teacher, not director', async () => {
  // Spec FR-10 and US-1 make the halaqa teacher the owner of records. Assigning a director account
  // as halaqa teacher is not what the spec describes. Expected: 400 on field teacher_id.
  const w = await setup();
  try {
    const directorId = (await w.d.get('/api/auth/me')).json.id;
    const r = await w.d.post('/api/halaqat', { name: 'D', teacher_id: directorId });
    assert.equal(r.status, 400, `got ${r.status}`); assert.equal(r.json.error.field, 'teacher_id');
  } finally { await w.app.close(); }
});

test('admin: PATCH halaqa rename, deactivate, bad types, unknown key, missing id', async () => {
  const w = await setup();
  try {
    const d = w.d;
    assert.equal((await d.patch(`/api/halaqat/${w.hA}`, { name: 'A-renamed' })).status, 200);
    assert.equal(w.app.db.prepare('SELECT name FROM halaqat WHERE id = ?').get(w.hA).name, 'A-renamed');
    assert.equal((await d.patch(`/api/halaqat/${w.hA}`, { active: false })).status, 200);
    const inactive = (await d.get('/api/halaqat')).json.halaqat.find((h) => h.id === w.hA);
    assert.equal(inactive.active, false);
    assert.equal((await d.patch(`/api/halaqat/${w.hA}`, { active: 'no' })).json.error.field, 'active');
    assert.equal((await d.patch(`/api/halaqat/${w.hA}`, { name: 'x'.repeat(81) })).json.error.field, 'name');
    assert.equal((await d.patch(`/api/halaqat/${w.hA}`, { foo: 1 })).json.error.field, 'foo');
    assert.equal((await d.patch(`/api/halaqat/${w.hA}`, { teacher_id: 99999 })).json.error.field, 'teacher_id');
    assert.equal((await d.patch('/api/halaqat/0', { name: 'Z' })).status, 404);
    assert.equal((await d.patch('/api/halaqat/abc', { name: 'Z' })).status, 404);
    assert.equal((await d.patch('/api/halaqat/99999', {})).status, 404);
  } finally { await w.app.close(); }
});

test('AC-7.3 / reassignment: moving halaqa to another teacher moves list scope and record write access', async () => {
  const t = new Date('2026-12-06T10:00:00Z');
  const w = await setup({ clock: () => t });
  try {
    const today = todayIn(t);
    const t1 = w.app.client(); await t1.login('teacher1');
    const t2 = w.app.client(); await t2.login('teacher2');
    assert.equal((await t1.put(`/api/students/${w.s1}/daily/${today}`, { attendance: 'present', entries: [ENTRY] })).status, 200);
    assert.equal((await w.d.patch(`/api/halaqat/${w.hA}`, { teacher_id: w.t2 })).status, 200);
    assert.deepEqual((await t2.get('/api/halaqat')).json.halaqat.map((h) => h.id), [w.hA, w.hB]);
    assert.deepEqual((await t1.get('/api/halaqat')).json.halaqat, []);
    assert.equal((await t1.get(`/api/halaqat/${w.hA}/daily`)).status, 403);
    assert.equal((await t1.put(`/api/students/${w.s1}/daily/${today}`, { attendance: 'absent', entries: [] })).status, 403);
    assert.equal((await t2.put(`/api/students/${w.s1}/daily/${today}`, { attendance: 'absent', entries: [] })).status, 200);
    assert.equal((await t1.get(`/api/reports/monthly/${w.hA}?month=2026-12`)).status, 403);
  } finally { await w.app.close(); }
});

test('auth: teacher cannot create or patch halaqat; anonymous gets 401', async () => {
  const w = await setup();
  try {
    const t1 = w.app.client(); await t1.login('teacher1');
    assert.equal((await t1.post('/api/halaqat', { name: 'Q', teacher_id: w.t1 })).status, 403);
    assert.equal((await t1.patch(`/api/halaqat/${w.hA}`, { name: 'Q' })).status, 403);
    assert.equal((await w.app.client().get('/api/halaqat')).status, 401);
    assert.equal(w.app.db.prepare("SELECT name FROM halaqat WHERE id = ?").get(w.hA).name, 'A');
  } finally { await w.app.close(); }
});
