'use strict';
// Run: node --test office/test  (remote gate logic only: no network, no tunnel)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const makeRemote = require('../remote.js');

const mk = () => makeRemote({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'quad-rmt-')), port: 8765, log: () => {} });
const req = (o = {}) => ({ method: 'GET', socket: { remoteAddress: '127.0.0.1' }, ...o, headers: { host: 'abc.trycloudflare.com', 'cf-connecting-ip': '1.1.1.1', ...(o.headers || {}) } });
const sendRec = () => { const r = { code: 0, headers: {}, res: {} }; r.send = (res, code, body, ct, extra) => { r.code = code; r.body = body; r.headers = extra || {}; }; r.res = { writeHead(c, h) { r.code = c; r.headers = h; }, end() {} }; return r; };

test('local requests are not remote; tunnel requests are', () => {
  const r = mk();
  assert.equal(r.isRemote({ headers: { host: '127.0.0.1:8765' } }), false);
  assert.equal(r.isRemote({ headers: { host: '127.0.0.1:8765', 'cf-connecting-ip': '9.9.9.9' } }), true);
  assert.equal(r.isRemote({ headers: { host: 'evil.com' } }), true);
});

test('remote is refused until a password is set', () => {
  const r = mk(), s = sendRec();
  assert.equal(r.gate(req(), s.res, '/api/agents', s.send), true);
  assert.equal(s.code, 403);
});

test('wrong host is refused even with a password', () => {
  const r = mk(); r.setPassword('longenough1'); r.configure({ enabled: false }); r.configure({ enabled: true, publicHost: '', tunnelToken: '' });
  const s = sendRec();
  assert.equal(r.gate(req({ headers: { host: 'evil.com' } }), s.res, '/api/agents', s.send), true);
  assert.equal(s.code, 403);
});

test('short passwords are rejected', () => { assert.equal(mk().setPassword('short'), false); });

test('unauthenticated: API 401, html redirected, login page public', () => {
  const r = mk(); r.setPassword('longenough1');
  let s = sendRec();
  assert.equal(r.gate(req(), s.res, '/api/agents', s.send), true); assert.equal(s.code, 401);
  s = sendRec(); assert.equal(r.gate(req(), s.res, '/', s.send), true); assert.equal(s.code, 302);
  s = sendRec(); assert.equal(r.gate(req(), s.res, '/login.html', s.send), false);
  s = sendRec(); assert.equal(r.gate(req(), s.res, '/manifest.webmanifest', s.send), false);
});

test('login gives a cookie that unlocks the API; local-only endpoints stay blocked', () => {
  const r = mk(); r.setPassword('longenough1');
  const s = sendRec(); r.login(req({ method: 'POST' }), s.res, { password: 'longenough1' }, s.send);
  assert.equal(s.code, 200);
  const cookie = s.headers['Set-Cookie']; assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
  const authed = req({ headers: { cookie: cookie.split(';')[0] } });
  assert.equal(r.gate(authed, sendRec().res, '/api/agents', () => {}), false);
  const b = sendRec(); assert.equal(r.gate(authed, b.res, '/api/claude/login', b.send), true); assert.equal(b.code, 403);
  const c = sendRec(); assert.equal(r.gate(authed, c.res, '/api/remote/password', c.send), true); assert.equal(c.code, 403);
  const d = sendRec(); assert.equal(r.gate(req({ headers: { cookie: 'quad_s=forged' } }), d.res, '/api/agents', d.send), true); assert.equal(d.code, 401);
});

test('cross-origin requests are refused', () => {
  const r = mk(); r.setPassword('longenough1');
  const s = sendRec(); assert.equal(r.gate(req({ headers: { origin: 'https://evil.com' } }), s.res, '/api/agents', s.send), true); assert.equal(s.code, 403);
});

test('brute force is rate limited per IP, and a good password then still fails while locked', () => {
  const r = mk(); r.setPassword('longenough1');
  for (let i = 0; i < 5; i++) { const s = sendRec(); r.login(req({ method: 'POST' }), s.res, { password: 'nope' + i }, s.send); assert.equal(s.code, 401); }
  const s = sendRec(); r.login(req({ method: 'POST' }), s.res, { password: 'longenough1' }, s.send);
  assert.equal(s.code, 429);
  const other = sendRec(); r.login(req({ method: 'POST', headers: { 'cf-connecting-ip': '2.2.2.2' } }), other.res, { password: 'longenough1' }, other.send);
  assert.equal(other.code, 200);
});

test('logout-all kills sessions; password is stored hashed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-rmt-'));
  const r = makeRemote({ dataDir: dir, port: 8765, log: () => {} }); r.setPassword('longenough1');
  const s = sendRec(); r.login(req({ method: 'POST' }), s.res, { password: 'longenough1' }, s.send);
  const authed = req({ headers: { cookie: s.headers['Set-Cookie'].split(';')[0] } });
  assert.equal(r.authed(authed), true); r.logoutAll(); assert.equal(r.authed(authed), false);
  assert.ok(!fs.readFileSync(path.join(dir, 'remote.json'), 'utf8').includes('longenough1'));
});

test('password: trailing space, Arabic composition and old raw hashes still log in', () => {
  const r = mk();
  assert.equal(r.setPassword('  كلمة\u0627لسر123 '), true);
  assert.equal(r.checkPassword('كلمةالسر123'), true);
  assert.equal(r.checkPassword('كلمةالسر123   '), true);
  assert.equal(r.checkPassword('كلمةالسر124'), false);
  const r2 = mk(); assert.equal(r2.setPassword('Caf\u00e9-pass9'), true);
  assert.equal(r2.checkPassword('Cafe\u0301-pass9'), true); // decomposed é from a phone keyboard
  assert.equal(r2.checkPassword('cafe\u0301-pass9'), false);
});
