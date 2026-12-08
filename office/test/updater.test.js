'use strict';
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path'); const zlib = require('zlib');
const { createUpdater } = require('../updater.js');
const { createDeviceLogin, machineTokens, parseCred } = require('../ghauth.js');

function zip(files) { // stored zip
  const loc = [], cen = []; let off = 0;
  for (const [n, d] of Object.entries(files)) {
    const nb = Buffer.from(n), h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(nb.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    loc.push(h, nb, d); cen.push(c, nb); off += 30 + nb.length + d.length;
  }
  const cb = Buffer.concat(cen), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(cb.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...loc, cb, e]);
}
const mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));

test('private repo: falls through machine tokens, no manual token', async () => {
  const root = mk(); const seen = [];
  const getFn = async (h, p, t) => { seen.push(t); if (t !== 'good') { const e = new Error('HTTP 404'); e.status = 404; throw e; } return zip({ 'r/office/a.txt': Buffer.from('hi') }); };
  const u = createUpdater({ ROOT: root, iso: () => 'x', getFn, tokens: async () => ['bad', 'good'] });
  const r = await u.run();
  assert.deepStrictEqual(seen, ['', 'bad', 'good']); assert.strictEqual(r.last.ok, true);
  assert.strictEqual(fs.readFileSync(path.join(root, 'office/a.txt'), 'utf8'), 'hi');
});
test('no credentials: asks for in-app login', async () => {
  const getFn = async () => { const e = new Error('HTTP 404'); e.status = 404; throw e; };
  const r = await createUpdater({ ROOT: mk(), iso: () => 'x', getFn }).run();
  assert.strictEqual(r.last.needsLogin, true); assert.strictEqual(r.running, false);
});
test('network error is not a login problem', async () => {
  const r = await createUpdater({ ROOT: mk(), iso: () => 'x', getFn: async () => { throw new Error('ENOTFOUND'); } }).run();
  assert.ok(!r.last.needsLogin);
});
test('machineTokens parses git credential + gh', async () => {
  const r = async (bin) => (bin === 'git' ? 'protocol=https\nhost=github.com\nusername=x\npassword=gittok\n' : 'ghtok\n');
  assert.deepStrictEqual(await machineTokens(r), ['gittok', 'ghtok']); assert.strictEqual(parseCred(''), '');
});
test('device login: pending then token saved', async () => {
  let saved = null, n = 0;
  const postFn = async (h, p) => p.includes('device/code') ? { device_code: 'd', user_code: 'AB-12', interval: 0, expires_in: 60 } : (++n < 2 ? { error: 'authorization_pending' } : { access_token: 'gho_x' });
  const l = createDeviceLogin({ save: (t) => { saved = t; }, postFn, sleep: async () => {} });
  const s = await l.start(); assert.strictEqual(s.userCode, 'AB-12');
  for (let i = 0; i < 20 && l.status().state === 'waiting'; i++) await new Promise((r) => setTimeout(r, 5));
  assert.strictEqual(saved, 'gho_x'); assert.strictEqual(l.status().state, 'done');
});
