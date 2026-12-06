import crypto from 'node:crypto';
import { AppError, forbidden } from './errors.js';
import { audit } from './audit.js';

const SCRYPT = { N: 16384, r: 8, p: 1 };
const SESSION_MS = 30 * 60 * 1000;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 5;
const MAX_IP_FAILS = 30;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

export function hashSecret(secret, saltHex = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(secret, Buffer.from(saltHex, 'hex'), 64, SCRYPT).toString('hex');
  return { hash, salt: saltHex };
}
export function verifySecret(secret, hashHex, saltHex) {
  const got = Buffer.from(hashSecret(secret, saltHex).hash, 'hex');
  const want = Buffer.from(hashHex, 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
export const packPassword = (pw) => { const { hash, salt } = hashSecret(pw); return `${salt}:${hash}`; };
export function checkPassword(pw, packed) {
  const [salt, hash] = String(packed).split(':');
  return verifySecret(pw, hash, salt);
}
// Burn comparable time for unknown identifiers so login timing does not reveal existence.
const DUMMY = hashSecret('dummy-secret-value');

export function generateCode(len = 10) {
  let s = '';
  for (let i = 0; i < len; i++) s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  return s;
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const idHash = (cfg, type, ident) => crypto.createHmac('sha256', cfg.sessionSecret).update(`${type}:${ident}`).digest('hex');

export function clientIp(req, cfg) {
  if (cfg.trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

function checkBlocked(ctx, type, ident) {
  const since = new Date(ctx.now.getTime() - WINDOW_MS).toISOString();
  const h = idHash(ctx.config, type, ident);
  const rows = ctx.db.prepare(
    `SELECT at FROM login_attempts WHERE identifier = ? AND success = 0 AND at >= ?
       AND id > COALESCE((SELECT MAX(id) FROM login_attempts WHERE identifier = ? AND success = 1), 0)
     ORDER BY at DESC`).all(h, since, h);
  const ipFails = ctx.db.prepare('SELECT COUNT(*) AS c FROM login_attempts WHERE ip = ? AND success = 0 AND at >= ?').get(ctx.ip, since).c;
  if (rows.length >= MAX_FAILS || ipFails >= MAX_IP_FAILS) {
    const last = rows.length ? Date.parse(rows[0].at) : ctx.now.getTime();
    const retry = Math.max(1, Math.ceil((last + WINDOW_MS - ctx.now.getTime()) / 1000));
    audit(ctx.db, ctx.now, { actorType: type, action: 'login.blocked', detail: { by: rows.length >= MAX_FAILS ? 'identifier' : 'ip' } });
    throw new AppError(429, 'RATE_LIMITED', 'محاولات كتير غلط. حاول تاني بعد شوية أو تواصل مع المركز', undefined, { retry_after_seconds: retry });
  }
  return h;
}
function recordAttempt(ctx, type, h, success) {
  ctx.db.prepare('INSERT INTO login_attempts (subject_type, identifier, success, ip, at) VALUES (?,?,?,?,?)')
    .run(type, h, success ? 1 : 0, ctx.ip, ctx.now.toISOString());
}

export function createSession(ctx, type, id) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = ctx.now.toISOString();
  ctx.db.prepare('INSERT INTO sessions (token_hash, subject_type, subject_id, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?)')
    .run(sha256(token), type, id, now, now, new Date(ctx.now.getTime() + SESSION_MS).toISOString());
  ctx.setCookie(`sid=${token}; HttpOnly; SameSite=Strict; Path=/${ctx.config.cookieSecure ? '; Secure' : ''}`);
}
export function clearCookie(ctx) {
  ctx.setCookie(`sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${ctx.config.cookieSecure ? '; Secure' : ''}`);
}
export function deleteSessionsFor(db, type, id) {
  db.prepare('DELETE FROM sessions WHERE subject_type = ? AND subject_id = ?').run(type, id);
}

function parseCookies(h) {
  const out = {};
  for (const part of String(h || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

// Returns actor {type,id,role,full_name,token_hash} or null; slides expiry.
export function resolveActor(ctx) {
  const token = parseCookies(ctx.req.headers.cookie).sid;
  if (!token) return null;
  const th = sha256(token);
  const s = ctx.db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(th);
  if (!s) return null;
  if (s.expires_at <= ctx.now.toISOString()) {
    ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(th);
    return null;
  }
  let actor = null;
  if (s.subject_type === 'user') {
    const u = ctx.db.prepare('SELECT id, role, full_name, active FROM users WHERE id = ?').get(s.subject_id);
    if (u && u.active) actor = { type: 'user', id: u.id, role: u.role, full_name: u.full_name };
  } else {
    const g = ctx.db.prepare('SELECT id, full_name, code_status FROM guardians WHERE id = ?').get(s.subject_id);
    if (g && g.code_status === 'active') actor = { type: 'guardian', id: g.id, role: 'guardian', full_name: g.full_name };
  }
  if (!actor) {
    ctx.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(th);
    return null;
  }
  ctx.db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?')
    .run(ctx.now.toISOString(), new Date(ctx.now.getTime() + SESSION_MS).toISOString(), th);
  actor.token_hash = th;
  return actor;
}

const BAD_STAFF = () => new AppError(401, 'INVALID_CREDENTIALS', 'اسم المستخدم أو كلمة السر غير صحيحة');
const BAD_GUARDIAN = () => new AppError(401, 'INVALID_CREDENTIALS', 'بيانات الدخول غير صحيحة. تواصل مع المركز');

export function staffLogin(ctx, username, password) {
  const h = checkBlocked(ctx, 'user', username);
  const u = ctx.db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  const ok = u ? checkPassword(password, u.password_hash) : (verifySecret(password, DUMMY.hash, DUMMY.salt), false);
  if (!ok || !u.active) {
    recordAttempt(ctx, 'user', h, false);
    audit(ctx.db, ctx.now, { actorType: 'user', actorId: u ? u.id : null, action: 'login.fail', detail: { reason: !u ? 'unknown' : (!u.active ? 'inactive' : 'password') } });
    throw BAD_STAFF();
  }
  recordAttempt(ctx, 'user', h, true);
  createSession(ctx, 'user', u.id);
  audit(ctx.db, ctx.now, { actorType: 'user', actorId: u.id, action: 'login.ok' });
  return { user: { id: u.id, role: u.role, full_name: u.full_name } };
}

export function guardianLogin(ctx, mobile, code) {
  const h = checkBlocked(ctx, 'guardian', mobile);
  const g = ctx.db.prepare('SELECT * FROM guardians WHERE mobile = ?').get(mobile);
  let reason = null;
  if (!g) reason = 'unknown';
  else if (g.code_status !== 'active') reason = g.code_status === 'disabled' ? 'code_disabled' : 'no_code';
  const ok = reason ? (verifySecret(code, DUMMY.hash, DUMMY.salt), false) : verifySecret(code, g.code_hash, g.code_salt);
  if (!ok) {
    recordAttempt(ctx, 'guardian', h, false);
    audit(ctx.db, ctx.now, { actorType: 'guardian', actorId: g ? g.id : null, action: 'login.fail', detail: { reason: reason || 'code' } });
    throw BAD_GUARDIAN();
  }
  recordAttempt(ctx, 'guardian', h, true);
  createSession(ctx, 'guardian', g.id);
  audit(ctx.db, ctx.now, { actorType: 'guardian', actorId: g.id, action: 'login.ok' });
  return { guardian: { id: g.id, full_name: g.full_name } };
}

// Student-scoped access guard (default deny). Returns the student row.
// Guardian: 403 with identical body whether or not the student exists. Staff: 404 if missing.
export function requireStudentAccess(db, actor, studentId, { staffWrite = false } = {}) {
  const st = studentId ? db.prepare(
    `SELECT s.*, h.teacher_id FROM students s JOIN halaqat h ON h.id = s.halaqa_id WHERE s.id = ?`).get(studentId) : null;
  if (actor.role === 'guardian') {
    const linked = st && db.prepare('SELECT 1 FROM student_guardians WHERE student_id = ? AND guardian_id = ?').get(st.id, actor.id);
    if (!linked || staffWrite) throw forbidden();
    return st;
  }
  if (!st) throw new AppError(404, 'NOT_FOUND', 'الطالب غير موجود');
  if (actor.role === 'teacher') {
    if (st.teacher_id !== actor.id) throw forbidden();
  } else if (actor.role === 'director') {
    if (staffWrite) throw forbidden();
  } else throw forbidden();
  return st;
}
