import * as v from '../validate.js';
import { ok, json } from '../router.js';
import { AppError, notFound, forbidden, validation } from '../errors.js';
import { requireStudentAccess } from '../auth.js';
import { todayIn } from '../time.js';
import { getHalaqa } from '../services/halaqat.js';
import { saveDaily, dailyRoster } from '../services/records.js';

export default [
  { method: 'GET', path: '/api/halaqat/:id/daily', auth: ['teacher', 'director'], handler(ctx) {
    const today = todayIn(ctx.now, ctx.config.tz);
    const date = ctx.query.date === undefined ? today : v.dateStr(ctx.query.date);
    const h = getHalaqa(ctx.db, v.idParam(ctx.params.id));
    if (!h) throw notFound('الحلقة غير موجودة');
    const own = ctx.actor.role === 'teacher' && h.teacher_id === ctx.actor.id;
    if (ctx.actor.role === 'teacher' && !own) throw forbidden();
    return ok({ date, editable: own && date === today, students: dailyRoster(ctx.db, h.id, date) });
  } },
  { method: 'PUT', path: '/api/students/:id/daily/:date', auth: ['teacher', 'director', 'guardian'], handler(ctx) {
    const date = v.dateStr(ctx.params.date);
    const student = requireStudentAccess(ctx.db, ctx.actor, v.idParam(ctx.params.id), { staffWrite: true });
    if (date !== todayIn(ctx.now, ctx.config.tz)) {
      throw new AppError(409, 'DATE_LOCKED', 'ماينفعش تعديل سجل يوم غير النهارده', 'date');
    }
    const b = v.object(ctx.body, ['attendance', 'entries'], ['attendance', 'entries']);
    const attendance = v.oneOf(b.attendance, v.ATTENDANCE, 'attendance');
    if (!Array.isArray(b.entries) || b.entries.length > 50) throw validation('قائمة المقاطع غير صحيحة', 'entries');
    const entries = b.entries.map((e, i) => v.entry(e, i));
    return json(200, saveDaily(ctx, student, date, { attendance, entries }));
  } },
];
