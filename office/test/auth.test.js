'use strict';
// auth.js with a fake `claude` executable (POSIX shell script); no real login happens.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const makeAuth = require('../auth.js');

const posix = process.platform !== 'win32';
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'quad-auth-'));
const until = async (f) => { for (let i = 0; i < 600 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };
function script(file, body) { fs.writeFileSync(file, '#!/bin/sh\n' + body); fs.chmodSync(file, 0o755); return file; }
const mk = (dir, bin, extraEnv = {}) => makeAuth({ findClaude: () => bin, childEnv: () => ({ PATH: process.env.PATH, ANTHROPIC_API_KEY: 'secret', ...extraEnv }), dataDir: path.join(dir, 'data'), log: () => {} });

test('status: not available when claude is missing', async () => {
  const a = makeAuth({ findClaude: () => null, childEnv: () => ({}), dataDir: tmp(), log: () => {} });
  assert.deepStrictEqual(await a.status(), { available: false, loggedIn: false });
});

test('status: parses --json, strips API env vars, caches for 8 s unless forced', { skip: !posix }, async () => {
  const dir = tmp(); const out = path.join(dir, 'out.txt');
  const bin = script(path.join(dir, 'claude'), `echo "$@ key=$ANTHROPIC_API_KEY" >> "${out}"\necho '{"loggedIn":true,"authMethod":"claudeai"}'\n`);
  const a = mk(dir, bin);
  const v = await a.status();
  assert.strictEqual(v.available, true); assert.strictEqual(v.loggedIn, true); assert.strictEqual(v.method, 'claudeai');
  assert.strictEqual(fs.readFileSync(out, 'utf-8').trim(), 'auth status --json key='); // ANTHROPIC_API_KEY removed
  await a.status(); assert.strictEqual(fs.readFileSync(out, 'utf-8').trim().split('\n').length, 1); // cached
  await a.status(true); assert.strictEqual(fs.readFileSync(out, 'utf-8').trim().split('\n').length, 2);
});

test('status: authMethod none or junk output means logged out', { skip: !posix }, async () => {
  const dir = tmp();
  const a = mk(dir, script(path.join(dir, 'c1'), `echo '{"loggedIn":true,"authMethod":"none"}'\n`));
  assert.strictEqual((await a.status()).loggedIn, false);
  const b = mk(dir, script(path.join(dir, 'c2'), 'echo not json\n'));
  assert.strictEqual((await b.status()).loggedIn, false);
});

test('a .cmd launcher is wrapped for cmd.exe with every argument quoted', { skip: !posix }, async () => {
  const dir = tmp(); const out = path.join(dir, 'argv.txt');
  // ComSpec stands in for cmd.exe and records the argv it receives.
  const comspec = script(path.join(dir, 'fakecmd'), `for x in "$@"; do printf '%s\\n' "$x" >> "${out}"; done\necho '{"loggedIn":false}'\n`);
  const old = process.env.ComSpec; process.env.ComSpec = comspec;
  try {
    const a = mk(dir, 'C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd');
    await a.status(true);
  } finally { if (old === undefined) delete process.env.ComSpec; else process.env.ComSpec = old; }
  const argv = fs.readFileSync(out, 'utf-8').split('\n').filter(Boolean);
  assert.deepStrictEqual(argv.slice(0, 3), ['/d', '/s', '/c']);
  assert.strictEqual(argv[3], '""C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd" "auth" "status" "--json""');
});

test('start: BROWSER shim captures the OAuth URL, poll reports it; stop kills the child', { skip: !posix }, async () => {
  const dir = tmp(); const out = path.join(dir, 'argv.txt');
  const bin = script(path.join(dir, 'claude'), `echo "$@" > "${out}"\n"$BROWSER" 'https://claude.ai/oauth/authorize?code=1'\nsleep 30\n`);
  const a = mk(dir, bin);
  assert.deepStrictEqual(a.start(), { ok: true });
  const shim = path.join(dir, 'data', 'browser-shim.sh');
  assert.ok(fs.existsSync(shim)); assert.ok(fs.statSync(shim).mode & 0o100);
  assert.ok(fs.existsSync(path.join(dir, 'data', 'browser-shim.js')));
  await until(() => a.poll().phase === 'waiting');
  const p = a.poll();
  assert.strictEqual(p.phase, 'waiting'); assert.strictEqual(p.url, 'https://claude.ai/oauth/authorize?code=1');
  assert.strictEqual(fs.readFileSync(out, 'utf-8').trim(), 'auth login --claudeai');
  a.stop();
});

test('start: not found; code() accepts only plausible codes and needs a running login', { skip: !posix }, async () => {
  const none = makeAuth({ findClaude: () => null, childEnv: () => ({}), dataDir: tmp(), log: () => {} });
  assert.strictEqual(none.start().ok, false);
  assert.strictEqual(none.code('abcdef123456'), false); // nothing running
  const dir = tmp();
  const a = mk(dir, script(path.join(dir, 'claude'), 'read line\nsleep 30\n'));
  a.start();
  assert.strictEqual(a.code('short'), false);
  assert.strictEqual(a.code('bad code with spaces!!'), false);
  assert.strictEqual(a.code(123456), false);
  assert.strictEqual(a.code('abcDEF-123_456'.replace('_', '.')), true);
  a.stop();
});

test('a failing login exit sets phase error', { skip: !posix }, async () => {
  const dir = tmp();
  const a = mk(dir, script(path.join(dir, 'claude'), 'exit 3\n'));
  a.start();
  await until(() => a.poll().phase === 'error');
  assert.strictEqual(a.poll().error, 'login exited with code 3');
});
