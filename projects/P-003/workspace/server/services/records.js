import { tx } from '../db.js';
import { audit } from '../audit.js';
import { windowDays } from '../time.js';

const entryOut = (e) => ({ id: e.id, kind: e.kind, start_surah: e.start_surah, start_ayah: e.start_ayah,
  end_surah: e.end_surah, end_ayah: e.end_ayah, rating: e.rating, ayah_count: e.ayah_count });

export function getRecord(db, studentId, date) {
  const r = db.prepare('SELECT * FROM daily_records WHERE student_id = ? AND record_date = ?').get(studentId, date);
  if (!r) return null;
  const entries = db.prepare('SELECT * FROM memorization_entries WHERE daily_record_id = ? ORDER BY id').all(r.id).map(entryOut);
  return { id: r.id, attendance: r.attendance, entries, updated_at: r.updated_at };
}

// Whole-record replace keyed by (student, date) in one transaction: retries never duplicate.
export function saveDaily(ctx, student, date, { attendance, entries }) {
  const { db } = ctx;
  const nowIso = ctx.now.toISOString();
  const created = tx(db, () => {
    const ex = db.prepare('SELECT id FROM daily_records WHERE student_id = ? AND record_date = ?').get(student.id, date);
    let id;
    if (ex) {
      id = ex.id;
      db.prepare('UPDATE daily_records SET attendance = ?, halaqa_id = ?, recorded_by = ?, updated_at = ? WHERE id = ?')
        .run(attendance, student.halaqa_id, ctx.actor.id, nowIso, id);
      db.prepare('DELETE FROM memorization_entries WHERE daily_record_id = ?').run(id);
    } else {
      id = Number(db.prepare('INSERT INTO daily_records (student_id, record_date, halaqa_id, attendance, recorded_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
        .run(student.id, date, student.halaqa_id, attendance, ctx.actor.id, nowIso, nowIso).lastInsertRowid);
    }
    const ins = db.prepare('INSERT INTO memorization_entries (daily_record_id, kind, start_surah, start_ayah, end_surah, end_ayah, rating, ayah_count) VALUES (?,?,?,?,?,?,?,?)');
    for (const e of entries) ins.run(id, e.kind, e.start_surah, e.start_ayah, e.end_surah, e.end_ayah, e.rating, e.ayah_count);
    audit(db, ctx.now, { actorType: 'user', actorId: ctx.actor.id, action: 'record.save', targetType: 'student', targetId: student.id,
      detail: { date, created: !ex, entries: entries.length } });
    return !ex;
  });
  return { record: getRecord(db, student.id, date), created,
    absent_with_entries: attendance === 'absent' && entries.length > 0 };
}

export function dailyRoster(db, halaqaId, date) {
  const studs = db.prepare(
    `SELECT id, full_name FROM students
      WHERE (halaqa_id = ? AND active = 1) OR id IN (SELECT student_id FROM daily_records WHERE halaqa_id = ? AND record_date = ?)
      ORDER BY full_name, id`).all(halaqaId, halaqaId, date);
  return studs.map((s) => ({ student_id: s.id, full_name: s.full_name, record: getRecord(db, s.id, date) }));
}

const zeroTotals = () => ({ present: 0, absent: 0, new_ayat: 0, review_ayat: 0, ratings: { excellent: 0, good: 0, repeat: 0 } });

export function progress(db, student, today) {
  const { from, to } = windowDays(today, 30);
  const recs = db.prepare('SELECT id, record_date, attendance FROM daily_records WHERE student_id = ? AND record_date BETWEEN ? AND ? ORDER BY record_date')
    .all(student.id, from, to);
  const totals = zeroTotals();
  const days = recs.map((r) => {
    const entries = db.prepare('SELECT * FROM memorization_entries WHERE daily_record_id = ? ORDER BY id').all(r.id).map(entryOut);
    totals[r.attendance] += 1;
    for (const e of entries) {
      totals[e.kind === 'new' ? 'new_ayat' : 'review_ayat'] += e.ayah_count;
      totals.ratings[e.rating] += 1;
    }
    return { date: r.record_date, attendance: r.attendance, entries };
  });
  return { student: { id: student.id, full_name: student.full_name }, from, to, days, totals, empty: days.length === 0 };
}
