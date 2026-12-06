import * as v from '../validate.js';
import { ok, created } from '../router.js';
import { listStudents, createStudent, updateStudent, replaceGuardians } from '../services/students.js';
import { notFound, validation } from '../errors.js';

const mobiles = (arr, field) => {
  if (!Array.isArray(arr) || arr.length > 10) throw validation('قائمة أرقام غير صحيحة', field);
  return [...new Set(arr.map((m) => v.mobile(m, field)))];
};

export default [
  { method: 'GET', path: '/api/students', auth: ['teacher', 'director'], handler(ctx) {
    let hid = null;
    if (ctx.query.halaqa_id !== undefined) {
      hid = v.idParam(ctx.query.halaqa_id);
      if (!hid) throw validation('رقم الحلقة غير صحيح', 'halaqa_id');
    }
    return ok({ students: listStudents(ctx.db, ctx.actor, hid) });
  } },
  { method: 'POST', path: '/api/students', auth: ['director'], handler(ctx) {
    const b = v.object(ctx.body, ['full_name', 'halaqa_id', 'guardian_mobiles', 'guardian_names'], ['full_name', 'halaqa_id']);
    const ms = b.guardian_mobiles === undefined ? [] : mobiles(b.guardian_mobiles, 'guardian_mobiles');
    const names = {};
    if (b.guardian_names !== undefined) {
      v.object(b.guardian_names, Object.keys(b.guardian_names || {}));
      for (const [k, val] of Object.entries(b.guardian_names)) names[v.mobile(k, 'guardian_names')] = v.str(val, 'guardian_names', 1, 100);
    }
    return created({ id: createStudent(ctx, { full_name: v.str(b.full_name, 'full_name', 1, 100), halaqa_id: v.int(b.halaqa_id, 'halaqa_id'), mobiles: ms, names }) });
  } },
  { method: 'PATCH', path: '/api/students/:id', auth: ['director'], handler(ctx) {
    const id = v.idParam(ctx.params.id);
    const b = v.object(ctx.body, ['full_name', 'halaqa_id', 'active']);
    const p = {};
    if (b.full_name !== undefined) p.full_name = v.str(b.full_name, 'full_name', 1, 100);
    if (b.halaqa_id !== undefined) p.halaqa_id = v.int(b.halaqa_id, 'halaqa_id');
    if (b.active !== undefined) p.active = v.bool(b.active, 'active');
    if (!id) throw notFound('الطالب غير موجود');
    updateStudent(ctx, id, p);
    return ok({ id });
  } },
  { method: 'PUT', path: '/api/students/:id/guardians', auth: ['director'], handler(ctx) {
    const id = v.idParam(ctx.params.id);
    const b = v.object(ctx.body, ['mobiles'], ['mobiles']);
    const ms = mobiles(b.mobiles, 'mobiles');
    if (!id) throw notFound('الطالب غير موجود');
    return ok({ guardians: replaceGuardians(ctx, id, ms) });
  } },
];
