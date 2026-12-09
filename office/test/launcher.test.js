'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const fs = require('fs');
const path = require('path');

test('launcher keeps the server while a job or phone session is active', async () => {
  let state = { busy: false, remote: { hasPassword: false, enabled: false } };
  const srv = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/active') return res.end(JSON.stringify({ busy: state.busy }));
    if (req.url === '/api/remote/status') return res.end(JSON.stringify(state.remote));
    res.end('{}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.PORT = String(srv.address().port);
  const launcher = require('../launcher.js'); // does not start anything when required
  assert.strictEqual(launcher.PORT, srv.address().port);
  assert.strictEqual(await launcher.shouldKeepServer(), false);
  state.busy = true;
  assert.strictEqual(await launcher.shouldKeepServer(), true);
  state.busy = false;
  state.remote = { hasPassword: true, enabled: false };
  assert.strictEqual(await launcher.shouldKeepServer(), false);
  state.remote = { hasPassword: true, enabled: true };
  assert.strictEqual(await launcher.shouldKeepServer(), true);
  srv.close();
});

test('start-office.vbs resolves node without a hardcoded foreign path', () => {
  const v = fs.readFileSync(path.join(__dirname, '..', '..', 'start-office.vbs'), 'utf8');
  assert.ok(!/D:\\ss\\/i.test(v));
  assert.ok(/node-runtime\\node\.exe/.test(v));
  assert.ok(/FindOnPath/.test(v));
  assert.ok(/ProgramFiles%[^\n]*nodejs\\node\.exe/.test(v));
});
