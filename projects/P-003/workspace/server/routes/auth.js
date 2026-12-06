import { staffLogin, guardianLogin, clearCookie } from '../auth.js';
import * as v from '../validate.js';
import { ok, noContent } from '../router.js';
import { SURAHS } from '../quran.js';

export default [
  { method: 'POST', path: '/api/auth/staff/login', auth: 'none', handler(ctx) {
    const b = v.object(ctx.body, ['username', 'password'], ['username', 'password']);
    return ok(staffLogin(ctx, v.str(b.username, 'username', 1, 40), v.str(b.password, 'password', 1, 200)));
  } },
  { method: 'POST', path: '/api/auth/guardian/login', auth: 'none', handler(ctx) {
    const b = v.object(ctx.body, ['mobile', 'code'], ['mobile', 'code']);
    return ok(guardianLogin(ctx, v.mobile(b.mobile), v.str(b.code, 'code', 1, 64)));
  } },
  { method: 'POST', path: '/api/auth/logout', auth: 'any', handler(ctx) {
    ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(ctx.actor.token_hash);
    clearCookie(ctx);
    return noContent();
  } },
  { method: 'GET', path: '/api/auth/me', auth: 'any', handler: (ctx) => ok({
    type: ctx.actor.type, id: ctx.actor.id, role: ctx.actor.role, full_name: ctx.actor.full_name }) },
  { method: 'GET', path: '/api/health', auth: 'none', handler(ctx) {
    try { ctx.db.prepare('SELECT 1').get(); return ok({ status: 'ok', db: 'ok' }); }
    catch { return { status: 503, body: { error: { code: 'UNAVAILABLE', message: 'قاعدة البيانات غير متاحة' } } }; }
  } },
  { method: 'GET', path: '/api/quran/surahs', auth: ['teacher', 'director'], handler: () => ok({ surahs: SURAHS }) },
];
