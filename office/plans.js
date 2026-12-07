'use strict';
// Manager (orchestrator) plans: the owner asks for an idea, the manager researches on the web and
// returns a plan. Nothing is built here. The owner approves or asks for changes; approval only
// marks the plan approved. Build dispatch is a separate step and is not implemented in this file.
const fs = require('fs');
const path = require('path');

const ID_RE = /^[0-9a-z]{8,40}$/;
const STATUSES = ['drafting', 'waiting_approval', 'approved', 'failed'];

function createPlans({ DATA, iso, runOnce }) {
  const dir = path.join(DATA, 'plans');
  const fileOf = (id) => path.join(dir, id + '.json');

  function save(p) {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = fileOf(p.id) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(p, null, 2), 'utf-8');
    fs.renameSync(tmp, fileOf(p.id));
  }

  function read(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return null;
    try { return JSON.parse(fs.readFileSync(fileOf(id), 'utf-8')); } catch { return null; }
  }

  function list() {
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => /^[0-9a-z]+\.json$/.test(f)); } catch { return []; }
    return names
      .map((f) => read(f.slice(0, -5)))
      .filter(Boolean)
      .map(({ id, request, status, updated_at }) => ({ id, request, status, updated_at }))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }

  function managerPrompt(p) {
    return [
      'You are the orchestrator (manager) of QUAD, an AI software company. The owner asked for an idea.',
      'Research 3 to 5 similar products on the web (WebSearch, WebFetch). Then reply with ONE JSON object only, no prose:',
      '{"summary_ar": "2-4 lines, Egyptian Arabic", "similar_products": [{"name","url","note"}],',
      ' "features": [{"name_ar","why"}], "screens": ["..."], "timeline_days": 0, "price_egp": null,',
      ' "price_note_ar": "owner sets the final price; null if custom", "risks": ["..."], "questions_for_owner": ["..."]}',
      'Do not write or change files. Do not send, publish, post or spend anything. Never build anything.',
      p.notes ? 'Owner change notes to address: ' + p.notes : '',
      'Owner request: ' + p.request,
    ].filter(Boolean).join('\n\n');
  }

  function parsePlan(text) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      const o = JSON.parse(text.slice(start, end + 1));
      return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch { return null; }
  }

  async function run(p) {
    p.status = 'drafting';
    p.error = null;
    p.updated_at = iso();
    save(p);
    const r = await runOnce(managerPrompt(p), { tools: 'WebSearch,WebFetch,Read', timeoutMs: 300000 });
    const plan = r.ok ? parsePlan(r.text) : null;
    if (!plan) {
      p.status = 'failed';
      p.error = r.ok ? 'manager reply was not a JSON plan' : r.err;
    } else {
      p.status = 'waiting_approval';
      p.plan = plan;
      p.notes = null;
    }
    p.updated_at = iso();
    save(p);
    return p;
  }

  function create(request) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const p = { id, request, status: 'drafting', plan: null, notes: null, error: null, created_at: iso(), updated_at: iso() };
    save(p);
    // Runs in the background; the caller polls GET /api/plans/:id.
    run(p).catch((e) => { p.status = 'failed'; p.error = e.message; p.updated_at = iso(); save(p); });
    return p;
  }

  // action: 'approve' (plan must be waiting_approval) or 'edit' (sends notes back to the manager).
  function decide(id, action, notes) {
    const p = read(id);
    if (!p) return [null, 404, 'plan not found'];
    if (p.status !== 'waiting_approval') return [null, 409, `plan is ${p.status}, not waiting for approval`];
    if (action === 'approve') {
      p.status = 'approved';
      p.approved_at = iso();
      p.updated_at = p.approved_at;
      save(p);
      return [p, 200, null];
    }
    if (action === 'edit') {
      if (typeof notes !== 'string' || notes.trim().length < 3) return [null, 400, 'notes are required for an edit'];
      p.notes = notes.trim().slice(0, 4000);
      run(p).catch((e) => { p.status = 'failed'; p.error = e.message; p.updated_at = iso(); save(p); });
      return [p, 202, null];
    }
    return [null, 400, 'action must be approve or edit'];
  }

  const fbFile = () => path.join(DATA, 'feedback.jsonl');
  function addFeedback(text) {
    const rec = { text: text.trim().slice(0, 2000), at: iso() };
    fs.mkdirSync(DATA, { recursive: true });
    fs.appendFileSync(fbFile(), JSON.stringify(rec) + '\n', 'utf-8');
    return rec;
  }
  function listFeedback() {
    try {
      return fs.readFileSync(fbFile(), 'utf-8').split('\n').filter(Boolean).slice(-200).map((l) => JSON.parse(l));
    } catch { return []; }
  }

  return { create, list, read, decide, addFeedback, listFeedback, STATUSES };
}

module.exports = { createPlans };
