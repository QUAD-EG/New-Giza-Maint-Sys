'use strict';
// Run: node --test office/test/*.test.js  (Git Bash provisioning with stubbed network/processes)
const test = require('node:test');
const assert = require('node:assert');
const makeGs = require('../gitshell.js');

const DATA = 'C:\\quad\\office\\data';
const PB = DATA + '\\bin\\PortableGit\\bin\\bash.exe';
function mk(over = {}) {
  const files = new Set(over.files || []); const calls = [];
  const deps = {
    platform: 'win32', env: { ProgramFiles: 'C:\\Program Files', PROCESSOR_ARCHITECTURE: 'AMD64' },
    exists: (p) => files.has(p),
    json: async () => { calls.push('json'); return { assets: [{ name: 'PortableGit-2.50.0-32-bit.7z.exe', browser_download_url: 'https://github.com/x/32.exe' }, { name: 'PortableGit-2.50.0-64-bit.7z.exe', browser_download_url: 'https://github.com/x/64.exe', digest: over.noDigest ? undefined : 'sha256:' + 'a'.repeat(64) }] }; },
    download: async (u) => { calls.push('dl ' + u); },
    run: async (bin, args) => { calls.push('run ' + args.join(' ')); if (!over.failExtract) files.add(PB); return { code: 0, err: '' }; },
    sha256: async () => over.sha || 'a'.repeat(64),
    rm: () => {},
    ...over.deps,
  };
  return { gs: makeGs({ dataDir: DATA, deps }), calls, files };
}

test('uses system Git Bash, downloads nothing', async () => {
  const sys = 'C:\\Program Files\\Git\\bin\\bash.exe';
  const { gs, calls } = mk({ files: [sys] });
  await gs.ensure();
  assert.strictEqual(gs.bashPath(), sys); assert.strictEqual(gs.status().source, 'system'); assert.deepStrictEqual(calls, []);
});
test('downloads 64-bit PortableGit, extracts silently, becomes ready', async () => {
  const { gs, calls } = mk();
  assert.strictEqual(gs.bashPath(), null);
  await gs.ensure();
  assert.deepStrictEqual(calls, ['json', 'dl https://github.com/x/64.exe', 'run -y -oC:\\quad\\office\\data\\bin\\PortableGit']);
  assert.strictEqual(gs.bashPath(), PB); assert.strictEqual(gs.status().phase, 'ready');
});
test('reuses an already extracted portable copy', async () => {
  const { gs, calls } = mk({ files: [PB] }); await gs.ensure(); assert.strictEqual(gs.status().source, 'portable'); assert.deepStrictEqual(calls, []);
});
test('extract failure -> error, retry works', async () => {
  let n = 0; const files = new Set();
  const { gs } = mk({ deps: { exists: (p) => files.has(p), run: async () => { n++; if (n > 1) files.add(PB); return { code: 0, err: '' }; } } });
  await gs.ensure();
  assert.strictEqual(gs.status().phase, 'error'); assert.match(gs.status().error, /bash\.exe missing/); assert.strictEqual(gs.bashPath(), null);
  await gs.retry(); // second ensure(): extraction now succeeds
  assert.strictEqual(n, 2); assert.strictEqual(gs.status().phase, 'ready'); assert.strictEqual(gs.bashPath(), PB);
});
test('network failure -> error with message', async () => {
  const { gs } = mk({ deps: { json: async () => { throw new Error('HTTP 403'); } } }); await gs.ensure();
  assert.strictEqual(gs.status().phase, 'error'); assert.match(gs.status().error, /403/);
});
test('concurrent ensure runs one install', async () => {
  const { gs, calls } = mk(); await Promise.all([gs.ensure(), gs.ensure()]); assert.strictEqual(calls.filter((c) => c === 'json').length, 1);
});
test('non-Windows needs nothing', async () => {
  const { gs } = mk({ deps: { platform: 'linux' } }); assert.strictEqual(gs.status().needed, false); assert.strictEqual(gs.bashPath(), null);
});

test('refuses install when the digest is missing or the SHA-256 differs', async () => {
  const a = mk({ noDigest: true }); await a.gs.ensure();
  assert.match(a.gs.status().error, /checksum not published/); assert.ok(!a.calls.some((c) => c.startsWith('dl')));
  const b = mk({ sha: 'b'.repeat(64) }); await b.gs.ensure();
  assert.match(b.gs.status().error, /checksum mismatch/); assert.ok(!b.calls.some((c) => c.startsWith('run')));
});
test('urlOk allows only https GitHub hosts', () => {
  const { urlOk } = makeGs;
  assert.ok(urlOk('https://github.com/a/b')); assert.ok(urlOk('https://release-assets.githubusercontent.com/x'));
  assert.ok(!urlOk('http://github.com/a')); assert.ok(!urlOk('https://evil.com/a')); assert.ok(!urlOk('https://github.com.evil.com/a')); assert.ok(!urlOk('file:///etc/passwd'));
});
