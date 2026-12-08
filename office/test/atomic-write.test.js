'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBuilds } = require('../build.js');

test('nextProjectId continues numbering and does not swallow real fs errors', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-'));
  const mk = () => createBuilds({ DATA: path.join(root, 'data'), ROOT: root, iso: () => 'x', runOnce() {}, agentBody() {}, say() {}, plans: {} });
  const b = mk();
  assert.ok(b.nextProjectId, 'nextProjectId must be exported');
  assert.strictEqual(b.nextProjectId(), 'P-001');
  fs.mkdirSync(path.join(root, 'projects', 'P-004'), { recursive: true });
  assert.strictEqual(b.nextProjectId(), 'P-005');
  fs.rmSync(path.join(root, 'projects'), { recursive: true });
  fs.writeFileSync(path.join(root, 'projects'), 'not a dir');
  assert.throws(() => b.nextProjectId());
});
