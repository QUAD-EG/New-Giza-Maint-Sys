import { get, post, put } from '../api.js';
import { h, clear, skeleton, emptyState, errorState, alertBox, toast, field, tile, fmtMonth, cairoToday, confirmDialog, infoDialog } from '../ui.js';

const pct = (r) => (r === null || r === undefined ? 'لا يوجد' : `${Math.round(r * 100)}%`);
const note = (kind, text) => alertBox(kind, text);
const failText = (e) => (e.status === 0 ? e.message : e.message);

export async function directorReports(ctx) {
  const { main } = ctx;
  const month = h('input', { type: 'month', id: 'mon', value: sessionStorage.getItem('mon') || cairoToday().slice(0, 7), required: true });
  main.append(h('h1', null, 'التقارير الشهرية'), h('div', { class: 'toolbar' }, h('div', { class: 'field' }, h('label', { for: 'mon' }, 'الشهر'), month)));
  const body = h('div'); main.append(body);
  const load = async () => {
    if (!/^\d{4}-\d{2}$/.test(month.value)) { clear(body).append(note('error', 'اختار شهر صحيح.')); return; }
    sessionStorage.setItem('mon', month.value);
    clear(body).append(skeleton(3));
    try {
      const r = await get(`/api/reports/monthly?month=${month.value}`);
      if (!ctx.alive()) return;
      clear(body);
      if (r.partial) body.append(h('p', null, h('span', { class: 'chip chip-warn' }, 'جزئي - حتى تاريخ اليوم')));
      if (!r.halaqat.length) { body.append(emptyState('لسه مفيش حلقات. أضفها من الحلقات والمعلمين.')); return; }
      body.append(h('ul', { class: 'list list-grid', 'aria-label': `حلقات ${fmtMonth(r.month)}` }, r.halaqat.map((x) => h('li', null,
        h('h2', null, x.name), h('p', { class: 'muted' }, `المعلم: ${x.teacher}`),
        x.empty ? h('p', { class: 'muted' }, 'مفيش تسجيلات في الشهر ده.') : h('p', null, `الحضور ${pct(x.attendance_rate)} · حفظ جديد ${x.new_ayat} آية · مراجعة ${x.review_ayat} آية`),
        h('a', { class: 'btn btn-secondary', href: `#/d/r/${x.halaqa_id}?m=${r.month}`, 'aria-label': `فتح تقرير ${x.name}` }, 'فتح التقرير')))));
    } catch (e) { if (ctx.alive()) clear(body).append(errorState(failText(e), load)); }
  };
  month.addEventListener('change', load);
  await load();
}

export async function directorReport(ctx) {
  const { main } = ctx; const [hid, m] = ctx.args;
  const mon = m || sessionStorage.getItem('mon') || cairoToday().slice(0, 7);
  ctx.back('#/d');
  const body = h('div'); main.append(body);
  const load = async () => {
    clear(body).append(h('h1', null, 'تقرير الحلقة'), skeleton(3));
    try {
      const r = await get(`/api/reports/monthly/${hid}?month=${mon}`);
      if (!ctx.alive()) return;
      const t = r.totals;
      clear(body).append(h('h1', null, `${r.halaqa.name} - ${fmtMonth(r.month)}`), r.partial && h('p', null, h('span', { class: 'chip chip-warn' }, 'جزئي - حتى تاريخ اليوم')));
      if (t.empty) { body.append(tile('حفظ جديد (آية)', 0), h('div', { class: 'empty' }, h('p', null, 'مفيش تسجيلات للحلقة دي في الشهر ده.'))); return; }
      body.append(h('div', { class: 'tiles' }, tile('حفظ جديد (آية)', t.new_ayat), tile('مراجعة (آية)', t.review_ayat), tile('نسبة الحضور', pct(t.attendance_rate)),
        tile('أيام حضور / غياب', `${t.present} / ${t.absent}`), tile('ممتاز', t.ratings.excellent), tile('جيد', t.ratings.good), tile('يحتاج إعادة', t.ratings.repeat)));
      body.append(h('h2', null, 'الطلاب'), h('ul', { class: 'list list-grid', 'aria-label': 'تفصيل الطلاب' }, r.students.map((s) => h('li', null, h('h3', null, s.full_name),
        h('p', null, `حضور ${s.present} · غياب ${s.absent}`), h('p', null, `حفظ جديد ${s.new_ayat} آية · مراجعة ${s.review_ayat} آية`),
        h('p', { class: 'muted' }, `ممتاز ${s.ratings.excellent} · جيد ${s.ratings.good} · يحتاج إعادة ${s.ratings.repeat}`)))));
    } catch (e) { if (ctx.alive()) clear(body).append(h('h1', null, 'تقرير الحلقة'), errorState(e.status === 404 ? 'الحلقة غير موجودة.' : failText(e), load)); }
  };
  await load();
}

const mobilesFrom = (txt) => txt.split(/[\n,،]+/).map((s) => s.trim()).filter(Boolean);

export async function directorStudents(ctx) {
  const { main } = ctx;
  main.append(h('h1', null, 'الطلاب والروابط'));
  const body = h('div'); main.append(body);
  const load = async () => {
    clear(body).append(skeleton(3));
    let st; let hs; let gs;
    try { [st, hs, gs] = await Promise.all([get('/api/students'), get('/api/halaqat'), get('/api/guardians')]); } catch (e) { if (ctx.alive()) clear(body).append(errorState(failText(e), load)); return; }
    if (!ctx.alive()) return;
    const halaqat = hs.halaqat; const hName = new Map(halaqat.map((x) => [x.id, x.name]));
    const links = new Map();
    for (const g of gs.guardians) for (const s of g.students) { if (!links.has(s.id)) links.set(s.id, []); links.get(s.id).push(g); }
    clear(body);
    // add form
    const name = field({ label: 'اسم الطالب', name: 'full_name', required: true });
    const hal = field({ label: 'الحلقة', name: 'halaqa_id', required: true, options: [['', 'اختر الحلقة'], ...halaqat.map((x) => [x.id, x.name])] });
    const gm = field({ label: 'موبايل ولي الأمر', name: 'gm', type: 'tel', inputmode: 'tel', ltr: true, hint: 'لو ولي الأمر مش مسجل، اكتب اسمه تحت وهيتسجل تلقائي.' });
    const gn = field({ label: 'اسم ولي الأمر (لو جديد)', name: 'gn' });
    const slot = h('div'); const btn = h('button', { type: 'submit', class: 'btn' }, 'حفظ الطالب');
    const form = h('form', { novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); clear(slot); [name, hal, gm].forEach((f) => f.setError(''));
      let bad = false;
      if (!name.input.value.trim()) { name.setError('اكتب اسم الطالب.'); bad = true; }
      if (!hal.input.value) { hal.setError('اختر الحلقة.'); bad = true; }
      if (bad) return;
      const body2 = { full_name: name.input.value.trim(), halaqa_id: Number(hal.input.value) };
      const mob = gm.input.value.trim();
      if (mob) { body2.guardian_mobiles = [mob]; if (gn.input.value.trim()) body2.guardian_names = { [mob]: gn.input.value.trim() }; }
      btn.disabled = true; btn.textContent = 'جاري الحفظ...';
      try { await post('/api/students', body2); toast('تم حفظ الطالب والروابط.'); await load(); }
      catch (err) {
        btn.disabled = false; btn.textContent = 'حفظ الطالب';
        if (err.field === 'guardian_mobiles' && err.status === 404) slot.append(note('error', 'الموبايل ده مش مسجل. اكتب اسم ولي الأمر عشان يتسجل، أو سجله الأول من صفحة أولياء الأمور.'));
        else slot.append(note('error', err.message));
      }
    } }, h('div', { class: 'grid-2' }, name.wrap, hal.wrap, gm.wrap, gn.wrap), btn);
    body.append(h('section', { class: 'card', 'aria-labelledby': 'addS' }, h('h2', { id: 'addS' }, 'إضافة طالب'), slot, form));
    if (!st.students.length) { body.append(emptyState('لسه مفيش طلاب. أضف أول طالب.')); return; }
    body.append(h('h2', null, 'الطلاب'), h('ul', { class: 'list list-grid', 'aria-label': 'قائمة الطلاب' }, st.students.map((s) => {
      const gl = links.get(s.id) || [];
      const edit = h('div', { hidden: true });
      const ta = h('textarea', { id: `lk${s.id}`, rows: '3', class: 'ltr', inputmode: 'tel' }); ta.value = gl.map((g) => g.mobile).join('\n');
      const eslot = h('div');
      const sv = h('button', { type: 'button', class: 'btn', onclick: async () => {
        clear(eslot);
        try { await put(`/api/students/${s.id}/guardians`, { mobiles: mobilesFrom(ta.value) }); toast('تم حفظ الطالب والروابط.'); await load(); }
        catch (err) { eslot.append(note('error', err.status === 404 ? 'الموبايل ده مش مسجل. سجله الأول ثم اربطه بالطالب.' : err.message)); }
      } }, 'حفظ الروابط');
      edit.append(eslot, h('div', { class: 'field' }, h('label', { for: `lk${s.id}` }, 'أرقام أولياء الأمور (رقم في كل سطر)'), ta), sv);
      const tg = h('button', { type: 'button', class: 'btn btn-secondary', 'aria-expanded': 'false', 'aria-label': `تعديل روابط ${s.full_name}`, onclick: () => {
        edit.hidden = !edit.hidden; tg.setAttribute('aria-expanded', String(!edit.hidden)); if (!edit.hidden) ta.focus();
      } }, 'تعديل الروابط');
      return h('li', null, h('h3', null, s.full_name), h('p', { class: 'muted' }, `الحلقة: ${hName.get(s.halaqa_id) || s.halaqa_id}${s.active ? '' : ' (غير نشط)'}`),
        h('p', null, gl.length ? `ولي الأمر: ${gl.map((g) => g.full_name).join('، ')}` : 'مفيش ولي أمر مرتبط'), tg, edit);
    })));
  };
  await load();
}

export async function directorGuardians(ctx) {
  const { main } = ctx;
  main.append(h('h1', null, 'أكواد دخول أولياء الأمور'));
  main.append(alertBox('info', 'الكود بيظهر مرة واحدة بس وقت إصداره، ومش بيتخزن. لو ضاع، اعمل كود جديد.'));
  const body = h('div'); main.append(body);
  const STATUS = { none: 'بدون كود', active: 'فعّال', disabled: 'موقوف' };
  const load = async () => {
    clear(body).append(skeleton(3));
    let gs;
    try { gs = (await get('/api/guardians')).guardians; } catch (e) { if (ctx.alive()) clear(body).append(errorState(failText(e), load)); return; }
    if (!ctx.alive()) return;
    clear(body);
    const mobile = field({ label: 'موبايل ولي الأمر', name: 'mobile', type: 'tel', inputmode: 'tel', ltr: true, required: true });
    const nm = field({ label: 'اسم ولي الأمر', name: 'full_name', required: true });
    const slot = h('div'); const add = h('button', { type: 'submit', class: 'btn' }, 'تسجيل ولي أمر');
    body.append(h('section', { class: 'card', 'aria-labelledby': 'addG' }, h('h2', { id: 'addG' }, 'تسجيل ولي أمر جديد'), slot,
      h('form', { novalidate: true, onsubmit: async (e) => {
        e.preventDefault(); clear(slot); mobile.setError(''); nm.setError('');
        let bad = false;
        if (!mobile.input.value.trim()) { mobile.setError('اكتب رقم الموبايل.'); bad = true; }
        if (!nm.input.value.trim()) { nm.setError('اكتب الاسم.'); bad = true; }
        if (bad) return;
        try { await post('/api/guardians', { mobile: mobile.input.value.trim(), full_name: nm.input.value.trim() }); toast('تم تسجيل ولي الأمر.'); await load(); }
        catch (err) { slot.append(note('error', err.message)); }
      } }, h('div', { class: 'grid-2' }, mobile.wrap, nm.wrap), add)));
    if (!gs.length) { body.append(emptyState('لسه مفيش أولياء أمور مسجلين.')); return; }
    body.append(h('ul', { class: 'list list-grid', 'aria-label': 'أولياء الأمور' }, gs.map((g) => {
      const msg = h('div');
      const act = async (kind) => {
        clear(msg);
        if (kind !== 'issue' || g.code_status === 'active') {
          const okc = await confirmDialog({ danger: kind === 'disable', title: kind === 'disable' ? 'إيقاف الكود' : 'كود جديد',
            body: kind === 'disable' ? `هيتوقف دخول ${g.full_name} فوراً.` : `الكود القديم لـ ${g.full_name} هيقف فوراً.`, confirmText: kind === 'disable' ? 'إيقاف الكود' : 'إصدار كود جديد' });
          if (!okc) return;
        }
        try {
          if (kind === 'disable') { await post(`/api/guardians/${g.id}/code/disable`); toast('الكود القديم وقف فوراً.'); await load(); return; }
          const r = await post(`/api/guardians/${g.id}/code`);
          const box = h('div', { class: 'code-box', id: 'codeBox' }, r.code);
          const cp = h('button', { type: 'button', class: 'btn btn-secondary', onclick: async () => { try { await navigator.clipboard.writeText(r.code); cp.textContent = 'تم النسخ'; } catch { cp.textContent = 'انسخ الكود يدوياً'; } } }, 'نسخ الكود');
          const content = h('div', { role: 'status' }, h('p', null, `كود دخول ${g.full_name} (${g.mobile}):`), box, h('p', { class: 'alert alert-warn' }, 'الكود ده هيظهر مرة واحدة بس. سلّمه لولي الأمر دلوقتي.'), cp);
          await load();
          await infoDialog({ title: 'تم إصدار الكود', content });
          r.code = '';
        } catch (err) { msg.append(note('error', err.status === 404 ? 'لازم ولي الأمر يتسجل الأول قبل إصدار الكود.' : 'ما اتعملش الإجراء. حاول تاني.')); }
      };
      return h('li', null, h('div', { class: 'row' }, h('h3', null, g.full_name), h('span', { class: `chip chip-${g.code_status}` }, STATUS[g.code_status] || g.code_status)),
        h('p', { class: 'ltr muted' }, g.mobile), h('p', { class: 'muted' }, g.students.length ? `الطلاب: ${g.students.map((s) => s.full_name).join('، ')}` : 'مفيش طلاب مرتبطين'), msg,
        h('div', { class: 'row-actions' },
          h('button', { type: 'button', class: 'btn btn-secondary', onclick: () => act('issue'), 'aria-label': `${g.code_status === 'active' ? 'كود جديد' : 'إصدار كود'} لـ ${g.full_name}` }, g.code_status === 'active' ? 'كود جديد' : 'إصدار كود'),
          g.code_status === 'active' && h('button', { type: 'button', class: 'btn btn-danger', onclick: () => act('disable'), 'aria-label': `إيقاف كود ${g.full_name}` }, 'إيقاف')));
    })));
  };
  await load();
}

export async function directorSetup(ctx) {
  const { main } = ctx;
  main.append(h('h1', null, 'الحلقات والمعلمين'));
  const body = h('div'); main.append(body);
  const load = async () => {
    clear(body).append(skeleton(3));
    let us; let hs;
    try { [us, hs] = await Promise.all([get('/api/users?role=teacher'), get('/api/halaqat')]); } catch (e) { if (ctx.alive()) clear(body).append(errorState(failText(e), load)); return; }
    if (!ctx.alive()) return;
    clear(body);
    const tUser = field({ label: 'اسم المستخدم (إنجليزي)', name: 'username', ltr: true, required: true, hint: '3 حروف على الأقل، حروف إنجليزية وأرقام.', attrs: { autocapitalize: 'none' } });
    const tName = field({ label: 'اسم المعلم', name: 'full_name', required: true });
    const tPw = field({ label: 'كلمة السر', name: 'password', type: 'password', ltr: true, required: true, hint: '10 حروف على الأقل.', autocomplete: 'new-password' });
    const s1 = h('div'); const b1 = h('button', { type: 'submit', class: 'btn' }, 'إضافة معلم');
    body.append(h('section', { class: 'card', 'aria-labelledby': 'addT' }, h('h2', { id: 'addT' }, 'إضافة معلم'), s1,
      h('form', { novalidate: true, onsubmit: async (e) => {
        e.preventDefault(); clear(s1); [tUser, tName, tPw].forEach((f) => f.setError(''));
        let bad = false;
        if (tUser.input.value.trim().length < 3) { tUser.setError('اسم المستخدم 3 حروف على الأقل.'); bad = true; }
        if (!tName.input.value.trim()) { tName.setError('اكتب اسم المعلم.'); bad = true; }
        if (tPw.input.value.length < 10) { tPw.setError('كلمة السر 10 حروف على الأقل.'); bad = true; }
        if (bad) return;
        try { await post('/api/users', { username: tUser.input.value.trim(), full_name: tName.input.value.trim(), password: tPw.input.value, role: 'teacher' }); toast('تم إضافة المعلم.'); await load(); }
        catch (err) { s1.append(note('error', err.message)); }
      } }, h('div', { class: 'grid-2' }, tUser.wrap, tName.wrap, tPw.wrap), b1)));
    const active = us.users.filter((u) => u.active);
    const hName = field({ label: 'اسم الحلقة', name: 'name', required: true });
    const hTeacher = field({ label: 'المعلم', name: 'teacher_id', required: true, options: [['', 'اختر المعلم'], ...active.map((u) => [u.id, u.full_name])] });
    const s2 = h('div');
    body.append(h('section', { class: 'card', 'aria-labelledby': 'addH' }, h('h2', { id: 'addH' }, 'إضافة حلقة'), s2,
      h('form', { novalidate: true, onsubmit: async (e) => {
        e.preventDefault(); clear(s2); hName.setError(''); hTeacher.setError('');
        let bad = false;
        if (!hName.input.value.trim()) { hName.setError('اكتب اسم الحلقة.'); bad = true; }
        if (!hTeacher.input.value) { hTeacher.setError('اختر المعلم.'); bad = true; }
        if (bad) return;
        try { await post('/api/halaqat', { name: hName.input.value.trim(), teacher_id: Number(hTeacher.input.value) }); toast('تم إضافة الحلقة.'); await load(); }
        catch (err) { s2.append(note('error', err.message)); }
      } }, h('div', { class: 'grid-2' }, hName.wrap, hTeacher.wrap), h('button', { type: 'submit', class: 'btn' }, 'إضافة حلقة'))));
    body.append(h('h2', null, 'الحلقات'), hs.halaqat.length ? h('ul', { class: 'list list-grid' }, hs.halaqat.map((x) => h('li', null, h('h3', null, x.name),
      h('p', { class: 'muted' }, `المعلم: ${x.teacher ? x.teacher.full_name : '-'} · الطلاب: ${x.student_count}`)))) : emptyState('لسه مفيش حلقات.'));
    body.append(h('h2', null, 'المعلمين'), us.users.length ? h('ul', { class: 'list list-grid' }, us.users.map((u) => h('li', null, h('h3', null, u.full_name),
      h('p', { class: 'muted ltr' }, u.username), h('span', { class: `chip chip-${u.active ? 'active' : 'disabled'}` }, u.active ? 'فعّال' : 'موقوف')))) : emptyState('لسه مفيش معلمين.'));
  };
  await load();
}
