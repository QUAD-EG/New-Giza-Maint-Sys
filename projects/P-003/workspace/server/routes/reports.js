import * as v from '../validate.js';
import { ok } from '../router.js';
import { notFound, forbidden } from '../errors.js';
import { getHalaqa } from '../services/halaqat.js';
import { requireStudentAccess } from '../auth.js';
import { todayIn } from '../time.js';
import { progress } from '../services/records.js';
import { monthlyAll, monthlyHalaqa } from '../services/reports.js';

export default [
  { method: 'GET', path: '/api/me/students', auth: ['guardian'], handler: (ctx) => ok({ students: ctx.db.prepare(
    `SELECT s.id, s.full_name, h.name AS halaqa_name FROM students s JOIN halaqat h ON h.id = s.halaqa_id
       JOIN student_guardians sg ON sg.student_id = s.id WHERE sg.guardian_id = ? AND s.active = 1 ORDER BY s.full_name, s.id`).all(ctx.actor.id) }) },
  { method: 'GET', path: '/api/students/:id/progress', auth: 'any', handler(ctx) {
    const st = requireStudentAccess(ctx.db, ctx.actor, v.idParam(ctx.params.id));
    return ok(progress(ctx.db, st, todayIn(ctx.now, ctx.config.tz)));
  } },
  { method: 'GET', path: '/api/reports/monthly', auth: ['director'], handler(ctx) {
    return ok(monthlyAll(ctx, v.monthStr(ctx.query.month)));
  } },
  { method: 'GET', path: '/api/reports/monthly/:halaqaId', auth: ['teacher', 'director'], handler(ctx) {
    const month = v.monthStr(ctx.query.month);
    const h = getHalaqa(ctx.db, v.idParam(ctx.params.halaqaId));
    if (!h) throw notFound('الحلقة غير موجودة');
    if (ctx.actor.role === 'teacher' && h.teacher_id !== ctx.actor.id) throw forbidden();
    return ok(monthlyHalaqa(ctx, month, h));
  } },
];
