'use strict';
// Manager layer of the office: the manager chat's natural-language actions, meetings as group chats,
// meeting minutes, and the manager's task list. Pure logic with injected helpers (see createManager),
// so tests can stub the Claude run. Every write stays inside office/data/ or projects/.
const fs = require('fs');
const path = require('path');

const WEB_TOOLS = 'Read,Glob,Grep,WebSearch,WebFetch';
const ACTION_TYPES = ['create_project', 'start_project', 'create_meeting', 'assign_task', 'set_task_status', 'post_team', 'end_meeting', 'install_skill', 'remove_skill'];
const TASK_STATUS = ['open', 'doing', 'done'];
// Same screening as the pipeline: forbidden work is refused before any project folder is created.
const FORBIDDEN_RE = /forex|فوركس|trading|تداول|\bcfd\b|crypto|كريبتو|casino|كازينو|قمار|مراهن|betting|lottery|يانصيب|\briba\b|ربا|خمر|alcohol|pork|لحم خنزير|adult|إباحي/i;

const idOk = (s) => typeof s === 'string' && /^[0-9A-Za-z]{1,40}$/.test(s);
const txt = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const stamp = () => new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14) + Math.random().toString(36).slice(2, 7);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseJsonObj(raw) {
  const s = String(raw || '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b < a) return null;
  try { const o = JSON.parse(s.slice(a, b + 1)); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch { return null; }
}

// Splits the manager's reply into the visible text and the last ```actions block.
function splitActions(raw) {
  const s = String(raw || '');
  const blocks = [...s.matchAll(/```actions\s*([\s\S]*?)```/g)];
  const body = s.replace(/```actions[\s\S]*?```/g, '').trim().slice(0, 3000);
  if (!blocks.length) return { body, actions: [], bad: false };
  try {
    const a = JSON.parse(blocks[blocks.length - 1][1].trim());
    return { body, actions: Array.isArray(a) ? a.slice(0, 10) : [], bad: !Array.isArray(a) };
  } catch { return { body, actions: [], bad: true }; }
}

function createManager(deps) {
  const { DATA, PROJECTS, iso, runOnce, agentIds, agentInfo, chatRead, chatAppend, say, projectList } = deps;
  const pipeline = () => deps.pipeline || null; // wired by the server after construction
  const skills = () => deps.skills || null;
  const meetPath = (id) => path.join(DATA, 'meetings', id + '.json');
  const chName = (id) => 'meet-' + id;
  const tasksPath = () => path.join(DATA, 'manager-tasks.json');
  const titleOf = (id) => { const a = agentInfo().find((x) => x.id === id); return a ? a.title : id; };
  const logLines = (ch) => chatRead(ch).slice(-30).map((m) => `${m.from}: ${m.text}`).join('\n');

  function writeAtomic(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  }

  // ---- meetings ----
  function readMeeting(id) {
    if (!idOk(id)) return null;
    try { const m = JSON.parse(fs.readFileSync(meetPath(id), 'utf-8')); return m && typeof m === 'object' ? m : null; } catch { return null; }
  }
  function writeMeeting(m) { writeAtomic(meetPath(m.id), JSON.stringify(m, null, 2) + '\n'); }

  function createMeeting(title, attendees) {
    const t = txt(title, 200);
    if (!t) return { ok: false, err: 'عنوان الاجتماع مطلوب' };
    const ids = agentIds();
    const att = [...new Set((Array.isArray(attendees) ? attendees : []).filter((a) => ids.includes(a)))];
    if (!att.length) return { ok: false, err: 'لازم تختار موظف واحد على الأقل' };
    const m = { id: stamp(), title: t, attendees: att, status: 'open', at: iso(), closed_at: null, minutes: null };
    writeMeeting(m);
    chatAppend(chName(m.id), 'system', `اتفتح الاجتماع: ${t}`);
    return { ok: true, meeting: m };
  }

  async function replyMeeting(id) {
    const m = readMeeting(id);
    if (!m) return 'الاجتماع مش موجود';
    if (m.status !== 'open') return null;
    const people = m.attendees.map((a) => `${a}: ${titleOf(a)}`).join('\n');
    const prompt = [
      'MEETING MODE. You write the next replies in a group chat in the QUAD office.',
      'Participants: the owner (Amr, from "owner") and these employees (use the id as "from"):',
      people, '',
      'Each employee who has something useful to add answers in character, in Egyptian Arabic, 1-3 short sentences, grounded in the chat. Employees may stay silent. Use only the listed ids.',
      'You may check the web (WebSearch/WebFetch) when a fact is needed. Do not write files, do not send or publish anything, do not approve money.',
      'Reply ONLY with JSON: {"replies":[{"from":"<id>","text":"..."}]}', '',
      'Chat so far:', logLines(chName(id)), '', 'Replies:',
    ].join('\n');
    const r = await runOnce(prompt, { tools: WEB_TOOLS, timeoutMs: 150000, maxTurns: 8 });
    if (!r.ok) return r.err;
    const o = parseJsonObj(r.text);
    if (!o || !Array.isArray(o.replies)) return 'رد الاجتماع ما اتقراش';
    for (const x of o.replies.slice(0, 10)) {
      if (!x || typeof x !== 'object') continue;
      const t = txt(x.text, 1000);
      if (m.attendees.includes(x.from) && t) chatAppend(chName(id), x.from, t);
    }
    return null;
  }

  async function endMeeting(id) {
    const m = readMeeting(id);
    if (!m) return { ok: false, code: 404, err: 'الاجتماع مش موجود' };
    if (m.status === 'closed') return { ok: true, meeting: m };
    const prompt = [
      'MEETING MINUTES. Write the minutes of this meeting in Egyptian Arabic. Attendee ids: ' + m.attendees.join(', ') + '.',
      'Reply ONLY with JSON: {"summary":"...","decisions":["..."],"tasks":[{"owner":"<attendee id>","task":"...","due":"YYYY-MM-DD or empty"}]}',
      'Only list tasks that were actually agreed in the chat. Do not invent owners.', '',
      'Chat:', chatRead(chName(id)).map((x) => `${x.from}: ${x.text}`).join('\n'),
    ].join('\n');
    const r = await runOnce(prompt, { tools: 'Read', timeoutMs: 150000, maxTurns: 4 });
    if (!r.ok) return { ok: false, code: 502, err: 'المحضر ما اتكتبش: ' + r.err };
    const o = parseJsonObj(r.text);
    if (!o) return { ok: false, code: 502, err: 'المحضر ما اتقراش، جرّب تاني' };
    const decisions = (Array.isArray(o.decisions) ? o.decisions : []).map((d) => txt(String(d), 300)).filter(Boolean).slice(0, 20);
    const tasks = (Array.isArray(o.tasks) ? o.tasks : [])
      .filter((t) => t && m.attendees.includes(t.owner) && txt(t.task, 300))
      .slice(0, 30)
      .map((t) => ({ owner: t.owner, task: txt(t.task, 300), due: DATE_RE.test(t.due || '') ? t.due : null }));
    const summary = txt(o.summary, 1000);
    m.minutes = { summary, decisions, tasks, written_at: iso() };
    m.status = 'closed';
    m.closed_at = iso();
    writeMeeting(m);
    const all = listTasks();
    for (const t of tasks) all.push({ id: stamp(), meeting: id, owner: t.owner, task: t.task, due: t.due, status: 'open', created_at: iso() });
    writeAtomic(tasksPath(), JSON.stringify(all, null, 2) + '\n');
    const lines = [`محضر الاجتماع "${m.title}": ${summary}`];
    if (decisions.length) lines.push('القرارات: ' + decisions.join(' | '));
    if (tasks.length) lines.push('المهام: ' + tasks.map((t) => `${titleOf(t.owner)} (${t.task}${t.due ? ' - ' + t.due : ''})`).join(' | '));
    chatAppend(chName(id), 'orchestrator', lines.join('\n'));
    return { ok: true, meeting: m };
  }

  // ---- projects ----
  function nextProjectId() {
    let max = 0;
    let names = [];
    try { names = fs.readdirSync(PROJECTS); } catch { /* no projects folder yet */ }
    for (const n of names) { const m = /^P-(\d+)$/.exec(n); if (m) max = Math.max(max, parseInt(m[1], 10)); }
    return 'P-' + String(max + 1).padStart(3, '0');
  }
  function createProject(request, title) {
    const req = txt(request, 2000);
    if (req.length < 3) return { ok: false, err: 'طلب المشروع قصير' };
    if (FORBIDDEN_RE.test(req)) return { ok: false, err: 'الطلب ده من الشغل الممنوع عندنا، فمتسجلش' };
    const id = nextProjectId();
    const dir = path.join(PROJECTS, id);
    const at = iso();
    fs.mkdirSync(path.join(dir, 'input'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'input', 'request.txt'), req + '\n');
    fs.writeFileSync(path.join(dir, 'log.md'), `# ${id}${txt(title, 120) ? ' - ' + txt(title, 120) : ''}\n\nmode: live\n\n${at} | manager | queued | اتسجل من شات المدير\n`);
    fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ project_id: id, created_at: at, mode: 'live', current_stage: null, state: 'queued', stages: [], pending_approval: null }, null, 2) + '\n');
    return { ok: true, id };
  }

  // ---- manager tasks ----
  function listTasks() {
    try { const a = JSON.parse(fs.readFileSync(tasksPath(), 'utf-8')); return Array.isArray(a) ? a : []; } catch { return []; }
  }
  function setTaskStatus(id, status) {
    if (!idOk(id)) return { ok: false, code: 400, err: 'رقم المهمة غلط' };
    if (!TASK_STATUS.includes(status)) return { ok: false, code: 400, err: 'الحالة لازم تكون open أو doing أو done' };
    const all = listTasks();
    const t = all.find((x) => x.id === id);
    if (!t) return { ok: false, code: 404, err: 'المهمة مش موجودة' };
    t.status = status; t.updated_at = iso();
    writeAtomic(tasksPath(), JSON.stringify(all, null, 2) + '\n');
    return { ok: true, task: t };
  }

  function deleteMeeting(id) {
    if (!idOk(id)) return { ok: false, code: 400, err: 'رقم الاجتماع غلط' };
    if (!fs.existsSync(meetPath(id))) return { ok: false, code: 404, err: 'الاجتماع مش موجود' };
    fs.unlinkSync(meetPath(id));
    try { fs.unlinkSync(path.join(DATA, 'chat', 'meet-' + id + '.jsonl')); } catch { /* no chat file */ }
    return { ok: true };
  }
  function deleteTask(id) {
    if (!idOk(id)) return { ok: false, code: 400, err: 'رقم المهمة غلط' };
    const all = listTasks();
    if (!all.some((x) => x.id === id)) return { ok: false, code: 404, err: 'المهمة مش موجودة' };
    writeAtomic(tasksPath(), JSON.stringify(all.filter((x) => x.id !== id), null, 2) + '\n');
    return { ok: true };
  }

  // ---- manager chat ----
  function managerPrompt(ids, ctx) {
    return [
      'MANAGER CHAT. You are the manager of QUAD, talking with the owner Amr in the manager chat.',
      'Reply in Egyptian Arabic, short (1-5 sentences). Understand what he asks and do it inside the company: create a project from what you discussed, open a meeting, assign or follow up tasks, post to the team, close a meeting with minutes.',
      'You may research on the web with WebSearch/WebFetch when it helps. You may NOT send or publish anything, post on social media, spend money, or create accounts: for those say you need his explicit go-ahead in words.',
      'Refuse and say why any forbidden work (trading or forex, gambling, riba, alcohol, pork, adult content, anything against Islam).',
      'create_project starts the full company pipeline by itself (intake, quote, plan, design, code, review, QA, devops, drafts). It stops only at owner gates (quote, prototype, launch, invoice, review problems) that Amr answers himself with the approve/edit/reject buttons shown under this chat (or in "في انتظارك"), or by simply writing "موافق" / "ارفض" / "عدل: ..." in plain words. You can never approve, reject or edit a gate yourself: tell him to press the buttons when something waits. Never tell him to type commands or slash commands.',
      'install_skill: only when Amr asks for a capability that a public skill gives, after you found its SKILL.md on GitHub (https raw/blob link ending in SKILL.md). The server checks and logs it; never invent URLs.',
      'You do not write files yourself. The server runs the internal actions you list. Only include the block when he asked for internal work. End your reply with ONE block exactly like this:',
      '```actions',
      '[{"type":"create_project","title":"...","request":"full brief"},',
      ' {"type":"start_project","id":"P-001"},',
      ' {"type":"install_skill","url":"https://raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>/SKILL.md","name":"optional-slug"},',
      ' {"type":"remove_skill","name":"slug"},',
      ' {"type":"create_meeting","title":"...","attendees":["backend","qa"]},',
      ' {"type":"assign_task","owner":"backend","task":"...","project":"P-001","due":"2026-12-12"},',
      ' {"type":"set_task_status","id":"<task id>","status":"done"},',
      ' {"type":"post_team","text":"..."},',
      ' {"type":"end_meeting","id":"<meeting id>"}]',
      '```',
      'Allowed employee ids: ' + ids.join(', ') + '. Use only ids and projects listed below; do not invent ids.', '',
      ctx, '', 'Chat so far:', logLines('manager'), '', 'Manager reply:',
    ].join('\n');
  }

  async function execAction(a) {
    if (!a || typeof a !== 'object' || !ACTION_TYPES.includes(a.type)) return '✖ أمر مش معروف';
    try {
      if (a.type === 'create_project') {
        const r = createProject(a.request, a.title);
        if (!r.ok) return '✖ ' + r.err;
        const p = pipeline(), st = p ? p.start(r.id) : { ok: false, err: 'التشغيل مش متوصّل' };
        return st.ok ? `✔ اتسجل مشروع ${r.id} وبدأ يشتغل. هتلاقي التقدم في شات الفريق، والموافقات في "في انتظارك"`
          : `✔ اتسجل مشروع ${r.id} بس ما بدأش: ${st.err}`;
      }
      if (a.type === 'start_project') {
        if (!/^P-\d+$/.test(a.id || '')) return '✖ رقم المشروع غلط';
        const p = pipeline();
        const st = p ? p.start(a.id) : { ok: false, err: 'التشغيل مش متوصّل' };
        return st.ok ? `✔ ${a.id} شغّال` : '✖ ' + st.err;
      }
      if (a.type === 'install_skill') {
        const k = skills();
        if (!k) return '✖ تثبيت الـ skills مش متاح';
        const r = await k.install(a.url, a.name);
        const line = r.ok ? `✔ اتثبّت skill "${r.name}" (${r.bytes} بايت، ${r.sha256}) من ${String(a.url).slice(0, 200)}` : `✖ الـ skill ما اتثبّتش: ${r.err}`;
        say(line);
        return line;
      }
      if (a.type === 'remove_skill') {
        const k = skills();
        if (!k) return '✖ مش متاح';
        const r = k.remove(a.name);
        if (r.ok) say(`اتشال skill "${r.name}"`);
        return r.ok ? `✔ اتشال skill "${r.name}"` : '✖ ' + r.err;
      }
      if (a.type === 'create_meeting') {
        const r = createMeeting(a.title, a.attendees);
        return r.ok ? `✔ اتفتح اجتماع "${r.meeting.title}" في غرفة الاجتماعات` : '✖ ' + r.err;
      }
      if (a.type === 'assign_task') {
        const task = txt(a.task, 300);
        if (!agentIds().includes(a.owner) || !task) return '✖ المهمة لازم يكون ليها موظف ووصف';
        if (a.project !== undefined && !/^P-\d+$/.test(a.project)) return '✖ رقم المشروع غلط';
        const all = listTasks();
        const t = { id: stamp(), project: a.project || null, owner: a.owner, task, due: DATE_RE.test(a.due || '') ? a.due : null, status: 'open', created_at: iso() };
        all.push(t);
        writeAtomic(tasksPath(), JSON.stringify(all, null, 2) + '\n');
        return `✔ اتكلّف ${titleOf(a.owner)}: ${task}`;
      }
      if (a.type === 'set_task_status') {
        const r = setTaskStatus(a.id, a.status);
        return r.ok ? `✔ المهمة بقت ${a.status}` : '✖ ' + r.err;
      }
      if (a.type === 'post_team') {
        const t = txt(a.text, 1000);
        if (!t) return '✖ الرسالة فاضية';
        say(t);
        return '✔ اتنشرت في شات الفريق';
      }
      if (a.type === 'end_meeting') {
        const r = await endMeeting(a.id);
        return r.ok ? '✔ الاجتماع اتقفل والمحضر اتكتب' : '✖ ' + r.err;
      }
    } catch (e) { return '✖ ' + e.message; }
    return '✖ أمر مش معروف';
  }

  async function replyManager(ch) {
    const projects = projectList().slice(0, 20).map((p) => `${p.id}: ${p.title || ''} [${p.state}]`).join('\n') || 'مفيش مشاريع لسه';
    let files = [];
    try { files = fs.readdirSync(path.join(DATA, 'meetings')).filter((f) => f.endsWith('.json')).slice(-15); } catch { /* none yet */ }
    const meetings = files.map((f) => readMeeting(f.slice(0, -5))).filter((m) => m && m.status === 'open')
      .map((m) => `${m.id}: ${m.title}`).join('\n') || 'مفيش اجتماعات مفتوحة';
    const tasks = listTasks().filter((t) => t.status !== 'done').slice(-20).map((t) => `${t.id}: ${t.owner} - ${t.task} [${t.status}]`).join('\n') || 'مفيش مهام مفتوحة';
    let gates = '';
    try { gates = (pipeline() ? pipeline().waitingItems() : []).map((w) => `${w.project}: ${w.stage} - ${w.approval_reason || ''}`).join('\n'); } catch { /* none */ }
    const ctx = `Waiting for Amr's decision (only he can answer):\n${gates || 'none'}\n\nProjects:\n${projects}\n\nOpen meetings (use id for end_meeting):\n${meetings}\n\nOpen tasks (use id for set_task_status):\n${tasks}`;
    const r = await runOnce(managerPrompt(agentIds(), ctx), { tools: WEB_TOOLS, timeoutMs: 150000, maxTurns: 10 });
    if (!r.ok) return r.err;
    const { body, actions, bad } = splitActions(r.text);
    chatAppend(ch, 'orchestrator', body || 'تمام.');
    if (bad) chatAppend(ch, 'system', '✖ الأوامر اللي ماتقريتش صح، قول الطلب تاني');
    for (const a of actions) chatAppend(ch, 'system', await execAction(a));
    return null;
  }

  return {
    readMeeting, createMeeting, replyMeeting, endMeeting, replyManager, createProject,
    listTasks, setTaskStatus, deleteMeeting, deleteTask, splitActions, execAction, nextProjectId,
    wire: (x) => Object.assign(deps, x),
  };
}

module.exports = { createManager, splitActions, parseJsonObj, FORBIDDEN_RE, WEB_TOOLS };
