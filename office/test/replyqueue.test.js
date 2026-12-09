'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createReplyQueue } = require('../replyqueue.js');

const tick = () => new Promise((r) => setTimeout(r, 5));

test('reply queue is FIFO: rapid messages are all handled in order, none dropped', async () => {
  const order = []; let release;
  const q = createReplyQueue({ run: async (ch) => { order.push(ch + ':' + order.length); await new Promise((r) => { release = r; }); return null; } });
  q.enqueue('a'); q.enqueue('a'); q.enqueue('a');
  await tick();
  assert.strictEqual(q.job('a').running, true);
  assert.strictEqual(q.job('a').queue, 2);
  for (let i = 0; i < 3; i++) { await tick(); release(); }
  await tick(); await tick();
  assert.deepStrictEqual(order, ['a:0', 'a:1', 'a:2']);
  assert.strictEqual(q.job('a').running, false);
});

test('a turn is skipped when the newest owner message was already answered; errors are kept', async () => {
  let owners = 2, runs = 0;
  const q = createReplyQueue({ run: async () => { runs++; return 'boom'; }, snapshot: () => owners });
  q.enqueue('c'); q.enqueue('c');
  await tick(); await tick(); await tick();
  assert.strictEqual(runs, 1);
  assert.strictEqual(q.job('c').error, 'boom');
});

test('queue is bounded', () => {
  const q = createReplyQueue({ run: () => new Promise(() => {}) });
  let accepted = 0; for (let i = 0; i < q.MAX + 10; i++) if (q.enqueue('z')) accepted++;
  assert.ok(accepted <= q.MAX + 1);
});

test('a message that arrives while a turn runs still gets its own turn', async () => {
  let owners = 1, runs = 0, release;
  const q = createReplyQueue({ run: async () => { runs++; await new Promise((r) => { release = r; }); return null; }, snapshot: () => owners });
  q.enqueue('d'); await tick();
  owners = 2; q.enqueue('d'); owners = 3; q.enqueue('d');
  release(); await tick(); release(); await tick(); await tick();
  assert.strictEqual(runs, 2); // turn 2 saw both late messages, turn 3 is redundant
});
