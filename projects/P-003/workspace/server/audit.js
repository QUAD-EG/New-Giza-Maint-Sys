// audit_log writer (NFR-10). Never pass secrets in detail.
export function audit(db, now, { actorType, actorId = null, action, targetType = null, targetId = null, detail = null }) {
  db.prepare('INSERT INTO audit_log (at, actor_type, actor_id, action, target_type, target_id, detail_json) VALUES (?,?,?,?,?,?,?)')
    .run(now.toISOString(), actorType, actorId, action, targetType, targetId, detail ? JSON.stringify(detail) : null);
}
export const actorAudit = (actor) => ({ actorType: actor ? actor.type : 'anonymous', actorId: actor ? actor.id : null });

export function purgeOld(db, now) {
  const cutoff = new Date(now.getTime() - 90 * 86400e3).toISOString();
  db.prepare('DELETE FROM audit_log WHERE at < ?').run(cutoff);
  db.prepare('DELETE FROM login_attempts WHERE at < ?').run(cutoff);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now.toISOString());
}
