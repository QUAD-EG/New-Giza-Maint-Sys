import { monthBounds, todayIn } from '../time.js';

// Aggregates by daily_records.halaqa_id snapshot, so mid-month moves keep old halaqa entries.
// ratings = number of entries (new + review) with that rating; *_ayat = sum of ayah_count.
function aggregate(db, from, to, { halaqaId, perStudent }) {
  const key = perStudent ? 'r.student_id' : 'r.halaqa_id';
  const filter = halaqaId ? 'AND r.halaqa_id = ?' : '';
  const args = halaqaId ? [from, to, halaqaId] : [from, to];
  const out = new Map();
  const get = (k) => { if (!out.has(k)) out.set(k, { new_ayat: 0, review_ayat: 0, ratings: { excellent: 0, good: 0, repeat: 0 }, present: 0, absent: 0 }); return out.get(k); };
  for (const r of db.prepare(`SELECT ${key} AS k, r.attendance AS a, COUNT(*) AS c FROM daily_records r
      WHERE r.record_date BETWEEN ? AND ? ${filter} GROUP BY k, a`).all(...args)) get(r.k)[r.a] += r.c;
  for (const r of db.prepare(`SELECT ${key} AS k, e.kind AS kind, e.rating AS rating, SUM(e.ayah_count) AS ayat, COUNT(*) AS c
      FROM memorization_entries e JOIN daily_records r ON r.id = e.daily_record_id
      WHERE r.record_date BETWEEN ? AND ? ${filter} GROUP BY k, kind, rating`).all(...args)) {
    const t = get(r.k);
    t[r.kind === 'new' ? 'new_ayat' : 'review_ayat'] += r.ayat;
    t.ratings[r.rating] += r.c;
  }
  return out;
}

const rate = (t) => (t.present + t.absent === 0 ? null : Math.round((t.present / (t.present + t.absent)) * 10000) / 10000);
const empty0 = () => ({ new_ayat: 0, review_ayat: 0, ratings: { excellent: 0, good: 0, repeat: 0 }, present: 0, absent: 0 });
const isEmpty = (t) => t.present + t.absent === 0;

function partial(ctx, month) {
  return todayIn(ctx.now, ctx.config.tz).slice(0, 7) <= month;
}

export function monthlyAll(ctx, month) {
  const { db } = ctx;
  const { from, to } = monthBounds(month);
  const agg = aggregate(db, from, to, { perStudent: false });
  const halaqat = db.prepare(`SELECT h.id, h.name, h.active, u.full_name AS teacher FROM halaqat h JOIN users u ON u.id = h.teacher_id ORDER BY h.id`).all()
    .filter((h) => h.active || agg.has(h.id));
  return {
    month, partial: partial(ctx, month),
    halaqat: halaqat.map((h) => {
      const t = agg.get(h.id) || empty0();
      return { halaqa_id: h.id, name: h.name, teacher: h.teacher, ...t, attendance_rate: rate(t), empty: isEmpty(t) };
    }),
  };
}

export function monthlyHalaqa(ctx, month, halaqa) {
  const { db } = ctx;
  const { from, to } = monthBounds(month);
  const per = aggregate(db, from, to, { halaqaId: halaqa.id, perStudent: true });
  const tot = aggregate(db, from, to, { halaqaId: halaqa.id, perStudent: false }).get(halaqa.id) || empty0();
  const students = db.prepare(
    `SELECT id, full_name FROM students WHERE (halaqa_id = ? AND active = 1)
        OR id IN (SELECT student_id FROM daily_records WHERE halaqa_id = ? AND record_date BETWEEN ? AND ?) ORDER BY full_name, id`)
    .all(halaqa.id, halaqa.id, from, to);
  const teacher = db.prepare('SELECT full_name FROM users WHERE id = ?').get(halaqa.teacher_id)?.full_name;
  return {
    month, partial: partial(ctx, month), halaqa: { id: halaqa.id, name: halaqa.name },
    totals: { halaqa_id: halaqa.id, name: halaqa.name, teacher, ...tot, attendance_rate: rate(tot), empty: isEmpty(tot) },
    students: students.map((s) => ({ student_id: s.id, full_name: s.full_name, ...(per.get(s.id) || empty0()) })),
  };
}
