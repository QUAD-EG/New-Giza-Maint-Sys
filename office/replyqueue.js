'use strict';
// Per-channel FIFO of reply jobs. Every owner message gets its own turn in arrival order (nothing merged or dropped,
// up to MAX waiting). A turn is skipped when an earlier turn already answered the newest owner message.
const MAX = 20;

function createReplyQueue({ run, needsReply, log = () => {}, onChange = () => {} }) {
  const jobs = new Map(); // ch -> { running, queue: number, error }
  const job = (ch) => { if (!jobs.has(ch)) jobs.set(ch, { running: false, queue: 0, error: null }); return jobs.get(ch); };

  async function drain(ch) {
    const j = job(ch);
    if (j.running) return;
    j.running = true; onChange(ch);
    try {
      while (j.queue > 0) {
        j.queue--;
        let skip = false;
        try { skip = needsReply ? !needsReply(ch) : false; } catch { /* run anyway */ }
        if (skip) { log(`${ch}: already answered, skipping a queued turn`); continue; }
        log(`${ch}: start`);
        let err;
        try { err = await run(ch); } catch (e) { err = `reply failed: ${e && e.message}`; }
        log(`${ch}: ${err ? 'ERROR ' + err : 'ok'}`);
        j.error = err || null; onChange(ch);
      }
    } finally { j.running = false; onChange(ch); }
  }

  function enqueue(ch) {
    const j = job(ch);
    if (j.queue >= MAX) return false;
    j.queue++; j.error = null;
    drain(ch);
    return true;
  }
  return { enqueue, job, MAX };
}

module.exports = { createReplyQueue };
