import * as v from '../validate.js';
import { ok, created } from '../router.js';
import { listHalaqat, createHalaqa, updateHalaqa } from '../services/halaqat.js';
import { notFound } from '../errors.js';

export default [
  { method: 'GET', path: '/api/halaqat', auth: ['teacher', 'director'], handler: (ctx) => ok({ halaqat: listHalaqat(ctx.db, ctx.actor) }) },
  { method: 'POST', path: '/api/halaqat', auth: ['director'], handler(ctx) {
    const b = v.object(ctx.body, ['name', 'teacher_id'], ['name', 'teacher_id']);
    return created({ id: createHalaqa(ctx.db, { name: v.str(b.name, 'name', 1, 80), teacher_id: v.int(b.teacher_id, 'teacher_id') }) });
  } },
  { method: 'PATCH', path: '/api/halaqat/:id', auth: ['director'], handler(ctx) {
    const id = v.idParam(ctx.params.id);
    const b = v.object(ctx.body, ['name', 'teacher_id', 'active']);
    const p = {};
    if (b.name !== undefined) p.name = v.str(b.name, 'name', 1, 80);
    if (b.teacher_id !== undefined) p.teacher_id = v.int(b.teacher_id, 'teacher_id');
    if (b.active !== undefined) p.active = v.bool(b.active, 'active');
    if (!id) throw notFound('الحلقة غير موجودة');
    updateHalaqa(ctx.db, id, p);
    return ok({ id });
  } },
];
