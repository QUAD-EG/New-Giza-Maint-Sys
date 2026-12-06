// Acceptance: monthly reports (routes/reports.js, services/reports.js). Spec: US-7 AC-7.1..7.3, FR-9, FR-14, US-5/6 edge (guardian with two halaqat).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, ENTRY } from './setup.js';

// Moves the injected clock and re-logs the director (sessions idle-expire after 30 min of fake time).
async function goto(w, clock, iso) {
  clock.t = new Date(iso);
  await w.d.login('director1');
}

// Writes records only for "today" (server rule), so the injected clock is moved to each date first.
async function writeOn(w, clock, date, who, studentId, body) {
  clock.t = new Date(`${date}T10:00:00Z`);
  const c = w.app.client(); await c.login(who);
  const r = await c.put(`/api/students/${studentId}/daily/${date}`, body);
  assert.equal(r.status, 200, `${who} ${date}: ${r.status} ${r.text}`);
  return r;
}

async function fixture() {
  const clock = { t: new Date('2026-11-10T10:00:00Z') };
  const w = await setup({ clock: () => clock.t });
  // halaqa A, student s1, November 2026
  await writeOn(w, clock, '2026-11-10', 'teacher1', w.s1, { attendance: 'present', entries: [
    ENTRY, { ...ENTRY, kind: 'review', start_surah: 1, start_ayah: 1, end_surah: 1, end_ayah: 7, rating: 'excellent' }] });
  await writeOn(w, clock, '2026-11-11', 'teacher1', w.s1, { attendance: 'absent', entries: [] });
  await writeOn(w, clock, '2026-11-12', 'teacher1', w.s1, { attendance: 'present', entries: [
    { ...ENTRY, start_ayah: 6, end_ayah: 10, rating: 'repeat' }] });
  // halaqa B, student s2, October 2026 only
  await writeOn(w, clock, '2026-10-05', 'teacher2', w.s2, { attendance: 'present', entries: [] });
  return { w, clock };
}

test('FR-9 / AC-7.1: per-halaqa totals: ayah sums by kind, rating counts per entry, rounded attendance rate', async () => {
  const { w, clock } = await fixture();
  try {
    await goto(w, clock, '2026-12-06T10:00:00Z');
    const r = (await w.d.get(`/api/reports/monthly/${w.hA}?month=2026-11`)).json;
    assert.equal(r.partial, false); assert.equal(r.halaqa.name, 'A'); assert.equal(r.totals.teacher, 'name-teacher1');
    assert.equal(r.totals.new_ayat, 10); assert.equal(r.totals.review_ayat, 7);
    assert.deepEqual(r.totals.ratings, { excellent: 1, good: 1, repeat: 1 });
    assert.equal(r.totals.present, 2); assert.equal(r.totals.absent, 1);
    assert.equal(r.totals.attendance_rate, 0.6667); assert.equal(r.totals.empty, false);
    assert.equal(r.students.length, 1);
    assert.equal(r.students[0].student_id, w.s1); assert.equal(r.students[0].new_ayat, 10);
    assert.equal(r.students[0].present, 2);
  } finally { await w.app.close(); }
});

test('AC-7.1 all-halaqat view: one row per halaqa with the same totals; director only', async () => {
  const { w, clock } = await fixture();
  try {
    await goto(w, clock, '2026-12-06T10:00:00Z');
    const all = (await w.d.get('/api/reports/monthly?month=2026-11')).json;
    assert.deepEqual(all.halaqat.map((h) => h.halaqa_id), [w.hA, w.hB]);
    const a = all.halaqat[0];
    assert.equal(a.new_ayat, 10); assert.equal(a.review_ayat, 7); assert.equal(a.attendance_rate, 0.6667);
    const b = all.halaqat[1];
    assert.equal(b.empty, true); assert.equal(b.attendance_rate, null); assert.equal(b.new_ayat, 0);
    assert.equal((await w.app.client().get('/api/reports/monthly?month=2026-11')).status, 401);
  } finally { await w.app.close(); }
});

test('partial label: current month is partial, finished month is not', async () => {
  const { w, clock } = await fixture();
  try {
    await goto(w, clock, '2026-12-06T10:00:00Z');
    assert.equal((await w.d.get('/api/reports/monthly?month=2026-12')).json.partial, true);
    assert.equal((await w.d.get('/api/reports/monthly?month=2026-11')).json.partial, false);
    assert.equal((await w.d.get(`/api/reports/monthly/${w.hA}?month=2026-12`)).json.partial, true);
  } finally { await w.app.close(); }
});

test('AC-7.2: halaqa with no entries in the month shows zero totals, null rate, empty flag, roster kept', async () => {
  const { w, clock } = await fixture();
  try {
    await goto(w, clock, '2026-12-06T10:00:00Z');
    const r = (await w.d.get(`/api/reports/monthly/${w.hB}?month=2026-11`)).json;
    assert.equal(r.totals.empty, true); assert.equal(r.totals.attendance_rate, null);
    assert.deepEqual(r.totals.ratings, { excellent: 0, good: 0, repeat: 0 });
    assert.equal(r.students.length, 1); assert.equal(r.students[0].student_id, w.s2);
    assert.equal(r.students[0].empty ?? (r.students[0].present + r.students[0].absent === 0), true);
  } finally { await w.app.close(); }
});

test('reports: inactive halaqa is dropped from the all-halaqat view only when it has no records that month', async () => {
  const { w, clock } = await fixture();
  try {
    await goto(w, clock, '2026-12-06T10:00:00Z');
    assert.equal((await w.d.patch(`/api/halaqat/${w.hB}`, { active: false })).status, 200);
    const nov = (await w.d.get('/api/reports/monthly?month=2026-11')).json.halaqat.map((h) => h.halaqa_id);
    assert.deepEqual(nov, [w.hA]);
    const oct = (await w.d.get('/api/reports/monthly?month=2026-10')).json.halaqat.map((h) => h.halaqa_id);
    assert.deepEqual(oct, [w.hA, w.hB], 'active halaqa A (zero) and inactive halaqa B (has October records) are both reported');
    assert.equal((await w.d.get(`/api/reports/monthly/${w.hB}?month=2026-11`)).status, 200);
  } finally { await w.app.close(); }
});

test('AC-7.1 access and validation: teacher only own halaqa; bad month and bad ids refused', async () => {
  const { w, clock } = await fixture();
  try {
    await goto(w, clock, '2026-12-06T10:00:00Z');
    const t1 = w.app.client(); await t1.login('teacher1');
    const t2 = w.app.client(); await t2.login('teacher2');
    await t1.login('teacher1'); await t2.login('teacher2');
    assert.equal((await t1.get(`/api/reports/monthly/${w.hA}?month=2026-11`)).status, 200);
    assert.equal((await t1.get(`/api/reports/monthly/${w.hB}?month=2026-11`)).status, 403);
    assert.equal((await t2.get(`/api/reports/monthly/${w.hA}?month=2026-11`)).status, 403);
    assert.equal((await w.d.get(`/api/reports/monthly/${w.hA}?month=2026-13`)).status, 400);
    assert.equal((await w.d.get(`/api/reports/monthly/${w.hA}`)).status, 400);
    assert.equal((await w.d.get('/api/reports/monthly/abc?month=2026-11')).status, 404);
    assert.equal((await w.d.get('/api/reports/monthly/0?month=2026-11')).status, 404);
  } finally { await w.app.close(); }
});

test('FR-14 / edge: guardian linked to two students in different halaqat sees both; each progress view is separate', async () => {
  const clock = { t: new Date('2026-12-06T10:00:00Z') };
  const w = await setup({ clock: () => clock.t });
  try {
    const link = await w.d.put(`/api/students/${w.s2}/guardians`, { mobiles: ['01000000002', '01000000001'] });
    assert.equal(link.status, 200); assert.equal(link.json.guardians.length, 2);
    await writeOn(w, clock, '2026-12-06', 'teacher1', w.s1, { attendance: 'present', entries: [ENTRY] });
    await writeOn(w, clock, '2026-12-06', 'teacher2', w.s2, { attendance: 'absent', entries: [] });
    const code = (await w.d.post(`/api/guardians/${w.g1}/code`)).json.code;
    const g = w.app.client();
    assert.equal((await g.post('/api/auth/guardian/login', { mobile: '01000000001', code })).status, 200);
    const list = (await g.get('/api/me/students')).json.students;
    assert.deepEqual(list.map((s) => [s.id, s.halaqa_name]), [[w.s1, 'A'], [w.s2, 'B']]);
    const p1 = (await g.get(`/api/students/${w.s1}/progress`)).json;
    const p2 = (await g.get(`/api/students/${w.s2}/progress`)).json;
    assert.equal(p1.totals.new_ayat, 5); assert.equal(p1.totals.present, 1); assert.equal(p1.totals.absent, 0);
    assert.equal(p2.totals.new_ayat, 0); assert.equal(p2.totals.absent, 1); assert.equal(p2.totals.present, 0);
    assert.equal(p2.student.full_name, 'Student Two');
  } finally { await w.app.close(); }
});
