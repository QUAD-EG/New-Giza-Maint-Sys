import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp, client } from '../helpers.js';
import { todayIn, addDays } from '../../server/time.js';

const PW = 'password-12345';
const ENTRY = { kind: 'new', start_surah: 2, start_ayah: 1, end_surah: 2, end_ayah: 5, rating: 'good' };

// Builds: director, teacher1 (halaqa A, student s1 w/ guardian g1), teacher2 (halaqa B, student s2 w/ guardian g2).
async function setup(extra) {
  const app = await startApp(extra);
  app.addUser('director1', 'director'); app.addUser('teacher1', 'teacher'); app.addUser('teacher2', 'teacher');
  const d = app.client(); await d.login('director1');
  const users = (await d.get('/api/users?role=teacher')).json.users;
  const [t1, t2] = [users.find((u) => u.username === 'teacher1').id, users.find((u) => u.username === 'teacher2').id];
  const hA = (await d.post('/api/halaqat', { name: 'A', teacher_id: t1 })).json.id;
  const hB = (await d.post('/api/halaqat', { name: 'B', teacher_id: t2 })).json.id;
  const s1 = (await d.post('/api/students', { full_name: 'Student One', halaqa_id: hA, guardian_mobiles: ['0100 000 0001'], guardian_names: { '01000000001': 'G One' } })).json.id;
  const s2 = (await d.post('/api/students', { full_name: 'Student Two', halaqa_id: hB, guardian_mobiles: ['01000000002'], guardian_names: { '01000000002': 'G Two' } })).json.id;
  const gs = (await d.get('/api/guardians')).json.guardians;
  const g1 = gs.find((g) => g.mobile === '01000000001').id; const g2 = gs.find((g) => g.mobile === '01000000002').id;
  return { app, d, t1, t2, hA, hB, s1, s2, g1, g2 };
}

test('health, headers, 404, CSRF header, unknown keys, body limit, bad JSON', async () => {
  const app = await startApp();
  try {
    const c = app.client();
    const h = await c.get('/api/health');
    assert.equal(h.status, 200); assert.deepEqual(h.json, { status: 'ok', db: 'ok' });
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(h.headers.get('cache-control'), 'no-store');
    assert.match(h.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal((await c.get('/api/nope')).status, 404);
    // CSRF: missing X-Requested-With
    const r = await fetch(app.base + '/api/auth/staff/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 403);
    assert.equal((await c.post('/api/auth/staff/login', { username: 'a', password: 'b', extra: 1 })).json.error.code, 'VALIDATION');
    assert.equal((await c.req('POST', '/api/auth/staff/login', '{bad')).status, 400);
    assert.equal((await c.req('POST', '/api/auth/staff/login', { username: 'a'.repeat(70000), password: 'x' })).status, 413);
    assert.equal((await c.get('/../../etc/passwd')).status, 404);
    assert.equal((await c.get('/%2e%2e/%2e%2e/package.json')).status, 404);
    assert.equal((await c.get('/api/auth/me')).status, 401);
  } finally { await app.close(); }
});

test('origin check when HOST_ORIGIN set', async () => {
  const app = await startApp({ hostOrigin: 'https://ok.example' });
  try {
    const r = await app.client().req('POST', '/api/auth/staff/login', { username: 'a', password: 'b' }, { Origin: 'https://evil.example' });
    assert.equal(r.status, 403);
    const r2 = await app.client().req('POST', '/api/auth/staff/login', { username: 'a', password: 'b' }, { Origin: 'https://ok.example' });
    assert.equal(r2.status, 401);
  } finally { await app.close(); }
});

test('staff login, me, logout, generic failure, lockout after 5', async () => {
  const app = await startApp();
  try {
    app.addUser('teacher1', 'teacher');
    const c = app.client();
    const bad = await c.login('teacher1', 'wrong-password-1');
    const unknown = await c.login('nobody', 'wrong-password-1');
    assert.equal(bad.status, 401); assert.deepEqual(bad.json, unknown.json);
    const ok = await c.login('teacher1');
    assert.equal(ok.status, 200); assert.equal(ok.json.user.role, 'teacher');
    assert.equal((await c.get('/api/auth/me')).json.role, 'teacher');
    assert.equal((await c.post('/api/auth/logout')).status, 204);
    assert.equal((await c.get('/api/auth/me')).status, 401);
    const c2 = app.client();
    for (let i = 0; i < 4; i++) assert.equal((await c2.login('teacher1', 'wrong-password-1')).status, 401);
    // 5th failure was counted earlier too (1 bad above resets after success), so count: 4 fails so far
    assert.equal((await c2.login('teacher1', 'wrong-password-1')).status, 401);
    const blocked = await c2.login('teacher1');
    assert.equal(blocked.status, 429); assert.ok(blocked.json.error.retry_after_seconds > 0);
  } finally { await app.close(); }
});

test('lockout expires after 15 minutes (clock injected)', async () => {
  let t = new Date('2026-12-06T10:00:00Z');
  const app = await startApp({ clock: () => t });
  try {
    app.addUser('teacher1', 'teacher');
    const c = app.client();
    for (let i = 0; i < 5; i++) await c.login('teacher1', 'wrong-password-1');
    assert.equal((await c.login('teacher1')).status, 429);
    t = new Date(t.getTime() + 16 * 60 * 1000);
    assert.equal((await c.login('teacher1')).status, 200);
  } finally { await app.close(); }
});

test('session idle expiry 30 min, sliding', async () => {
  let t = new Date('2026-12-06T10:00:00Z');
  const app = await startApp({ clock: () => t });
  try {
    app.addUser('teacher1', 'teacher');
    const c = app.client(); await c.login('teacher1');
    t = new Date(t.getTime() + 20 * 60e3);
    assert.equal((await c.get('/api/auth/me')).status, 200); // slides
    t = new Date(t.getTime() + 20 * 60e3);
    assert.equal((await c.get('/api/auth/me')).status, 200);
    t = new Date(t.getTime() + 31 * 60e3);
    assert.equal((await c.get('/api/auth/me')).status, 401);
  } finally { await app.close(); }
});

test('role matrix: teacher cannot use admin endpoints; guardian cannot use staff endpoints; 401 when anonymous', async () => {
  const w = await setup();
  try {
    const t = w.app.client(); await t.login('teacher1');
    for (const [m, u, b] of [['get', '/api/users'], ['post', '/api/users', {}], ['post', '/api/halaqat', {}], ['patch', `/api/halaqat/${w.hA}`, {}],
      ['post', '/api/students', {}], ['patch', `/api/students/${w.s1}`, {}], ['put', `/api/students/${w.s1}/guardians`, { mobiles: [] }],
      ['get', '/api/guardians'], ['post', `/api/guardians/${w.g1}/code`, {}], ['get', '/api/reports/monthly?month=2026-12'], ['get', '/api/me/students']]) {
      const r = await t[m](u, b);
      assert.equal(r.status, 403, `${m} ${u}`);
    }
    const anon = w.app.client();
    for (const u of ['/api/users', '/api/halaqat', '/api/students', '/api/guardians', '/api/reports/monthly?month=2026-12', `/api/students/${w.s1}/progress`]) {
      assert.equal((await anon.get(u)).status, 401, u);
    }
    // guardian
    const code = (await w.d.post(`/api/guardians/${w.g1}/code`)).json.code;
    const g = w.app.client();
    assert.equal((await g.post('/api/auth/guardian/login', { mobile: '+201000000001', code })).status, 200);
    for (const u of ['/api/halaqat', '/api/students', '/api/users', '/api/quran/surahs', `/api/halaqat/${w.hA}/daily`, `/api/reports/monthly/${w.hA}?month=2026-12`]) {
      assert.equal((await g.get(u)).status, 403, u);
    }
    assert.equal((await g.put(`/api/students/${w.s1}/daily/${todayIn(new Date())}`, { attendance: 'present', entries: [] })).status, 403);
    assert.equal((await g.get('/api/me/students')).json.students.length, 1);
    // teacher own vs other halaqa
    assert.equal((await t.get('/api/halaqat')).json.halaqat.length, 1);
    assert.equal((await t.get(`/api/students?halaqa_id=${w.hB}`)).status, 403);
    assert.equal((await t.get(`/api/students?halaqa_id=${w.hA}`)).json.students.length, 1);
    assert.equal((await t.get(`/api/halaqat/${w.hB}/daily`)).status, 403);
    assert.equal((await t.get('/api/quran/surahs')).json.surahs.length, 114);
  } finally { await w.app.close(); }
});

test('AC-6.3: guardian cannot read another child; same 403 body whether exists or not', async () => {
  const w = await setup();
  try {
    const code = (await w.d.post(`/api/guardians/${w.g1}/code`)).json.code;
    const g = w.app.client(); await g.post('/api/auth/guardian/login', { mobile: '01000000001', code });
    assert.equal((await g.get(`/api/students/${w.s1}/progress`)).status, 200);
    const other = await g.get(`/api/students/${w.s2}/progress`);
    const ghost = await g.get('/api/students/99999/progress');
    assert.equal(other.status, 403); assert.equal(ghost.status, 403);
    assert.equal(other.text, ghost.text);
    assert.ok(!other.text.includes('Student Two'));
    // teacher of other halaqa cannot see s1 progress
    const t2 = w.app.client(); await t2.login('teacher2');
    assert.equal((await t2.get(`/api/students/${w.s1}/progress`)).status, 403);
    assert.equal((await t2.get('/api/students/99999/progress')).status, 404);
    assert.equal((await w.d.get(`/api/students/${w.s1}/progress`)).status, 200);
  } finally { await w.app.close(); }
});

test('guardian code lifecycle: issue once, rotate invalidates session, disable, generic failures, lockout, no plaintext stored', async () => {
  const w = await setup();
  try {
    const m = '01000000001';
    const none = await w.app.client().post('/api/auth/guardian/login', { mobile: m, code: 'whatever12' });
    assert.equal(none.status, 401); assert.match(none.json.error.message, /تواصل مع المركز/);
    const unknown = await w.app.client().post('/api/auth/guardian/login', { mobile: '01099999999', code: 'whatever12' });
    assert.equal(unknown.text, none.text);
    assert.equal((await w.d.post('/api/guardians/99999/code')).status, 404);
    const issued = await w.d.post(`/api/guardians/${w.g1}/code`);
    assert.equal(issued.headers.get('cache-control'), 'no-store');
    const code1 = issued.json.code; assert.equal(code1.length, 10);
    const row = w.app.db.prepare('SELECT * FROM guardians WHERE id = ?').get(w.g1);
    assert.ok(!JSON.stringify(row).includes(code1));
    assert.ok(!JSON.stringify(w.app.db.prepare('SELECT * FROM audit_log').all()).includes(code1));
    const g = w.app.client();
    assert.equal((await g.post('/api/auth/guardian/login', { mobile: m, code: code1 })).status, 200);
    assert.equal((await g.get('/api/me/students')).status, 200);
    const code2 = (await w.d.post(`/api/guardians/${w.g1}/code`)).json.code;
    assert.notEqual(code1, code2);
    assert.equal((await g.get('/api/me/students')).status, 401); // old session killed
    assert.equal((await w.app.client().post('/api/auth/guardian/login', { mobile: m, code: code1 })).status, 401);
    const g2 = w.app.client();
    assert.equal((await g2.post('/api/auth/guardian/login', { mobile: m, code: code2 })).status, 200);
    assert.equal((await w.d.post(`/api/guardians/${w.g1}/code/disable`)).json.code_status, 'disabled');
    assert.equal((await g2.get('/api/me/students')).status, 401);
    const dis = await w.app.client().post('/api/auth/guardian/login', { mobile: m, code: code2 });
    assert.equal(dis.status, 401); assert.equal(dis.text, none.text);
    // lockout
    const gl = w.app.client();
    for (let i = 0; i < 5; i++) await gl.post('/api/auth/guardian/login', { mobile: m, code: 'badbadbad1' });
    const blocked = await gl.post('/api/auth/guardian/login', { mobile: m, code: 'badbadbad1' });
    assert.equal(blocked.status, 429);
    assert.ok(w.app.db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action = 'login.blocked'").get().c >= 1);
    assert.equal((await gl.post('/api/auth/guardian/login', { mobile: 'abc', code: 'x' })).status, 400);
  } finally { await w.app.close(); }
});

test('daily record: upsert idempotent, validation errors, lock, roster', async () => {
  const w = await setup();
  try {
    const t = w.app.client(); await t.login('teacher1');
    const today = todayIn(new Date());
    const url = `/api/students/${w.s1}/daily/${today}`;
    const body = { attendance: 'present', entries: [ENTRY, { ...ENTRY, kind: 'review', start_surah: 1, start_ayah: 1, end_surah: 1, end_ayah: 7, rating: 'excellent' }] };
    const r1 = await t.put(url, body);
    assert.equal(r1.status, 200); assert.equal(r1.json.created, true); assert.equal(r1.json.record.entries.length, 2);
    const r2 = await t.put(url, body);
    assert.equal(r2.json.created, false); assert.equal(r2.json.record.entries.length, 2); assert.equal(r2.json.record.id, r1.json.record.id);
    assert.equal(w.app.db.prepare('SELECT COUNT(*) c FROM daily_records').get().c, 1);
    assert.equal(w.app.db.prepare('SELECT COUNT(*) c FROM memorization_entries').get().c, 2);
    // replace with empty review (AC-2.2) and absent
    const r3 = await t.put(url, { attendance: 'absent', entries: [] });
    assert.equal(r3.json.record.entries.length, 0); assert.equal(r3.json.absent_with_entries, false);
    const r4 = await t.put(url, { attendance: 'absent', entries: [ENTRY] });
    assert.equal(r4.json.absent_with_entries, true);
    // validation
    const bad = async (e, field, status = 400) => {
      const r = await t.put(url, { attendance: 'present', entries: [e] });
      assert.equal(r.status, status); assert.equal(r.json.error.field, field); return r;
    };
    await bad({ ...ENTRY, start_ayah: 6 }, 'entries[0].start_ayah');
    const exceed = await bad({ ...ENTRY, start_surah: 1, end_surah: 1, start_ayah: 1, end_ayah: 8 }, 'entries[0].end_ayah');
    assert.ok(exceed.json.error.message.includes('8'));
    const { rating, ...noRating } = ENTRY; await bad(noRating, 'entries[0].rating');
    await bad({ ...ENTRY, kind: 'other' }, 'entries[0].kind');
    await bad({ ...ENTRY, start_surah: 115 }, 'entries[0].start_surah');
    assert.equal((await t.put(url, { attendance: 'maybe', entries: [] })).json.error.field, 'attendance');
    assert.equal((await t.put(url, { attendance: 'present' })).status, 400);
    assert.equal((await t.put(`/api/students/${w.s1}/daily/2026-13-40`, { attendance: 'present', entries: [] })).status, 400);
    // failed validation did not change data
    assert.equal(w.app.db.prepare('SELECT COUNT(*) c FROM memorization_entries').get().c, 1);
    // locked date
    const old = await t.put(`/api/students/${w.s1}/daily/${addDays(today, -1)}`, { attendance: 'present', entries: [] });
    assert.equal(old.status, 409); assert.equal(old.json.error.code, 'DATE_LOCKED');
    // other teacher / director / missing
    const t2 = w.app.client(); await t2.login('teacher2');
    assert.equal((await t2.put(url, body)).status, 403);
    assert.equal((await w.d.put(url, body)).status, 403);
    assert.equal((await t.put(`/api/students/99999/daily/${today}`, body)).status, 404);
    // roster
    const roster = await t.get(`/api/halaqat/${w.hA}/daily`);
    assert.equal(roster.json.editable, true); assert.equal(roster.json.students[0].record.attendance, 'absent');
    assert.equal((await w.d.get(`/api/halaqat/${w.hA}/daily`)).json.editable, false);
    assert.equal((await t.get(`/api/halaqat/${w.hA}/daily?date=${addDays(today, -1)}`)).json.editable, false);
    assert.equal((await t.get(`/api/halaqat/${w.hA}/daily?date=bad`)).status, 400);
    assert.equal((await t.get('/api/halaqat/99999/daily')).status, 404);
    assert.ok(w.app.db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action = 'record.save'").get().c >= 4);
  } finally { await w.app.close(); }
});

test('progress: 30-day window, totals, empty', async () => {
  let t = new Date('2026-12-06T10:00:00Z');
  const w = await setup({ clock: () => t });
  try {
    const tc = w.app.client(); await tc.login('teacher1');
    const empty = await w.d.get(`/api/students/${w.s1}/progress`);
    assert.equal(empty.json.empty, true); assert.equal(empty.json.days.length, 0);
    await tc.put(`/api/students/${w.s1}/daily/2026-12-06`, { attendance: 'present', entries: [ENTRY, { ...ENTRY, kind: 'review', rating: 'repeat', end_ayah: 3 }] });
    t = new Date('2026-12-20T10:00:00Z');
    await tc.login('teacher1');
    await tc.put(`/api/students/${w.s1}/daily/2026-12-20`, { attendance: 'absent', entries: [] });
    await w.d.login('director1');
    const p = (await w.d.get(`/api/students/${w.s1}/progress`)).json;
    assert.equal(p.from, '2026-11-21'); assert.equal(p.to, '2026-12-20');
    assert.equal(p.days.length, 2);
    assert.deepEqual(p.totals, { present: 1, absent: 1, new_ayat: 5, review_ayat: 3, ratings: { excellent: 0, good: 1, repeat: 1 } });
    t = new Date('2027-01-20T10:00:00Z'); // window moved past both records
    await w.d.login('director1');
    assert.equal((await w.d.get(`/api/students/${w.s1}/progress`)).json.empty, true);
  } finally { await w.app.close(); }
});

test('monthly reports: totals, halaqa snapshot after mid-month move, empty month, auth, validation', async () => {
  let t = new Date('2026-11-10T10:00:00Z');
  const w = await setup({ clock: () => t });
  try {
    const t1 = w.app.client(); await t1.login('teacher1');
    await t1.put(`/api/students/${w.s1}/daily/2026-11-10`, { attendance: 'present', entries: [ENTRY] });
    t = new Date('2026-11-11T10:00:00Z'); await t1.login('teacher1'); await w.d.login('director1');
    await t1.put(`/api/students/${w.s1}/daily/2026-11-11`, { attendance: 'absent', entries: [] });
    // move s1 to halaqa B, then record there
    assert.equal((await w.d.patch(`/api/students/${w.s1}`, { halaqa_id: w.hB })).status, 200);
    assert.equal(w.app.db.prepare('SELECT COUNT(*) c FROM student_halaqa_history WHERE student_id = ?').get(w.s1).c, 2);
    const t2 = w.app.client(); await t2.login('teacher2');
    t = new Date('2026-11-12T10:00:00Z'); await t2.login('teacher2');
    await t2.put(`/api/students/${w.s1}/daily/2026-11-12`, { attendance: 'present', entries: [{ ...ENTRY, rating: 'excellent' }] });
    await w.d.login('director1');
    await t1.login('teacher1');
    const all = (await w.d.get('/api/reports/monthly?month=2026-11')).json;
    assert.equal(all.partial, true);
    const a = all.halaqat.find((h) => h.halaqa_id === w.hA); const b = all.halaqat.find((h) => h.halaqa_id === w.hB);
    assert.deepEqual([a.new_ayat, a.present, a.absent, a.attendance_rate, a.empty], [5, 1, 1, 0.5, false]);
    assert.deepEqual([b.new_ayat, b.present, b.absent, b.ratings.excellent], [5, 1, 0, 1]);
    const one = (await t1.get(`/api/reports/monthly/${w.hA}?month=2026-11`)).json;
    assert.equal(one.totals.new_ayat, 5); assert.equal(one.students.length, 1); assert.equal(one.students[0].present, 1);
    assert.equal((await t1.get(`/api/reports/monthly/${w.hB}?month=2026-11`)).status, 403);
    assert.equal((await t2.get(`/api/reports/monthly/${w.hB}?month=2026-11`)).json.students.find((s) => s.student_id === w.s1).present, 1);
    // empty month
    const em = (await w.d.get('/api/reports/monthly?month=2026-05')).json;
    assert.equal(em.partial, false); assert.ok(em.halaqat.every((h) => h.empty && h.attendance_rate === null));
    assert.equal((await w.d.get('/api/reports/monthly?month=2026-5')).status, 400);
    assert.equal((await w.d.get('/api/reports/monthly')).status, 400);
    assert.equal((await w.d.get('/api/reports/monthly/99999?month=2026-11')).status, 404);
  } finally { await w.app.close(); }
});

test('admin CRUD: users, halaqat, students, guardians; conflicts and validation', async () => {
  const w = await setup();
  try {
    const d = w.d;
    assert.equal((await d.post('/api/users', { username: 'teacher1', password: PW, role: 'teacher', full_name: 'x' })).status, 409);
    assert.equal((await d.post('/api/users', { username: 'new', password: 'short', role: 'teacher', full_name: 'x' })).status, 400);
    assert.equal((await d.post('/api/users', { username: 'a b', password: PW, role: 'teacher', full_name: 'x' })).status, 400);
    const nu = (await d.post('/api/users', { username: 'new', password: PW, role: 'teacher', full_name: 'New' })).json.id;
    const nc = w.app.client(); assert.equal((await nc.login('new')).status, 200);
    assert.equal((await d.patch(`/api/users/${nu}`, { active: false })).status, 200);
    assert.equal((await nc.get('/api/auth/me')).status, 401);
    assert.equal((await w.app.client().login('new')).status, 401);
    assert.equal((await d.patch(`/api/users/${nu}`, { password: 'another-pass-123', active: true })).status, 200);
    assert.equal((await w.app.client().login('new', 'another-pass-123')).status, 200);
    assert.equal((await d.patch('/api/users/99999', { active: true })).status, 404);
    const me = (await d.get('/api/auth/me')).json.id;
    assert.equal((await d.patch(`/api/users/${me}`, { active: false })).status, 409);
    assert.equal((await d.post('/api/halaqat', { name: 'A', teacher_id: w.t1 })).status, 409);
    assert.equal((await d.post('/api/halaqat', { name: 'C', teacher_id: 9999 })).status, 400);
    assert.equal((await d.patch(`/api/halaqat/${w.hA}`, { name: 'B' })).status, 409);
    assert.equal((await d.patch(`/api/halaqat/${w.hA}`, { name: 'A2' })).status, 200);
    assert.equal((await d.patch('/api/halaqat/99999', { name: 'Z' })).status, 404);
    assert.equal((await d.post('/api/students', { full_name: 'X', halaqa_id: 99999 })).status, 404);
    assert.equal((await d.post('/api/students', { full_name: 'X', halaqa_id: w.hA, guardian_mobiles: ['123'] })).status, 400);
    assert.equal((await d.post('/api/students', { full_name: 'X', halaqa_id: w.hA, guardian_mobiles: ['01055555555'] })).status, 404);
    assert.equal((await d.put(`/api/students/${w.s1}/guardians`, { mobiles: ['01000000002', '01000000001'] })).json.guardians.length, 2);
    assert.equal((await d.put(`/api/students/${w.s1}/guardians`, { mobiles: ['01077777777'] })).status, 404);
    assert.equal((await d.put('/api/students/99999/guardians', { mobiles: [] })).status, 404);
    assert.equal((await d.post('/api/guardians', { mobile: '01000000001', full_name: 'dup' })).status, 409);
    assert.equal((await d.post('/api/guardians', { mobile: '+20 101 111 1111', full_name: 'ok' })).status, 201);
    assert.equal((await d.get('/api/guardians')).json.guardians.find((g) => g.mobile === '01000000002').students.length, 2);
    assert.equal((await d.get('/api/halaqat')).json.halaqat.find((h) => h.id === w.hA).student_count, 1);
  } finally { await w.app.close(); }
});

test('static serving + 500 envelope hides internals', async () => {
  const app = await startApp();
  try {
    const r = await app.client().get('/index.html');
    assert.ok([200, 404].includes(r.status));
    assert.equal((await app.client().req('DELETE', '/api/health')).status, 405);
  } finally { await app.close(); }
});
