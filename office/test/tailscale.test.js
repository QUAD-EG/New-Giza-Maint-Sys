'use strict';
// Run: node --test office/test  (Tailscale logic with stubbed processes: no network, no installs)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const makeTs = require('../tailscale.js');
const makeRemote = require('../remote.js');

const EXE = 'C:\\Program Files\\Tailscale\\tailscale.exe';
function mk(over = {}) {
  const calls = []; const state = { installed: false, backend: 'NeedsLogin', serving: false };
  const deps = {
    platform: 'win32', env: { ProgramFiles: 'C:\\Program Files', PATH: '' }, pollMs: 0,
    exists: (p) => state.installed && p === EXE,
    download: async () => { calls.push('download'); },
    spawn: (bin, args, xenv) => {
      calls.push([bin, ...args].join(' '));
      if (xenv) { args = args.concat(Object.values(xenv)); calls[calls.length - 1] += ' ' + Object.values(xenv).join(' '); }
      const p = new EventEmitter(); p.stdout = new EventEmitter(); p.stderr = new EventEmitter(); p.kill = () => {};
      if (/setup/.test(args.join(' '))) setImmediate(() => { state.installed = true; p.emit('exit', 0); });
      else setImmediate(() => p.stderr.emit('data', 'To authenticate, visit:\n\n\thttps://login.tailscale.com/a/abc123\n'));
      state.proc = p; return p;
    },
    run: async (bin, args) => {
      calls.push([bin, ...args].join(' '));
      if (args[0] === 'status') return { code: 0, out: JSON.stringify({ BackendState: state.backend, Self: { DNSName: 'quad-pc.taileac089.ts.net.' } }), err: '' };
      if (args[0] === 'serve' && args[1] === 'status') return { code: 0, out: state.serving ? 'https://quad-pc.taileac089.ts.net (tailnet only)\n|-- / proxy http://127.0.0.1:8765\n' : 'No serve config', err: '' };
      if (args[0] === 'serve' && args[1] === '--bg') { state.serving = true; return { code: 0, out: '', err: '' }; }
      if (args[0] === 'serve' && args[2] === 'off') { state.serving = false; return { code: 0, out: '', err: '' }; }
      return { code: 1, out: '', err: 'x' };
    },
    ...over,
  };
  return { ts: makeTs({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'quad-ts-')), port: 8765, log: () => {}, deps }), calls, state };
}
const tick = () => new Promise((r) => setTimeout(r, 30));

test('full flow: missing -> install -> login URL -> serve -> url -> stop', async () => {
  const { ts, calls, state } = mk();
  assert.equal((await ts.status()).installed, false);
  assert.deepEqual(await ts.serve(), { ok: false, error: 'Tailscale مش متسطّب' });
  await ts.install(); await tick();
  let s = await ts.status();
  assert.equal(s.installed, true); assert.equal(s.signedIn, false);
  assert.ok(calls.includes('download'));
  assert.ok(calls.some((c) => /start "" \/wait "%QUAD_TS_SETUP%" \/quiet/.test(c) && c.includes('tailscale-setup.exe')));
  assert.equal((await ts.serve()).ok, false); // not signed in yet
  ts.login(); await tick();
  s = await ts.status();
  assert.equal(s.phase, 'logging-in'); assert.equal(s.loginUrl, 'https://login.tailscale.com/a/abc123');
  state.backend = 'Running';
  s = await ts.status();
  assert.equal(s.signedIn, true); assert.equal(s.phase, 'idle'); assert.equal(s.serving, false);
  assert.deepEqual(await ts.serve(), { ok: true });
  assert.ok(calls.includes(EXE + ' serve --bg --https=443 http://127.0.0.1:8765'));
  s = await ts.status();
  assert.equal(s.serving, true); assert.equal(s.url, 'https://quad-pc.taileac089.ts.net');
  assert.equal((await ts.stop()).ok, true);
  assert.equal((await ts.status()).serving, false);
});

test('install is refused off Windows and failures are reported', async () => {
  assert.equal((await mk({ platform: 'linux' }).ts.install()).ok, false);
  const m = mk({ download: async () => { throw new Error('download HTTP 500'); } });
  await m.ts.install(); await tick();
  const s = await m.ts.status();
  assert.equal(s.phase, 'error'); assert.match(s.error, /500/);
});

test('serve failure surfaces the CLI message', async () => {
  const m = mk(); m.state.installed = true; m.state.backend = 'Running';
  const base = m.ts; // rebuild with failing serve
  const m2 = mk({ run: async (b, a) => (a[0] === 'status' ? { code: 0, out: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'a.b.ts.net.' } }), err: '' } : { code: 1, out: '', err: 'HTTPS not enabled' }) });
  m2.state.installed = true;
  const r = await m2.ts.serve();
  assert.equal(r.ok, false); assert.match(r.error, /HTTPS not enabled/); assert.ok(base);
});

process.env.QUAD_NO_TUNNEL = '1'; // never start/download a real cloudflared tunnel from a test (hung CI for minutes)
test('remote: ts.net host allowed, password still required, tailscale is default mode', () => {
  const r = makeRemote({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'quad-rmt-')), port: 8765, log: () => {} });
  const q = { method: 'GET', socket: { remoteAddress: '127.0.0.1' }, headers: { host: 'quad-pc.taileac089.ts.net' } };
  const rec = { code: 0 }; const send = (res, code) => { rec.code = code; };
  assert.equal(r.isRemote(q), true);
  assert.equal(r.gate(q, { writeHead() {}, end() {} }, '/api/agents', send), true); assert.equal(rec.code, 403); // no password yet
  assert.equal(r.status().mode, 'tailscale');
  r.setPassword('longenough1');
  assert.equal(r.gate(q, { writeHead(c) { rec.code = c; }, end() {} }, '/api/agents', send), true); assert.equal(rec.code, 401); // reaches login wall
  r.configure({ mode: 'tunnel' }); assert.equal(r.status().mode, 'tunnel');
});
