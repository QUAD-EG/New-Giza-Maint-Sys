import * as v from '../validate.js';
import { ok, created, json } from '../router.js';
import { listGuardians, createGuardian, issueCode, disableCode } from '../services/guardians.js';
import { notFound } from '../errors.js';

export default [
  { method: 'GET', path: '/api/guardians', auth: ['director'], handler: (ctx) => ok({ guardians: listGuardians(ctx.db) }) },
  { method: 'POST', path: '/api/guardians', auth: ['director'], handler(ctx) {
    const b = v.object(ctx.body, ['mobile', 'full_name'], ['mobile', 'full_name']);
    return created({ id: createGuardian(ctx.db, ctx.now, { mobile: v.mobile(b.mobile), full_name: v.str(b.full_name, 'full_name', 1, 100) }) });
  } },
  { method: 'POST', path: '/api/guardians/:id/code', auth: ['director'], handler(ctx) {
    v.object(ctx.body, []);
    const id = v.idParam(ctx.params.id);
    if (!id) throw notFound('ولي الأمر غير مسجل');
    return json(200, { code: issueCode(ctx, id), code_status: 'active' }, { 'Cache-Control': 'no-store' });
  } },
  { method: 'POST', path: '/api/guardians/:id/code/disable', auth: ['director'], handler(ctx) {
    v.object(ctx.body, []);
    const id = v.idParam(ctx.params.id);
    if (!id) throw notFound('ولي الأمر غير مسجل');
    disableCode(ctx, id);
    return ok({ code_status: 'disabled' });
  } },
];
