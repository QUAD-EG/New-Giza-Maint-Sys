(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var data = null, dirty = false, errs = [], confirmKey = null;
  var NUMF = ['listed_price', 'min_price', 'duration_days'];
  var COLS = [
    ['id', 'المعرّف'], ['name_ar', 'الاسم'], ['category', 'التصنيف'], ['pricing_type', 'نوع التسعير'],
    ['listed_price', 'السعر المعلن'], ['min_price', 'أقل سعر'], ['duration_days', 'المدة (أيام)'],
    ['unit', 'الوحدة'], ['notes_ar', 'ملاحظات'], ['active', 'مفعّل']
  ];
  var SEC = { services: 'الخدمات', addons: 'الإضافات' };
  var LBL = { percent: 'النسبة %' }; COLS.forEach(function (c) { LBL[c[0]] = c[1]; });

  function el(t, a, kids) {
    var e = document.createElement(t);
    for (var k in (a || {})) { if (k === 'text') e.textContent = a[k]; else e.setAttribute(k, a[k]); }
    (kids || []).forEach(function (c) { e.appendChild(c); });
    return e;
  }
  function setState(msg, retry) {
    var s = $('#state'); s.textContent = msg || '';
    if (retry) { var b = el('button', { text: 'إعادة المحاولة' }); b.onclick = load; s.appendChild(document.createTextNode(' ')); s.appendChild(b); }
    s.className = msg ? 'empty' : '';
  }
  function setDirty(v) { dirty = v; $('#dirty').hidden = !v; if (v) $('#saved').textContent = ''; }

  /* ---------- tabs ---------- */
  document.querySelectorAll('[data-tab]').forEach(function (b) {
    b.onclick = function () {
      document.querySelectorAll('[data-tab]').forEach(function (x) {
        var on = x === b; x.setAttribute('aria-selected', on);
        $('#tab-' + x.dataset.tab).hidden = !on;
      });
    };
  });
  window.addEventListener('beforeunload', function (e) { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------- waiting ---------- */
  function loadWaiting() {
    fetch('/api/waiting?scope=all').then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) {
      var items = Array.isArray(j) ? j : (j.items || j.waiting || []);
      $('#waitCount').textContent = items.length;
      var l = $('#waitList'); l.textContent = '';
      if (!items.length) l.appendChild(el('div', { 'class': 'empty', text: 'مفيش حاجة مستنياك' }));
      [['pricing', 'الأسعار'], ['other', 'موافقات تانية']].forEach(function (g) {
        var grp = items.filter(function (it) { return (it.kind === 'pricing' ? 'pricing' : 'other') === g[0]; });
        if (!grp.length) return;
        l.appendChild(el('h3', { text: g[1] + ' (' + grp.length + ')' }));
        grp.forEach(function (it) {
          l.appendChild(el('div', { 'class': 'item' }, [
            el('div', { text: 'المشروع: ' + (it.project || it.project_id || '-') }),
            el('div', { text: 'الوكيل: ' + (it.agent || '-') }),
            el('div', { text: 'السبب: ' + (it.approval_reason || it.summary_ar || '-') })].concat(
              window.officeResumeCmd && (it.project || it.project_id) ? [window.officeResumeCmd(it.project || it.project_id)] : [])));
        });
      });
    }).catch(function () { $('#waitCount').textContent = '؟'; $('#waitList').textContent = 'تعذّر تحميل القائمة'; });
  }
  $('#waitBtn').onclick = function () { var p = $('#waitPanel'); p.hidden = !p.hidden; if (!p.hidden) loadWaiting(); };
  $('#waitClose').onclick = function () { $('#waitPanel').hidden = true; $('#waitBtn').focus(); };
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') $('#waitPanel').hidden = true; });

  /* ---------- load ---------- */
  function load() {
    setState('جارٍ التحميل…'); $('#editor').hidden = true;
    fetch('/api/pricing').then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (j) {
      data = j; data.services = data.services || []; data.addons = data.addons || [];
      data.discount_rules = data.discount_rules || {}; data.discount_rules.rules_ar = data.discount_rules.rules_ar || [];
      setState(''); $('#editor').hidden = false; setDirty(false);
      if (j.updated_at) $('#saved').textContent = 'آخر تحديث: ' + j.updated_at;
      renderAll();
    }).catch(function () { setState('تعذّر تحميل الأسعار.', true); });
  }

  /* ---------- render ---------- */
  function renderAll() { renderCost(); renderTable('services'); renderTable('addons'); renderDiscount(); validate(); }

  function cell(sec, i, f, row) {
    var v = row[f], a = { 'data-sec': sec, 'data-i': i, 'data-f': f, 'aria-label': LBL[f] + ' - ' + (row.name_ar || row.id || 'صف ' + (i + 1)) };
    var inp;
    if (f === 'pricing_type') {
      inp = el('select', a, [el('option', { value: 'fixed', text: 'ثابت' }), el('option', { value: 'custom', text: 'مخصص' }), el('option', { value: 'percent', text: 'نسبة %' })]);
      inp.value = v === 'custom' || v === 'percent' ? v : 'fixed';
    } else if (f === 'active') {
      a.type = 'checkbox'; inp = el('input', a); inp.checked = !!v;
    } else if (f === 'notes_ar') {
      inp = el('textarea', a); inp.rows = 1; inp.value = v == null ? '' : v;
    } else {
      a.type = 'text'; if (NUMF.indexOf(f) >= 0 || f === 'percent') a.inputmode = 'decimal';
      inp = el('input', a); inp.value = v == null ? '' : v;
    }
    return inp;
  }

  function renderTable(sec) {
    var box = $('#' + sec); box.textContent = '';
    var rows = data[sec];
    var wrap = el('div', { 'class': 'tbl' });
    if (!rows.length) wrap.appendChild(el('div', { 'class': 'empty', text: 'مفيش عناصر لسه' }));
    else {
      var tr = el('tr'); COLS.forEach(function (c) { tr.appendChild(el('th', { scope: 'col', text: c[1] })); });
      tr.appendChild(el('th', { scope: 'col', text: 'حذف' }));
      var tb = el('tbody');
      rows.forEach(function (row, i) {
        var r = el('tr'), custom = row.pricing_type === 'custom', pct = row.pricing_type === 'percent';
        COLS.forEach(function (c) {
          var f = c[0], td = el('td', NUMF.indexOf(f) >= 0 ? { 'class': 'num' } : {});
          if (custom && (f === 'listed_price' || f === 'min_price')) {
            if (f === 'listed_price') { td.colSpan = 2; td.appendChild(el('span', { 'class': 'custom', text: 'سعر بيحدده المدير لكل صفقة' })); }
            else return;
          } else if (pct && (f === 'listed_price' || f === 'min_price')) {
            if (f === 'listed_price') { td.colSpan = 2; td.appendChild(cell(sec, i, 'percent', row)); td.appendChild(document.createTextNode(' % من سعر المشروع')); }
            else return;
          } else td.appendChild(cell(sec, i, f, row));
          r.appendChild(td);
        });
        var d = el('td'), key = sec + i;
        if (confirmKey === key) {
          var y = el('button', { 'class': 'danger', text: 'تأكيد الحذف' }), n = el('button', { text: 'إلغاء' });
          y.onclick = function () { rows.splice(i, 1); confirmKey = null; setDirty(true); renderAll(); };
          n.onclick = function () { confirmKey = null; renderTable(sec); validate(); };
          d.appendChild(el('span', { 'class': 'confirm', role: 'alertdialog', 'aria-label': 'تأكيد حذف الصف' }, [y, n]));
        } else {
          var b = el('button', { text: 'حذف', 'aria-label': 'حذف ' + (row.name_ar || row.id || 'الصف') });
          b.onclick = function () { confirmKey = key; renderTable(sec); validate(); };
          d.appendChild(b);
        }
        r.appendChild(d); tb.appendChild(r);
      });
      wrap.appendChild(el('table', {}, [el('thead', {}, [tr]), tb]));
    }
    box.appendChild(wrap);
    var add = el('button', { text: '+ إضافة صف في ' + SEC[sec] });
    add.style.marginTop = '6px';
    add.onclick = function () {
      rows.push({ id: '', name_ar: '', category: '', pricing_type: 'fixed', listed_price: null, min_price: null, duration_days: null, unit: '', notes_ar: '', active: true });
      setDirty(true); renderAll();
      var ins = box.querySelectorAll('tbody tr:last-child input'); if (ins[0]) ins[0].focus();
    };
    box.appendChild(add);
  }

  function renderCost() {
    var box = $('#cost'); box.textContent = '';
    var label = 'تكلفة يوم الشغل الداخلية (' + (data.currency || 'EGP') + ')';
    var i = el('input', { type: 'text', inputmode: 'decimal', 'data-c': 'internal_cost_per_day', 'aria-label': label });
    i.value = data.internal_cost_per_day == null ? '' : data.internal_cost_per_day;
    box.appendChild(el('div', { 'class': 'disc' }, [el('label', {}, [el('span', { text: label }), i])]));
    box.appendChild(el('p', { 'class': 'hint', text: 'دي تكلفة يوم شغل واحد عليك (مرتبات + مصاريف). المالية بتضربها في عدد الأيام عشان تطلّع التكلفة والهامش في كل عرض سعر. لو فاضية، التكلفة والهامش بيطلعوا "غير معروف".' }));
  }

  function renderDiscount() {
    var box = $('#discount'); box.textContent = ''; var d = data.discount_rules;
    function num(f, label) {
      var i = el('input', { type: 'text', inputmode: 'decimal', 'data-d': f, 'aria-label': label });
      i.value = d[f] == null ? '' : d[f];
      return el('label', {}, [el('span', { text: label }), i]);
    }
    box.appendChild(el('div', { 'class': 'disc' }, [
      num('max_discount_pct_without_approval', 'أقصى خصم بدون موافقة (%)'),
      num('max_total_discount_pct', 'أقصى خصم إجمالي (%)')]));
    var cb = el('input', { type: 'checkbox', 'aria-label': 'عدم البيع تحت أقل سعر' }); cb.checked = d.never_below_min_price !== false;
    cb.onchange = function () { d.never_below_min_price = cb.checked; setDirty(true); };
    box.appendChild(el('label', {}, [cb, document.createTextNode(' ممنوع البيع تحت أقل سعر')]));
    box.appendChild(el('h3', { text: 'القواعد' }));
    d.rules_ar.forEach(function (t, i) {
      var ta = el('textarea', { rows: 1, 'aria-label': 'قاعدة ' + (i + 1), 'data-r': i }); ta.value = t;
      var rm = el('button', { text: 'حذف', 'aria-label': 'حذف القاعدة ' + (i + 1) });
      rm.onclick = function () { d.rules_ar.splice(i, 1); setDirty(true); renderDiscount(); validate(); };
      box.appendChild(el('div', { 'class': 'rule' }, [ta, rm]));
    });
    var add = el('button', { text: '+ إضافة قاعدة' });
    add.onclick = function () { d.rules_ar.push(''); setDirty(true); renderDiscount(); var t = box.querySelectorAll('textarea'); t[t.length - 1].focus(); };
    box.appendChild(add);
  }

  /* ---------- edits ---------- */
  document.addEventListener('input', onEdit); document.addEventListener('change', onEdit);
  function onEdit(e) {
    var t = e.target;
    if (t.dataset.sec) {
      var row = data[t.dataset.sec][+t.dataset.i], f = t.dataset.f;
      row[f] = t.type === 'checkbox' ? t.checked : t.value;
      setDirty(true);
      if (f === 'pricing_type' && e.type === 'change') { renderTable(t.dataset.sec); }
      validate();
    } else if (t.dataset.d) { data.discount_rules[t.dataset.d] = t.value; setDirty(true); validate(); }
    else if (t.dataset.c) { data[t.dataset.c] = t.value; setDirty(true); validate(); }
    else if (t.dataset.r) { data.discount_rules.rules_ar[+t.dataset.r] = t.value; setDirty(true); }
  }

  /* ---------- validation ---------- */
  function parse(v) {
    if (v == null || String(v).trim() === '') return null;
    var s = String(v).trim().replace(/[٠-٩]/g, function (c) { return c.charCodeAt(0) - 1632; });
    return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }
  function validate() {
    errs = [];
    var seen = {}, kebab = /^[a-z0-9]+(-[a-z0-9]+)*$/;
    ['services', 'addons'].forEach(function (sec) {
      data[sec].forEach(function (row, i) {
        var w = SEC[sec] + ' #' + (i + 1) + ': ';
        function bad(f, m) { errs.push({ sec: sec, i: i, f: f, msg: w + m }); }
        var id = String(row.id || '');
        if (!kebab.test(id)) bad('id', 'المعرّف لازم يكون حروف إنجليزي صغيرة وأرقام وشرطات (kebab-case)');
        else if (seen[id]) bad('id', 'المعرّف "' + id + '" مكرر');
        seen[id] = 1;
        if (!String(row.name_ar || '').trim()) bad('name_ar', 'الاسم مطلوب');
        var p = {};
        NUMF.forEach(function (f) {
          if (row.pricing_type !== 'fixed' && f !== 'duration_days') return;
          p[f] = parse(row[f]);
          if (p[f] !== null && isNaN(p[f])) bad(f, LBL[f] + ' لازم يكون رقم 0 أو أكتر أو فاضي');
        });
        if (row.pricing_type === 'percent') { var pc = parse(row.percent); if (pc === null || isNaN(pc) || pc > 100) bad('percent', 'النسبة لازم تكون رقم من 0 لـ 100'); }
        if (row.pricing_type === 'fixed' && p.listed_price === null) bad('listed_price', 'السعر المعلن مطلوب للخدمة بسعر ثابت');
        if (p.min_price != null && p.listed_price != null && !isNaN(p.min_price) && !isNaN(p.listed_price) && p.min_price > p.listed_price)
          bad('min_price', 'أقل سعر لازم يكون أقل من أو يساوي السعر المعلن');
      });
    });
    var ic = parse(data.internal_cost_per_day);
    if (ic !== null && isNaN(ic)) errs.push({ c: 'internal_cost_per_day', msg: 'تكلفة يوم الشغل لازم تكون رقم 0 أو أكتر أو فاضية' });
    var d = data.discount_rules, a = parse(d.max_discount_pct_without_approval), b = parse(d.max_total_discount_pct);
    function dbad(f, m) { errs.push({ d: f, msg: 'قواعد الخصم: ' + m }); }
    [['max_discount_pct_without_approval', a], ['max_total_discount_pct', b]].forEach(function (x) {
      if (x[1] !== null && (isNaN(x[1]) || x[1] > 100)) dbad(x[0], 'النسبة لازم تكون من 0 لـ 100');
    });
    if (a != null && b != null && a <= 100 && b <= 100 && a > b) dbad('max_discount_pct_without_approval', 'الخصم بدون موافقة لازم يكون أقل من أو يساوي الخصم الإجمالي');
    paint();
  }
  function paint() {
    document.querySelectorAll('.bad').forEach(function (n) { n.classList.remove('bad'); n.removeAttribute('aria-invalid'); });
    errs.forEach(function (e) {
      var n = e.c ? document.querySelector('[data-c="' + e.c + '"]') : e.d ? document.querySelector('[data-d="' + e.d + '"]') : document.querySelector('[data-sec="' + e.sec + '"][data-i="' + e.i + '"][data-f="' + e.f + '"]');
      if (n) { n.classList.add('bad'); n.setAttribute('aria-invalid', 'true'); }
    });
    var box = $('#errors'); box.textContent = ''; box.hidden = !errs.length;
    if (errs.length) {
      box.appendChild(el('strong', { text: 'لازم تصلّح الأخطاء دي قبل الحفظ:' }));
      var ul = el('ul'); errs.forEach(function (e) { ul.appendChild(el('li', { text: e.msg })); }); box.appendChild(ul);
    }
    $('#saveBtn').disabled = errs.length > 0;
  }

  /* ---------- save ---------- */
  $('#saveBtn').onclick = function () {
    validate(); if (errs.length) return;
    var out = JSON.parse(JSON.stringify(data));
    ['services', 'addons'].forEach(function (sec) {
      out[sec].forEach(function (r) {
        NUMF.forEach(function (f) { r[f] = r.pricing_type !== 'fixed' && f !== 'duration_days' ? null : parse(r[f]); });
        if (r.pricing_type === 'percent') r.percent = parse(r.percent);
        r.active = !!r.active;
      });
    });
    out.internal_cost_per_day = parse(out.internal_cost_per_day);
    var d = out.discount_rules;
    d.max_discount_pct_without_approval = parse(d.max_discount_pct_without_approval);
    d.max_total_discount_pct = parse(d.max_total_discount_pct);
    d.rules_ar = d.rules_ar.filter(function (t) { return String(t).trim(); });
    var btn = $('#saveBtn'); btn.disabled = true; $('#saved').textContent = 'جارٍ الحفظ…';
    fetch('/api/pricing', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (!x.ok) {
          var m = (x.j && x.j.errors) || ['فشل الحفظ'];
          errs = m.map(function (s) { return { msg: 'من السيرفر: ' + s }; }); paint(); btn.disabled = false;
          $('#saved').textContent = ''; return;
        }
        var saved = x.j && x.j.services ? x.j : out;
        data = saved; data.discount_rules = data.discount_rules || {}; data.discount_rules.rules_ar = data.discount_rules.rules_ar || [];
        setDirty(false); renderAll();
        $('#saved').textContent = 'تم الحفظ' + (x.j.updated_at ? ' - آخر تحديث: ' + x.j.updated_at : '');
      }).catch(function () { btn.disabled = false; $('#saved').textContent = ''; errs = [{ msg: 'تعذّر الاتصال بالسيرفر' }]; paint(); });
  };

  load(); loadWaiting();
})();
