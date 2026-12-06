import { AppError, notFound } from '../errors.js';
import { hashSecret, generateCode, deleteSessionsFor } from '../auth.js';
import { tx } from '../db.js';
import { audit } from '../audit.js';

export function listGuardians(db) {
  const gs = db.prepare('SELECT id, mobile, full_name, code_status FROM guardians ORDER BY id').all();
  const links = db.prepare(
    `SELECT sg.guardian_id, s.id, s.full_name FROM student_guardians sg JOIN students s ON s.id = sg.student_id ORDER BY s.id`).all();
  return gs.map((g) => ({ ...g, students: links.filter((l) => l.guardian_id === g.id).map((l) => ({ id: l.id, full_name: l.full_name })) }));
}

export function createGuardian(db, now, { mobile, full_name }) {
  try {
    return Number(db.prepare("INSERT INTO guardians (mobile, full_name, code_status, code_version, created_at) VALUES (?,?,'none',0,?)")
      .run(mobile, full_name, now.toISOString()).lastInsertRowid);
  } catch (e) {
    if (/UNIQUE/i.test(String(e.message))) throw new AppError(409, 'CONFLICT', 'رقم الموبايل مسجل بالفعل', 'mobile');
    throw e;
  }
}

const exists = (db, id) => (id && db.prepare('SELECT id FROM guardians WHERE id = ?').get(id)) || null;

// Issue or rotate. Plaintext is returned once and never stored or logged.
export function issueCode(ctx, id) {
  const { db } = ctx;
  if (!exists(db, id)) throw notFound('ولي الأمر غير مسجل');
  const code = generateCode();
  const { hash, salt } = hashSecret(code);
  tx(db, () => {
    db.prepare("UPDATE guardians SET code_hash = ?, code_salt = ?, code_status = 'active', code_version = code_version + 1 WHERE id = ?").run(hash, salt, id);
    deleteSessionsFor(db, 'guardian', id);
    audit(db, ctx.now, { actorType: 'user', actorId: ctx.actor.id, action: 'guardian.code.issue', targetType: 'guardian', targetId: id });
  });
  return code;
}

export function disableCode(ctx, id) {
  const { db } = ctx;
  if (!exists(db, id)) throw notFound('ولي الأمر غير مسجل');
  tx(db, () => {
    db.prepare("UPDATE guardians SET code_hash = NULL, code_salt = NULL, code_status = 'disabled', code_version = code_version + 1 WHERE id = ?").run(id);
    deleteSessionsFor(db, 'guardian', id);
    audit(db, ctx.now, { actorType: 'user', actorId: ctx.actor.id, action: 'guardian.code.disable', targetType: 'guardian', targetId: id });
  });
}
