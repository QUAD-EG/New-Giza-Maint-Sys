'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { machineTokens, createDeviceLogin, parseCred, CLIENT_ID } = require('../ghauth.js');

const until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 2)); };
const codeReply = { device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', interval: 1, expires_in: 900 };

test('parseCred reads the password line only', () => {
  assert.strictEqual(parseCred('protocol=https\nusername=x\npassword=tok123\n'), 'tok123');
  assert.strictEqual(parseCred('username=x\n'), '');
  assert.strictEqual(parseCred(''), '');
  assert.strictEqual(parseCred(undefined), '');
});

test('machineTokens collects git credential and gh tokens, skips empties', async () => {
  const calls = [];
  const r = async (bin, args) => { calls.push(bin + ' ' + args.join(' ')); return bin === 'git' ? 'password=gitTok\n' : 'ghTok\n'; };
  assert.deepStrictEqual(await machineTokens(r), ['gitTok', 'ghTok']);
  assert.deepStrictEqual(calls, ['git credential fill', 'gh auth token']);
  assert.deepStrictEqual(await machineTokens(async () => ''), []);
});

test('device login: waiting -> pending/slow_down -> done saves the token', async () => {
  const replies = [{ error: 'authorization_pending' }, { error: 'slow_down' }, { access_token: 'gho_x' }];
  const sleeps = []; const posted = []; let saved = null;
  const dl = createDeviceLogin({
    save: (t) => { saved = t; },
    sleep: async (ms) => { sleeps.push(ms); },
    postFn: async (host, p, form) => { posted.push(p); assert.strictEqual(host, 'github.com'); assert.strictEqual(form.client_id, CLIENT_ID); return p === '/login/device/code' ? codeReply : replies.shift(); },
  });
  const st = await dl.start();
  assert.strictEqual(st.state, 'waiting'); assert.strictEqual(st.userCode, 'ABCD-1234');
  await until(() => dl.status().state !== 'waiting');
  assert.strictEqual(dl.status().state, 'done'); assert.strictEqual(saved, 'gho_x');
  assert.deepStrictEqual(sleeps, [1000, 1000, 6000]); // slow_down adds 5 s
  assert.strictEqual(posted.length, 4);
});

test('device login: denied -> error with message; start failure -> error', async () => {
  const a = createDeviceLogin({ save: () => { throw new Error('no'); }, sleep: async () => {}, postFn: async (h, p) => (p === '/login/device/code' ? codeReply : { error: 'access_denied', error_description: 'denied' }) });
  await a.start(); await until(() => a.status().state !== 'waiting');
  assert.strictEqual(a.status().state, 'error'); assert.strictEqual(a.status().msg, 'denied');
  const b = createDeviceLogin({ save: () => {}, postFn: async () => ({ error: 'bad', error_description: 'nope' }) });
  assert.strictEqual((await b.start()).state, 'error'); assert.match(b.status().msg, /nope/);
  const c = createDeviceLogin({ save: () => {}, postFn: async () => { throw new Error('net'); } });
  assert.match((await c.start()).msg, /net/);
});

test('device login: save failure -> error; concurrent start() makes one request', async () => {
  let codeCalls = 0;
  const dl = createDeviceLogin({
    save: () => { const e = new Error('x'); e.code = 'EACCES'; throw e; }, sleep: async () => {},
    postFn: async (h, p) => { if (p === '/login/device/code') { codeCalls++; return codeReply; } return { access_token: 't' }; },
  });
  await Promise.all([dl.start(), dl.start()]);
  assert.strictEqual(codeCalls, 1);
  await until(() => dl.status().state !== 'waiting');
  assert.strictEqual(dl.status().state, 'error'); assert.match(dl.status().msg, /EACCES/);
});
