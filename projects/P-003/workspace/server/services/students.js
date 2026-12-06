import { tx } from '../db.js';
import { AppError, notFound, validation, forbidden } from '../errors.js';
import { todayIn } from '../time.js';
import { audit } from '../audit.js';

export function listStudents(db, actor, halaqaId) {
  const where = []; const args = [];
  if (actor.role === 'teacher') {
    if (halaqaId) {
      const h = db.prepare('SELECT teacher_id FROM halaqat WHERE id = ?').get(halaqaId);
      if (!h || h.teacher_id !== actor.id) throw forbidden();
    }
    where.push('h.teacher_id = ?'); args.push(actor.id); where.push('s.active = 1');
  }
  if (halaqaId) { where.push('s.halaqa_id = ?'); args.push(halaqaId); }
  return db.prepare(
    `SELECT s.id, s.full_name, s.halaqa_id, s.active FROM students s JOIN halaqat h ON h.id = s.halaqa_id
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY s.full_name, s.id`).all(...args)
    .map((s) => ({ ...s, active: !!s.active }));
}

export function guardiansOf(db, studentId) {
  return db.prepare(
    `SELECT g.id, g.mobile, g.full_name FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id
      WHERE sg.student_id = ? ORDER BY g.id`).all(studentId);
}

// Resolves mobiles to guardian ids, creating those listed in names. Must run inside a tx.
function resolveGuardians(db, ctx, mobiles, names = {}) {
  const ids = [];
  for (const m of mobiles) {
    let g = db.prepare('SELECT id FROM guardians WHERE mobile = ?').get(m);
    if (!g) {
      const nm = names[m];
      if (!nm) throw new AppError(404, 'NOT_FOUND', `ولي الأمر ${m} غير مسجل`, 'guardian_mobiles');
      const r = db.prepare("INSERT INTO guardians (mobile, full_name, code_status, code_version, created_at) VALUES (?,?,'none',0,?)")
        .run(m, nm, ctx.now.toISOString());
      g = { id: Number(r.lastInsertRowid) };
    }
    ids.push(g.id);
  }
  return [...new Set(ids)];
}

export function createStudent(ctx, { full_name, halaqa_id, mobiles, names }) {
  const { db } = ctx;
  if (!db.prepare('SELECT 1 FROM halaqat WHERE id = ?').get(halaqa_id)) throw notFound('الحلقة غير موجودة');
  return tx(db, () => {
    const gids = resolveGuardians(db, ctx, mobiles, names);
    const id = Number(db.prepare('INSERT INTO students (full_name, halaqa_id, active, created_at) VALUES (?,?,1,?)')
      .run(full_name, halaqa_id, ctx.now.toISOString()).lastInsertRowid);
    db.prepare('INSERT INTO student_halaqa_history (student_id, halaqa_id, from_date) VALUES (?,?,?)')
      .run(id, halaqa_id, todayIn(ctx.now, ctx.config.tz));
    for (const g of gids) db.prepare('INSERT INTO student_guardians (student_id, guardian_id) VALUES (?,?)').run(id, g);
    audit(db, ctx.now, { actorType: 'user', actorId: ctx.actor.id, action: 'student.create', targetType: 'student', targetId: id });
    return id;
  });
}

export function updateStudent(ctx, id, p) {
  const { db } = ctx;
  const st = db.prepare('SELECT * FROM students WHERE id = ?').get(id);
  if (!st) throw notFound('الطالب غير موجود');
  if (p.halaqa_id !== undefined && !db.prepare('SELECT 1 FROM halaqat WHERE id = ?').get(p.halaqa_id)) {
    throw validation('الحلقة غير موجودة', 'halaqa_id');
  }
  tx(db, () => {
    if (p.full_name !== undefined) db.prepare('UPDATE students SET full_name = ? WHERE id = ?').run(p.full_name, id);
    if (p.active !== undefined) db.prepare('UPDATE students SET active = ? WHERE id = ?').run(p.active ? 1 : 0, id);
    if (p.halaqa_id !== undefined && p.halaqa_id !== st.halaqa_id) {
      const today = todayIn(ctx.now, ctx.config.tz);
      db.prepare('UPDATE student_halaqa_history SET to_date = ? WHERE student_id = ? AND to_date IS NULL').run(today, id);
      db.prepare('INSERT INTO student_halaqa_history (student_id, halaqa_id, from_date) VALUES (?,?,?)').run(id, p.halaqa_id, today);
      db.prepare('UPDATE students SET halaqa_id = ? WHERE id = ?').run(p.halaqa_id, id);
    }
    audit(db, ctx.now, { actorType: 'user', actorId: ctx.actor.id, action: 'student.update', targetType: 'student', targetId: id, detail: { fields: Object.keys(p) } });
  });
}

export function replaceGuardians(ctx, id, mobiles) {
  const { db } = ctx;
  if (!db.prepare('SELECT 1 FROM students WHERE id = ?').get(id)) throw notFound('الطالب غير موجود');
  tx(db, () => {
    const ids = [];
    for (const m of mobiles) {
      const g = db.prepare('SELECT id FROM guardians WHERE mobile = ?').get(m);
      if (!g) throw notFound(`ولي الأمر ${m} غير مسجل`);
      ids.push(g.id);
    }
    db.prepare('DELETE FROM student_guardians WHERE student_id = ?').run(id);
    for (const g of new Set(ids)) db.prepare('INSERT INTO student_guardians (student_id, guardian_id) VALUES (?,?)').run(id, g);
    audit(db, ctx.now, { actorType: 'user', actorId: ctx.actor.id, action: 'student.guardians', targetType: 'student', targetId: id });
  });
  return guardiansOf(db, id);
}
