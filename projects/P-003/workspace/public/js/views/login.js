import { api } from '../api.js';
import { h, field, alertBox, clear } from '../ui.js';

export function loginView({ main, as, notice, onDone }) {
  const isStaff = as === 'staff';
  const alertSlot = h('div');
  const f1 = isStaff
    ? field({ label: 'اسم المستخدم', name: 'username', ltr: true, autocomplete: 'username', required: true, attrs: { autocapitalize: 'none', spellcheck: 'false' } })
    : field({ label: 'رقم الموبايل', name: 'mobile', type: 'tel', inputmode: 'tel', autocomplete: 'username', ltr: true, required: true, hint: 'الرقم المسجل عند المركز، مثال 01012345678' });
  const f2 = field({ label: isStaff ? 'كلمة السر' : 'كود الدخول', name: 'secret', type: 'password', ltr: true, autocomplete: isStaff ? 'current-password' : 'one-time-code', required: true });
  const show = h('button', { type: 'button', class: 'btn btn-quiet', 'aria-pressed': 'false', onclick: () => {
    const on = show.getAttribute('aria-pressed') !== 'true';
    show.setAttribute('aria-pressed', String(on)); f2.input.type = on ? 'text' : 'password';
  } }, 'إظهار');
  const submit = h('button', { type: 'submit', class: 'btn btn-block' }, 'دخول');
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    f1.setError(''); f2.setError(''); clear(alertSlot);
    const a = f1.input.value.trim(); const b = f2.input.value;
    let bad = false;
    if (!a) { f1.setError(isStaff ? 'اكتب اسم المستخدم.' : 'اكتب رقم الموبايل.'); bad = true; }
    else if (!isStaff && !/^(?:\+?20|0020|0)?1[0125]\d{8}$/.test(a.replace(/[\s\-().]/g, '').replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 0x660))) { f1.setError('رقم الموبايل غير صحيح. مثال: 01012345678'); bad = true; }
    if (!b) { f2.setError(isStaff ? 'اكتب كلمة السر.' : 'اكتب كود الدخول.'); bad = true; }
    if (bad) { (f1.input.getAttribute('aria-invalid') ? f1.input : f2.input).focus(); return; }
    submit.disabled = true; submit.textContent = 'جاري الدخول...'; form.setAttribute('aria-busy', 'true');
    try {
      const r = isStaff ? await api('POST', '/api/auth/staff/login', { username: a, password: b }, { auth: false })
        : await api('POST', '/api/auth/guardian/login', { mobile: a, code: b }, { auth: false });
      const u = r.user ? { role: r.user.role, full_name: r.user.full_name, id: r.user.id } : { role: 'guardian', full_name: r.guardian.full_name, id: r.guardian.id };
      onDone(u);
    } catch (err) {
      let msg = err.message;
      if (err.code === 'RATE_LIMITED') msg = 'تم إيقاف المحاولات مؤقتاً. حاول بعد 15 دقيقة.';
      else if (err.status === 401 && !isStaff) msg = 'رقم الموبايل أو الكود غير صحيح. لو المشكلة مستمرة تواصل مع المركز.';
      alertSlot.append(alertBox('error', msg));
      f2.input.value = '';
      submit.disabled = false; submit.textContent = 'دخول'; form.removeAttribute('aria-busy');
    }
  } }, f1.wrap, h('div', { class: 'field' }, h('label', { for: f2.input.id }, f2.input.previousSibling.textContent), h('div', { class: 'pw' }, f2.input, show), f2.wrap.querySelector('.err')), submit);
  f2.wrap.remove();
  main.append(h('div', { class: 'narrow' },
    h('h1', null, isStaff ? 'دخول المعلمين والمدير' : 'دخول ولي الأمر'),
    h('p', { class: 'muted' }, isStaff ? 'ادخل بحسابك اللي أنشأه المدير.' : 'ادخل برقم موبايلك والكود اللي استلمته من المركز.'),
    notice && alertBox('warn', notice),
    alertSlot, h('div', { class: 'card' }, form),
    h('p', null, h('a', { href: isStaff ? '#/login' : '#/login/staff' }, isStaff ? 'دخول ولي الأمر' : 'دخول المعلمين والمدير'))));
  (f1.input).focus();
}
