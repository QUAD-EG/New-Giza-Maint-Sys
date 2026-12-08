'use strict';
// Smoke test: runs a COPY of the server (js files + a stub index.html) in a temp folder, so the real
// office/data and projects/ are never touched. Free port is picked first and passed with --port.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const SRC = path.join(__dirname, '..');
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
function req(port, method, p, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(c).toString() }));
    });
    r.on('error', reject); r.end(body);
  });
}

test('server smoke: serves /, rejects bad POSTs, unknown API paths and path traversal', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-srv-'));
  const off = path.join(root, 'office');
  fs.mkdirSync(path.join(off, 'static'), { recursive: true });
  for (const f of fs.readdirSync(SRC)) if (f.endsWith('.js')) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  for (const f of ['chat-settings.json']) if (fs.existsSync(path.join(SRC, f))) fs.copyFileSync(path.join(SRC, f), path.join(off, f));
  fs.writeFileSync(path.join(off, 'static', 'index.html'), '<!doctype html><title>stub</title>');
  fs.mkdirSync(path.join(root, 'company'));
  fs.writeFileSync(path.join(root, 'company', 'pricing.json'), '{}');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(off, 'server.js'), '--port', String(port)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: process.env.PATH } });
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  t.after(() => { child.kill(); });
  let up = false;
  for (let i = 0; i < 100 && !up && child.exitCode === null; i++) {
    if (/Serving on/.test(log)) up = true; else await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(up, 'server did not start: ' + log);

  const home = await req(port, 'GET', '/');
  assert.strictEqual(home.status, 200); assert.match(home.headers['content-type'], /text\/html/); assert.match(home.body, /stub/);

  const wrongType = await req(port, 'POST', '/api/plans', '{}', { 'Content-Type': 'text/plain' });
  assert.strictEqual(wrongType.status, 415);

  const badJson = await req(port, 'POST', '/api/plans', '{not json', { 'Content-Type': 'application/json' });
  assert.ok(badJson.status >= 400 && badJson.status < 500, 'bad JSON -> 4xx, got ' + badJson.status);
  assert.ok(Array.isArray(JSON.parse(badJson.body).errors));

  const unknown = await req(port, 'GET', '/api/nope');
  assert.strictEqual(unknown.status, 404);

  const trav = await req(port, 'GET', '/..%2f..%2fetc%2fpasswd');
  assert.ok(trav.status >= 400, 'traversal must not be served, got ' + trav.status);
  assert.ok(!/root:/.test(trav.body));
});
