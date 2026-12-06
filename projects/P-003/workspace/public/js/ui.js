// Tiny DOM helpers. Text always goes in as text nodes (no innerHTML), so server data cannot inject markup.
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
}
export const clear = (el) => { while (el.firstChild) el.firstChild.remove(); return el; };

let uid = 0;
export const nextId = (p = 'id') => `${p}${++uid}`;

export const alertBox = (kind, text, role) => h('div', { class: `alert alert-${kind}`, role: role || (kind === 'error' ? 'alert' : 'status') }, text);

export function skeleton(n = 3) { return h('div', { 'aria-busy': 'true', 'aria-label': 'جاري التحميل' }, Array.from({ length: n }, () => h('div', { class: 'skel' }))); }
export const emptyState = (text) => h('div', { class: 'empty' }, h('p', null, text));
export function errorState(text, retry) {
  return h('div', { class: 'state', role: 'alert' }, h('p', null, text), retry && h('button', { type: 'button', class: 'btn btn-secondary', onclick: retry }, 'حاول تاني'));
}

// Labelled field: returns {wrap, input, setError}
export function field({ label, type = 'text', name, hint, value, required, ltr, inputmode, autocomplete, options, attrs }) {
  const id = nextId('f');
  const hid = `${id}-h`; const eid = `${id}-e`;
  const input = options
    ? h('select', { id, name }, options.map(([v, t]) => h('option', { value: v }, t)))
    : h('input', { id, name, type, inputmode, autocomplete, class: ltr ? 'ltr' : false, ...(attrs || {}) });
  if (value !== undefined && value !== null) input.value = value;
  if (required) input.required = true;
  const err = h('p', { class: 'err', id: eid, hidden: true });
  const wrap = h('div', { class: 'field' }, h('label', { for: id }, label, required ? ' (مطلوب)' : ''), input, hint && h('p', { class: 'hint', id: hid }, hint), err);
  const base = [hint ? hid : null].filter(Boolean);
  if (base.length) input.setAttribute('aria-describedby', base.join(' '));
  const setError = (msg) => {
    err.hidden = !msg; err.textContent = msg || '';
    if (msg) { input.setAttribute('aria-invalid', 'true'); input.setAttribute('aria-describedby', [...base, eid].join(' ')); }
    else { input.removeAttribute('aria-invalid'); base.length ? input.setAttribute('aria-describedby', base.join(' ')) : input.removeAttribute('aria-describedby'); }
  };
  return { wrap, input, setError };
}

let toastTimer;
export function toast(text) {
  const t = document.getElementById('toast');
  clear(t).append(alertBox('ok', text, 'status'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => clear(t), 4000);
}

export function confirmDialog({ title, body, confirmText, danger }) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const dlg = h('dialog', { 'aria-labelledby': 'dlgT' }, h('h2', { id: 'dlgT' }, title), h('p', null, body),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: danger ? 'btn btn-danger' : 'btn', onclick: () => dlg.close('ok') }, confirmText),
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => dlg.close('cancel') }, 'إلغاء')));
    dlg.addEventListener('close', () => { const ok = dlg.returnValue === 'ok'; dlg.remove(); if (opener && opener.isConnected) opener.focus(); resolve(ok); });
    document.body.append(dlg); dlg.showModal();
  });
}

export function infoDialog({ title, content }) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const dlg = h('dialog', { 'aria-labelledby': 'dlgT' }, h('h2', { id: 'dlgT' }, title), content,
      h('button', { type: 'button', class: 'btn btn-block', onclick: () => dlg.close() }, 'تمام، خلصت'));
    dlg.addEventListener('close', () => { dlg.remove(); if (opener && opener.isConnected) opener.focus(); resolve(); });
    document.body.append(dlg); dlg.showModal();
  });
}

export const pad = (n) => String(n).padStart(2, '0');
export const fmtDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
};
export const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
export const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
export const fmtMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return `${MONTHS[m - 1]} ${y}`; };

export const RATINGS = { excellent: ['ممتاز', '✓'], good: ['جيد', '◐'], repeat: ['يحتاج إعادة', '↻'] };
export const ratingChip = (r) => h('span', { class: `chip chip-${r}` }, h('span', { 'aria-hidden': 'true' }, RATINGS[r][1]), RATINGS[r][0]);
export const attendChip = (a) => h('span', { class: `chip chip-${a}` }, h('span', { 'aria-hidden': 'true' }, a === 'present' ? '✓' : '✕'), a === 'present' ? 'حاضر' : 'غائب');
export const tile = (label, value) => h('div', { class: 'tile' }, h('span', { class: 'v' }, String(value)), h('span', { class: 'l' }, label));
