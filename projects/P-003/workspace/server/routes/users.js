import * as v from '../validate.js';
import { ok, created } from '../router.js';
import { listUsers, createUser, updateUser } from '../services/users.js';
import { notFound, validation } from '../errors.js';

export default [
  { method: 'GET', path: '/api/users', auth: ['director'], handler(ctx) {
    const role = ctx.query.role === undefined ? undefined : v.oneOf(ctx.query.role, ['teacher', 'director'], 'role');
    return ok({ users: listUsers(ctx.db, role) });
  } },
  { method: 'POST', path: '/api/users', auth: ['director'], handler(ctx) {
    const b = v.object(ctx.body, ['username', 'password', 'role', 'full_name'], ['username', 'password', 'role', 'full_name']);
    const username = v.str(b.username, 'username', 3, 40);
    if (!/^[A-Za-z0-9._-]+$/.test(username)) throw validation("اسم المستخدم حروف إنجليزية وأرقام فقط", "username");
    return created({ id: createUser(ctx, { username, password: v.password(b.password), role: v.oneOf(b.role, ['teacher', 'director'], 'role'),
      full_name: v.str(b.full_name, 'full_name', 1, 100) }) });
  } },
  { method: 'PATCH', path: '/api/users/:id', auth: ['director'], handler(ctx) {
    const id = v.idParam(ctx.params.id);
    const b = v.object(ctx.body, ['password', 'active', 'full_name']);
    const p = {};
    if (b.password !== undefined) p.password = v.password(b.password);
    if (b.active !== undefined) p.active = v.bool(b.active, 'active');
    if (b.full_name !== undefined) p.full_name = v.str(b.full_name, 'full_name', 1, 100);
    if (!id) throw notFound('المستخدم غير موجود');
    updateUser(ctx, id, p);
    return ok({ id });
  } },
];
