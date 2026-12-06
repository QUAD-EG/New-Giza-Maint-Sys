import { AppError, notFound, validation } from '../errors.js';

const isUnique = (e) => /UNIQUE/i.test(String(e.message));

export function listHalaqat(db, actor) {
  const rows = db.prepare(
    `SELECT h.id, h.name, h.active, u.id AS tid, u.full_name AS tname,
            (SELECT COUNT(*) FROM students s WHERE s.halaqa_id = h.id AND s.active = 1) AS student_count
       FROM halaqat h JOIN users u ON u.id = h.teacher_id
      ${actor.role === 'teacher' ? 'WHERE h.teacher_id = ?' : ''} ORDER BY h.id`).all(...(actor.role === 'teacher' ? [actor.id] : []));
  return rows.map((r) => ({ id: r.id, name: r.name, active: !!r.active, teacher: { id: r.tid, full_name: r.tname }, student_count: r.student_count }));
}

export const getHalaqa = (db, id) => (id ? db.prepare('SELECT * FROM halaqat WHERE id = ?').get(id) : undefined);

function assertTeacher(db, teacherId) {
  const u = db.prepare("SELECT id FROM users WHERE id = ? AND active = 1 AND role = 'teacher'").get(teacherId);
  if (!u) throw validation('المدرس غير موجود أو موقوف', 'teacher_id');
}

export function createHalaqa(db, { name, teacher_id }) {
  assertTeacher(db, teacher_id);
  try {
    return Number(db.prepare('INSERT INTO halaqat (name, teacher_id, active) VALUES (?,?,1)').run(name, teacher_id).lastInsertRowid);
  } catch (e) {
    if (isUnique(e)) throw new AppError(409, 'CONFLICT', 'اسم الحلقة موجود بالفعل', 'name');
    throw e;
  }
}

export function updateHalaqa(db, id, p) {
  if (!getHalaqa(db, id)) throw notFound('الحلقة غير موجودة');
  if (p.teacher_id !== undefined) assertTeacher(db, p.teacher_id);
  try {
    if (p.name !== undefined) db.prepare('UPDATE halaqat SET name = ? WHERE id = ?').run(p.name, id);
    if (p.teacher_id !== undefined) db.prepare('UPDATE halaqat SET teacher_id = ? WHERE id = ?').run(p.teacher_id, id);
    if (p.active !== undefined) db.prepare('UPDATE halaqat SET active = ? WHERE id = ?').run(p.active ? 1 : 0, id);
  } catch (e) {
    if (isUnique(e)) throw new AppError(409, 'CONFLICT', 'اسم الحلقة موجود بالفعل', 'name');
    throw e;
  }
}
