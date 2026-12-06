import fs from 'node:fs';
import path from 'node:path';
import { AppError } from './errors.js';
import { resolveActor, clientIp } from './auth.js';

const MAX_BODY = 64 * 1024;
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

export const json = (status, body, headers) => ({ status, body, headers });
export const ok = (body) => json(200, body);
export const created = (body) => json(201, body);
export const noContent = () => json(204, null);

function compile(pattern) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  return { re, keys };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    // Oversized bodies are discarded (not buffered) and answered with 413 once fully received.
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { tooLarge = true; chunks.length = 0; } else if (!tooLarge) chunks.push(c);
    });
    req.on('end', () => (tooLarge ? reject(new AppError(413, 'TOO_LARGE', 'حجم الطلب كبير')) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

function securityHeaders(res, cfg) {
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (cfg.cookieSecure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
}

function send(res, status, body, headers = {}) {
  const payload = body === null || body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(status === 204 ? undefined : payload);
}

function sendError(res, err, cfg) {
  if (err instanceof AppError) {
    const e = { code: err.code, message: err.message };
    if (err.field) e.field = err.field;
    Object.assign(e, err.extra || {});
    return send(res, err.status, { error: e });
  }
  cfg.log?.('internal error', err && err.message);
  return send(res, 500, { error: { code: 'INTERNAL', message: 'حصل خطأ غير متوقع' } });
}

function serveStatic(req, res, pathname, publicDir) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 404, { error: { code: 'NOT_FOUND', message: 'غير موجود' } });
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, { error: { code: 'VALIDATION', message: 'مسار غير صحيح' } }); }
  if (rel.includes('\0')) return send(res, 400, { error: { code: 'VALIDATION', message: 'مسار غير صحيح' } });
  if (rel === '/' || rel === '') rel = '/index.html';
  const root = path.resolve(publicDir);
  const file = path.resolve(root, '.' + rel);
  if (file !== root && !file.startsWith(root + path.sep)) return send(res, 404, { error: { code: 'NOT_FOUND', message: 'غير موجود' } });
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, { error: { code: 'NOT_FOUND', message: 'غير موجود' } });
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(file).pipe(res);
  });
}

// routes: [{method, path, auth: 'none'|'any'|[roles], handler(ctx)}]
export function createHandler({ routes, db, config, publicDir }) {
  const table = routes.map((r) => ({ ...r, ...compile(r.path) }));
  return async function handle(req, res) {
    securityHeaders(res, config);
    const now = config.clock ? config.clock() : new Date();
    const cookies = [];
    const ctx = { req, res, db, config, now, ip: clientIp(req, config), actor: null, params: {}, query: {}, body: {},
      setCookie: (c) => cookies.push(c) };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/') && url.pathname !== '/api') return serveStatic(req, res, url.pathname, publicDir);
      ctx.query = Object.fromEntries(url.searchParams);
      let match = null; let pathMatched = false;
      for (const r of table) {
        const m = r.re.exec(url.pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== req.method) continue;
        match = r;
        r.keys.forEach((k, i) => { ctx.params[k] = decodeURIComponent(m[i + 1]); });
        break;
      }
      if (!match) throw pathMatched ? new AppError(405, 'METHOD_NOT_ALLOWED', 'الطريقة غير مسموحة') : new AppError(404, 'NOT_FOUND', 'غير موجود');
      const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
      if (unsafe) {
        if (req.headers['x-requested-with'] !== 'fetch') throw new AppError(403, 'FORBIDDEN', 'طلب غير مسموح');
        const origin = req.headers.origin;
        if (origin && config.hostOrigin && origin !== config.hostOrigin) throw new AppError(403, 'FORBIDDEN', 'طلب غير مسموح');
      }
      if (match.auth !== 'none') {
        ctx.actor = resolveActor(ctx);
        if (!ctx.actor) throw new AppError(401, 'UNAUTHENTICATED', 'لازم تسجل دخول');
        if (Array.isArray(match.auth) && !match.auth.includes(ctx.actor.role)) throw new AppError(403, 'FORBIDDEN', 'غير مصرح لك بهذا الإجراء');
      }
      if (unsafe) {
        const ct = String(req.headers['content-type'] || '');
        const raw = await readBody(req);
        if (raw.trim() !== '') {
          if (!ct.toLowerCase().startsWith('application/json')) throw new AppError(400, 'VALIDATION', 'نوع المحتوى لازم يكون JSON');
          try { ctx.body = JSON.parse(raw); } catch { throw new AppError(400, 'VALIDATION', 'JSON غير صحيح'); }
        }
      }
      const r = (await match.handler(ctx)) || ok({});
      send(res, r.status, r.body, { ...(r.headers || {}), ...(cookies.length ? { 'Set-Cookie': cookies } : {}) });
    } catch (err) {
      if (cookies.length) res.setHeader('Set-Cookie', cookies);
      sendError(res, err, config);
    }
  };
}
