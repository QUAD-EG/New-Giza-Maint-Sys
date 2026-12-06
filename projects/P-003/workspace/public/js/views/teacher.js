import { get, put } from '../api.js';
import { h, clear, skeleton, emptyState, errorState, alertBox, toast, fmtDate, nextId, RATINGS } from '../ui.js';
import { SURAHS, surahName, ayatIn, absIndex } from '../surahs.js';

const toPayload = (e) => ({ kind: e.kind, start_surah: e.start_surah, start_ayah: e.start_ayah, end_surah: e.end_surah, end_ayah: e.end_ayah, rating: e.rating });
const savebar = (...kids) => h('div', { class: 'savebar' }, h('div', { class: 'savebar-in' }, ...kids));

export async function teacherHome(ctx) {
  const { main } = ctx;
  main.append(h('h1', null, 'حلقاتي'));
  const body = h('div'); main.append(body);
  const load = async () => {
    clear(body).append(skeleton(2));
    try {
      const { halaqat } = await get('/api/halaqat');
      if (!ctx.alive()) return;
      if (halaqat.length === 1) { location.replace(`#/t/h/${halaqat[0].id}`); return; }
      clear(body);
      if (!halaqat.length) { body.append(emptyState('مفيش حلقات مسندة لك. تواصل مع المدير.')); return; }
      body.append(h('ul', { class: 'list', 'aria-label': 'الحلقات' }, halaqat.map((x) => h('li', null, h('h2', null, x.name),
        h('p', { class: 'muted' }, `عدد الطلاب: ${x.student_count}`), h('a', { class: 'btn btn-secondary', href: `#/t/h/${x.id}`, 'aria-label': `فتح حضور ${x.name}` }, 'فتح الحضور')))));
    } catch (e) { if (ctx.alive()) clear(body).append(errorState(e.message, load)); }
  };
  await load();
}

async function loadRoster(hid) {
  const [{ halaqat }, daily] = await Promise.all([get('/api/halaqat'), get(`/api/halaqat/${hid}/daily`)]);
  return { halaqa: halaqat.find((x) => String(x.id) === String(hid)), daily };
}

export async function teacherRoster(ctx) {
  const { main } = ctx; const hid = ctx.args[0];
  const body = h('div'); main.append(body);
  const load = async () => {
    clear(body).append(h('h1', null, 'حضور الحلقة'), skeleton(4));
    let data;
    try { data = await loadRoster(hid); } catch (e) {
      if (ctx.alive()) { clear(body).append(h('h1', null, 'حضور الحلقة'), errorState(e.status === 403 ? 'مش مسموح لك بالحلقة دي.' : (e.status === 0 ? e.message : 'تعذر تحميل الحلقة.'), load)); }
      return;
    }
    if (!ctx.alive()) return;
    const { daily, halaqa } = data;
    const students = daily.students;
    const orig = new Map(students.map((s) => [s.student_id, s.record ? s.record.attendance : null]));
    const cur = new Map(orig);
    clear(body).append(h('h1', null, `حضور ${halaqa ? halaqa.name : 'الحلقة'}`), h('p', { class: 'muted' }, fmtDate(daily.date)));
    if (!students.length) { body.append(emptyState('مفيش طلاب في الحلقة دي.')); return; }
    if (!daily.editable) body.append(alertBox('info', 'التعديل متاح لنفس اليوم فقط.'));
    const msg = h('div'); const summary = h('span', { class: 'sum', role: 'status' });
    const save = h('button', { type: 'button', class: 'btn' }, 'حفظ الحضور');
    const updateSummary = () => {
      const set = [...cur.values()].filter(Boolean).length;
      summary.textContent = `تم تحديد ${set} من ${students.length}`;
    };
    const rows = students.map((s) => {
      const mk = (val, label) => h('button', { type: 'button', 'aria-pressed': String(cur.get(s.student_id) === val), disabled: !daily.editable, onclick: () => {
        cur.set(s.student_id, val); seg.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String((i === 0 ? 'present' : 'absent') === val))); updateSummary();
      } }, label);
      const seg = h('div', { class: 'seg', role: 'group', 'aria-label': `حضور ${s.full_name}` }, mk('present', 'حاضر'), mk('absent', 'غائب'));
      const n = s.record ? s.record.entries.length : 0;
      return h('li', null, h('div', { class: 'row' }, h('strong', null, s.full_name), seg),
        h('div', { class: 'row-actions' }, h('a', { class: 'btn btn-quiet', href: `#/t/h/${hid}/s/${s.student_id}`, 'aria-label': `تسجيل يوم ${s.full_name}` }, 'تسجيل اليوم'),
          n > 0 && h('span', { class: 'chip chip-active' }, `${n} مقطع مسجل`)));
    });
    body.append(msg, h('ul', { class: 'list', 'aria-label': 'قائمة الطلاب' }, rows));
    updateSummary();
    if (daily.editable) {
      save.addEventListener('click', async () => {
        clear(msg);
        const missing = students.filter((s) => !cur.get(s.student_id)).length;
        if (missing) { msg.append(alertBox('error', `لسه ${missing} طالب ما اتحددش حضورهم. اختار حاضر أو غائب لكل طالب.`)); msg.scrollIntoView({ block: 'center' }); return; }
        const todo = students.filter((s) => cur.get(s.student_id) !== orig.get(s.student_id));
        if (!todo.length) { msg.append(alertBox('ok', 'مفيش تغييرات جديدة للحفظ.')); return; }
        save.disabled = true; save.textContent = 'جاري الحفظ...';
        let failed = 0; let last = '';
        for (const s of todo) {
          try {
            await put(`/api/students/${s.student_id}/daily/${daily.date}`, { attendance: cur.get(s.student_id), entries: s.record ? s.record.entries.map(toPayload) : [] });
            orig.set(s.student_id, cur.get(s.student_id));
            s.record = s.record || { entries: [] }; s.record.attendance = cur.get(s.student_id);
          } catch (e) { failed++; last = e.message; if (e.status === 401) break; }
        }
        save.disabled = false; save.textContent = 'حفظ الحضور';
        if (failed) msg.append(alertBox('error', `الحضور ما اتحفظش لـ ${failed} طالب. اختياراتك لسه على الشاشة، حاول تاني. (${last})`));
        else { toast('تم حفظ حضور اليوم.'); msg.append(alertBox('ok', 'تم حفظ حضور اليوم.')); }
      });
      body.append(savebar(summary, save));
    }
  };
  await load();
}

function surahSelect(label, onChange) {
  const id = nextId('s');
  const sel = h('select', { id, required: true }, h('option', { value: '' }, 'اختر السورة'), SURAHS.map((s) => h('option', { value: s.n }, `${s.n}. ${s.name}`)));
  if (onChange) sel.addEventListener('change', onChange);
  return { sel, wrap: h('div', { class: 'field' }, h('label', { for: id }, label), sel) };
}

function entryRow(kind, e, disabled, onRemove) {
  const gid = nextId('g');
  const start = surahSelect('من سورة', () => { if (!end.sel.value) { end.sel.value = start.sel.value; } });
  const end = surahSelect('إلى سورة');
  const mkAyah = (label) => { const id = nextId('a'); const i = h('input', { id, type: 'number', inputmode: 'numeric', min: '1', step: '1' }); return { i, wrap: h('div', { class: 'field' }, h('label', { for: id }, label), i) }; };
  const sa = mkAyah('من آية'); const ea = mkAyah('إلى آية');
  const radios = Object.entries(RATINGS).map(([k, [t, ic]]) => {
    const rid = nextId('r');
    return h('label', { for: rid }, h('input', { type: 'radio', name: gid, id: rid, value: k }), h('span', { 'aria-hidden': 'true' }, ic), t);
  });
  const err = h('p', { class: 'err', role: 'alert', hidden: true });
  const root = h('div', { class: 'entry' },
    h('div', { class: 'grid-2' }, start.wrap, sa.wrap, end.wrap, ea.wrap),
    h('fieldset', null, h('legend', null, 'التقييم'), h('div', { class: 'rate' }, radios)), err,
    onRemove && !disabled && h('button', { type: 'button', class: 'btn btn-quiet', onclick: onRemove }, 'حذف المقطع'));
  if (e) {
    start.sel.value = e.start_surah; end.sel.value = e.end_surah; sa.i.value = e.start_ayah; ea.i.value = e.end_ayah;
    const r = radios.find((l) => l.querySelector('input').value === e.rating); if (r) r.querySelector('input').checked = true;
  }
  if (disabled) root.querySelectorAll('input,select').forEach((x) => { x.disabled = true; });
  const read = () => ({ ss: start.sel.value, sa: sa.i.value, es: end.sel.value, ea: ea.i.value, rating: (root.querySelector('input[type=radio]:checked') || {}).value || null });
  const setErr = (m) => { err.hidden = !m; err.textContent = m || ''; };
  const blank = () => { const v = read(); return !v.ss && !v.sa && !v.es && !v.ea && !v.rating; };
  const validate = () => {
    const v = read();
    if (!v.ss || !v.es || !v.sa || !v.ea) return 'اكمل السورة والآية في البداية والنهاية.';
    const [ss, es, sa2, ea2] = [Number(v.ss), Number(v.es), Number(v.sa), Number(v.ea)];
    for (const [s, a, w] of [[ss, sa2, 'البداية'], [es, ea2, 'النهاية']]) {
      if (!Number.isInteger(a) || a < 1) return `رقم آية ${w} لازم يكون رقم صحيح من 1.`;
      if (a > ayatIn(s)) return `الآية ${a} غير موجودة في ${surahName(s)} (عددها ${ayatIn(s)}).`;
    }
    if (absIndex(ss, sa2) > absIndex(es, ea2)) return 'بداية الحفظ لازم تكون قبل النهاية. ما اتحفظش حاجة.';
    if (!v.rating) return 'اختر تقييم لهذا الإدخال.';
    return null;
  };
  const value = () => { const v = read(); return { kind, start_surah: Number(v.ss), start_ayah: Number(v.sa), end_surah: Number(v.es), end_ayah: Number(v.ea), rating: v.rating }; };
  return { root, blank, validate, value, setErr };
}

export async function teacherStudent(ctx) {
  const { main } = ctx; const [hid, sid] = ctx.args;
  ctx.back(`#/t/h/${hid}`);
  const body = h('div'); main.append(body);
  const load = async () => {
    clear(body).append(h('h1', null, 'تسجيل اليوم'), skeleton(3));
    let data;
    try { data = await loadRoster(hid); } catch (e) {
      if (ctx.alive()) clear(body).append(h('h1', null, 'تسجيل اليوم'), errorState(e.status === 0 ? e.message : 'تعذر تحميل البيانات.', load));
      return;
    }
    if (!ctx.alive()) return;
    const { daily } = data;
    const st = daily.students.find((s) => String(s.student_id) === String(sid));
    if (!st) { clear(body).append(h('h1', null, 'تسجيل اليوم'), alertBox('error', 'الطالب مش في الحلقة دي.')); return; }
    const rec = st.record; const ro = !daily.editable;
    let attendance = rec ? rec.attendance : null;
    const entries = rec ? rec.entries : [];
    const newRows = []; const revRows = [];
    const alertSlot = h('div'); const warn = h('div'); const attErr = h('p', { class: 'err', role: 'alert', hidden: true });

    const newBox = h('div'); const revBox = h('div');
    const addRow = (kind, box, list, e) => {
      const r = entryRow(kind, e, ro, () => { list.splice(list.indexOf(r), 1); r.root.remove(); });
      list.push(r); box.append(r.root); return r;
    };
    const exNew = entries.filter((e) => e.kind === 'new'); const exRev = entries.filter((e) => e.kind === 'review');
    (exNew.length ? exNew : [null]).forEach((e) => addRow('new', newBox, newRows, e));
    (exRev.length ? exRev : [null]).forEach((e) => addRow('review', revBox, revRows, e));
    const noRev = h('input', { type: 'checkbox', id: 'norev', disabled: ro, checked: !!rec && exRev.length === 0 });
    const syncRev = () => { revBox.hidden = noRev.checked; addRevBtn.hidden = noRev.checked || ro; };
    const addRevBtn = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => addRow('review', revBox, revRows) }, 'إضافة مقطع مراجعة');
    noRev.addEventListener('change', syncRev);
    const addNewBtn = h('button', { type: 'button', class: 'btn btn-quiet', hidden: ro, onclick: () => addRow('new', newBox, newRows) }, 'إضافة مقطع حفظ');

    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': `حضور ${st.full_name}` });
    const showWarn = () => {
      clear(warn);
      if (attendance === 'absent' && newRows.some((r) => !r.blank())) warn.append(alertBox('warn', 'الطالب غائب. الحفظ هيتسجل ويظهر كعلامة.'));
    };
    [['present', 'حاضر'], ['absent', 'غائب']].forEach(([v, t]) => seg.append(h('button', { type: 'button', disabled: ro, 'aria-pressed': String(attendance === v), onclick: () => {
      attendance = v; seg.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(['present', 'absent'][i] === v))); attErr.hidden = true; showWarn();
    } }, t)));
    body.addEventListener('change', showWarn);
    if (ro) alertSlot.append(alertBox('info', 'التعديل متاح لنفس اليوم فقط.'));

    const save = h('button', { type: 'button', class: 'btn', disabled: ro }, 'حفظ سجل اليوم');
    save.addEventListener('click', async () => {
      clear(alertSlot); attErr.hidden = true;
      [...newRows, ...revRows].forEach((r) => r.setErr(''));
      const problems = [];
      if (!attendance) { attErr.textContent = 'حدد حاضر أو غائب.'; attErr.hidden = false; problems.push(attErr); }
      const out = [];
      const check = (rows, label, skip) => rows.forEach((r, i) => {
        if (skip) return;
        if (r.blank()) return;
        const m = r.validate();
        if (m) { r.setErr(`${label} (مقطع ${i + 1}): ${m}`); problems.push(r.root); } else out.push(r.value());
      });
      check(newRows, 'الحفظ الجديد'); check(revRows, 'المراجعة', noRev.checked);
      if (problems.length) { problems[0].scrollIntoView({ block: 'center' }); alertSlot.append(alertBox('error', 'في بيانات محتاجة تصحيح. راجع الرسائل تحت كل حقل.')); return; }
      save.disabled = true; save.textContent = 'جاري الحفظ...';
      try {
        const r = await put(`/api/students/${sid}/daily/${daily.date}`, { attendance, entries: out });
        toast('تم حفظ سجل اليوم.'); alertSlot.append(alertBox('ok', 'تم حفظ سجل اليوم.'));
        if (r.absent_with_entries) showWarn();
        alertSlot.scrollIntoView({ block: 'nearest' });
      } catch (e) {
        alertSlot.append(alertBox('error', e.status === 0 ? 'ما اتحفظش السجل. بياناتك لسه هنا، حاول تاني.' : `ما اتحفظش السجل: ${e.message}`));
      }
      save.disabled = false; save.textContent = 'حفظ سجل اليوم';
    });
    syncRev();
    clear(body).append(h('h1', null, st.full_name), h('p', { class: 'muted' }, fmtDate(daily.date)), alertSlot,
      h('div', { class: 'card' }, h('div', { class: 'lbl' }, 'الحضور'), seg, attErr), warn,
      h('section', { class: 'card', 'aria-labelledby': 'tNew' }, h('h2', { id: 'tNew' }, 'الحفظ الجديد'), newBox, addNewBtn),
      h('section', { class: 'card', 'aria-labelledby': 'tRev' }, h('h2', { id: 'tRev' }, 'المراجعة'),
        h('div', { class: 'checkline' }, noRev, h('label', { for: 'norev' }, 'لا توجد مراجعة اليوم')), revBox, addRevBtn),
      !ro && savebar(save));
    showWarn();
  };
  await load();
}
