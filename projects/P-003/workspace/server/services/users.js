import { AppError, notFound } from '../errors.js';
import { packPassword, deleteSessionsFor } from '../auth.js';
import { audit } from '../audit.js';
import { tx } from '../db.js';

const isUnique = (e) => /UNIQUE/i.test(String(e.message));

export const listUsers = (db, role) => (role
  ? db.prepare('SELECT id, username, role, full_name, active FROM users WHERE role = ? ORDER BY id').all(role)
  : db.prepare('SELECT id, username, role, full_name, active FROM users ORDER BY id').all())
  .map((u) => ({ ...u, active: !!u.active }));

export function createUser(ctx, { username, password, role, full_name }) {
  try {
    const r = ctx.db.prepare('INSERT INTO users (username, password_hash, role, full_name, active, created_at) VALUES (?,?,?,?,1,?)')
      .run(username, packPassword(password), role, full_name, ctx.now.toISOString());
    const id = Number(r.lastInsertRowid);
    audit(ctx.db, ctx.now, { actorType: 'user', actorId: ctx.actor.id, action: 'user.create', targetType: 'user', targetId: id, detail: { role } });
    return id;
  } catch (e) {
    if (isUnique(e)) throw new AppError(409, 'CONFLICT', 'اسم المستخدم موجود بالفعل', 'username');
    throw e;
  }
}

export function updateUser(ctx, id, p) {
  const u = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) throw notFound('المستخدم غير موجود');
  if (p.active === false && u.id === ctx.actor.id) throw new AppError(409, 'CONFLICT', 'ماينفعش توقف حسابك بنفسك', 'active');
  tx(ctx.db, () => {
    if (p.full_name !== undefined) ctx.db.prepare('UPDATE users SET full_name = ? WHERE id = ?').run(p.full_name, id);
    if (p.active !== undefined) ctx.db.prepare('UPDATE users SET active = ? WHERE id = ?').run(p.active ? 1 : 0, id);
    if (p.password !== undefined) ctx.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(packPassword(p.password), id);
    if (p.password !== undefined || p.active === false) deleteSessionsFor(ctx.db, 'user', id);
    audit(ctx.db, ctx.now, { actorType: 'user', actorId: ctx.actor.id, action: 'user.update', targetType: 'user', targetId: id,
      detail: { fields: Object.keys(p) } });
  });
}
