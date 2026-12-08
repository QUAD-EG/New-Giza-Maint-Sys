'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createBuilds, STAGES } = require('../build.js');

function setup({ plan, runOnce } = {}) {
  const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'quad-bd-'));
  const DATA = path.join(ROOT, 'data');
  const said = [];
  const plans = { read: (id) => (id === 'abcd1234' ? plan : null) };
  const b = createBuilds({ DATA, ROOT, iso: () => '2026-12-08T00:00:00Z', runOnce: runOnce || (async () => ({ ok: true, text: '{"status":"done"}' })), agentBody: (a) => 'You are ' + a, say: (t) => said.push(t), plans });
  return { b, ROOT, DATA, said };
}
const approved = { status: 'approved', request: 'req', plan: { features: ['a'] } };
const until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); };

test('nextProjectId: P-001 when empty or missing, max+1 otherwise, ignores other names', () => {
  const t = setup();
  assert.strictEqual(t.b.nextProjectId(), 'P-001'); // projects/ missing
  const pj = path.join(t.ROOT, 'projects');
  fs.mkdirSync(pj);
  assert.strictEqual(t.b.nextProjectId(), 'P-001');
  for (const d of ['P-001', 'P-007', 'P-12', 'P-0003x', 'notes', 'p-050']) fs.mkdirSync(path.join(pj, d));
  assert.strictEqual(t.b.nextProjectId(), 'P-008');
});

test('nextProjectId rethrows non-ENOENT errors instead of resetting to P-001', () => {
  const t = setup();
  fs.writeFileSync(path.join(t.ROOT, 'projects'), 'a file, not a folder'); // readdir -> ENOTDIR
  assert.throws(() => t.b.nextProjectId());
});

test('read validates the id and returns null for unknown builds', () => {
  const t = setup();
  assert.strictEqual(t.b.read('../x'), null);
  assert.strictEqual(t.b.read('short'), null);
  assert.strictEqual(t.b.read(42), null);
  assert.strictEqual(t.b.read('abcd1234'), null);
});

test('start rejects unknown, unapproved and feature-less plans', () => {
  assert.deepStrictEqual(setup({ plan: approved }).b.start('zzzzzzzz').slice(1), [404, 'plan not found']);
  assert.strictEqual(setup({ plan: { ...approved, status: 'drafting' } }).b.start('abcd1234')[1], 409);
  assert.strictEqual(setup({ plan: { ...approved, plan: { features: [] } } }).b.start('abcd1234')[1], 400);
});

test('start runs every stage in order and ends done', async () => {
  const prompts = [];
  const t = setup({ plan: approved, runOnce: async (p, o) => { prompts.push(p); assert.ok(o.write && o.cwd.endsWith('P-001')); return { ok: true, text: '{"status":"done","summary_ar":"x"}' }; } });
  const [b, code] = t.b.start('abcd1234');
  assert.strictEqual(code, 202); assert.strictEqual(b.project_id, 'P-001');
  assert.ok(fs.existsSync(path.join(t.ROOT, 'projects', 'P-001', 'input', 'request.txt')));
  await until(() => t.b.read('abcd1234').status !== 'running');
  const r = t.b.read('abcd1234');
  assert.strictEqual(r.status, 'done');
  assert.deepStrictEqual(r.steps.map((s) => s.agent), STAGES);
  assert.ok(r.steps.every((s) => s.status === 'done' && s.attempts === 1));
  assert.strictEqual(prompts.length, STAGES.length);
  assert.strictEqual(t.b.nextProjectId(), 'P-002');
});

test('a stage gets 1 retry, then the orchestrator, then the build stops as failed', async () => {
  const t = setup({ plan: approved, runOnce: async () => ({ ok: false, err: 'boom' }) });
  t.b.start('abcd1234');
  await until(() => t.b.read('abcd1234').status !== 'running');
  const r = t.b.read('abcd1234');
  assert.strictEqual(r.status, 'failed');
  assert.strictEqual(r.steps.length, 1); // stopped at the first stage
  assert.strictEqual(r.steps[0].attempts, 3); assert.strictEqual(r.steps[0].assignee, 'orchestrator'); assert.strictEqual(r.steps[0].status, 'failed');
  assert.ok(t.said.some((m) => m.includes('requirements')));
});

test('a stage that succeeds on the retry continues; a second start while running returns the same build', async () => {
  let n = 0, release;
  const gate = new Promise((r) => { release = r; });
  const t = setup({ plan: approved, runOnce: async () => { n++; if (n === 1) { await gate; return { ok: false, err: 'x' }; } return { ok: true, text: '{"status":"done"}' }; } });
  t.b.start('abcd1234');
  const again = t.b.start('abcd1234');
  assert.strictEqual(again[1], 200); assert.strictEqual(t.b.nextProjectId(), 'P-002'); // only one project folder made
  release();
  await until(() => t.b.read('abcd1234').status !== 'running');
  const r = t.b.read('abcd1234');
  assert.strictEqual(r.status, 'done'); assert.strictEqual(r.steps[0].attempts, 2);
});
