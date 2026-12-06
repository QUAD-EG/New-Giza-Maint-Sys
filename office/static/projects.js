(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var agents = [], timer = null, pending = null;
  var STATE = { waiting_approval: 'مستني موافقتك', needs_approval: 'مستني موافقتك', running: 'شغّال', in_progress: 'شغّال', done: 'خلصان', failed: 'فشل', new: 'جديد', pending: 'جديد' };
  var STG = { done: 'خلصان', in_progress: 'شغّال', running: 'شغّال', needs_approval: 'محتاج موافقة', failed: 'فشل', skipped: 'اتخطّى' };
  var COL = { done: 'st-done', in_progress: 'st-run', running: 'st-run', needs_approval: 'st-wait', failed: 'st-fail', skipped: 'st-skip' };

  function el(t, a, kids) {
    var e = document.createElement(t);
    for (var k in (a || {})) { if (k === 'text') e.textContent = a[k]; else e.setAttribute(k, a[k]); }
    (kids || []).forEach(function (c) { e.appendChild(c); });
    return e;
  }
  function copyBtn(text, label) {
    var b = el('button', { type: 'button', text: 'نسخ', 'aria-label': label || 'نسخ الأمر' });
    b.onclick = function () {
      var done = function () { b.textContent = 'اتنسخ ✓'; setTimeout(function () { b.textContent = 'نسخ'; }, 1500); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, function () { fallback(); });
      else fallback();
      function fallback() {
        var t = el('textarea', { 'aria-hidden': 'true' }); t.value = text; document.body.appendChild(t); t.select();
        try { document.execCommand('copy'); done(); } catch (e) { b.textContent = 'انسخ يدوي'; }
        document.body.removeChild(t);
      }
    };
    return b;
  }
  function cmdBlock(id) {
    var cmd = '/company resume ' + id + ' <ردك>';
    return el('div', { 'class': 'pj-cmd' }, [
      el('code', { dir: 'ltr', text: cmd }), copyBtn(cmd, 'نسخ أمر الموافقة للمشروع ' + id),
      el('small', { text: 'الموافقة لازم تكتبها إنت بنفسك في Claude Code' })]);
  }
  window.officeResumeCmd = cmdBlock;

  function msg(text, cls) { var m = $('#pjMsg'); m.textContent = ''; m.className = cls || ''; if (text) m.appendChild(document.createTextNode(text)); return m; }

  /* ---------- confirm + send ---------- */
  function ask(body) {
    pending = body; var c = $('#pjConfirm'); c.hidden = false; $('#pjYes').focus();
  }
  function cancel() { pending = null; $('#pjConfirm').hidden = true; }
  function send() {
    var body = pending; cancel(); if (!body) return;
    var cmd = body.kind === 'new' ? '/company "' + body.request.replace(/"/g, '\u201d').replace(/\s*\n\s*/g, ' ') + '"'
      : body.kind === 'daily' ? '/company daily' : '/company report ' + body.month;
    var m = msg('افتح Claude Code في فولدر الشركة والصق الأمر ده. إنت اللي بتشغّله وبتوافق على كل خطوة:', 'ok');
    m.appendChild(el('div', {}, [el('code', { dir: 'ltr', text: cmd }), copyBtn(cmd, 'نسخ أمر التشغيل')]));
    m.appendChild(el('small', { text: 'المكتب بيتابع شغل الموظفين أول بأول هنا وفي المكتب 3D.' }));
  }
  $('#pjYes').onclick = send; $('#pjNo').onclick = cancel;
  $('#pjNewForm').onsubmit = function (e) {
    e.preventDefault(); var v = $('#pjReq').value.trim();
    if (!v) { msg('اكتب طلب العميل الأول', 'pj-err'); $('#pjReq').focus(); return; }
    ask({ kind: 'new', request: v });
  };
  $('#pjDaily').onclick = function () { ask({ kind: 'daily' }); };
  $('#pjReport').onclick = function () { var m = $('#pjMonth').value; if (!/^\d{4}-\d{2}$/.test(m)) { msg('اختار الشهر', 'pj-err'); return; } ask({ kind: 'report', month: m }); };
  (function () { var d = new Date(); $('#pjMonth').value = d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2); })();

  /* ---------- projects ---------- */
  function strip(p) {
    var ul = el('ul', { 'class': 'pj-strip', 'aria-label': 'مراحل المشروع' }), st = p.stages || {};
    agents.forEach(function (a) {
      var s = st[a.id], name = a.title_ar || a.id;
      ul.appendChild(el('li', { 'class': COL[s] || 'st-none', title: name + ': ' + (STG[s] || 'لسه'), 'aria-label': name + ': ' + (STG[s] || 'لسه') }));
    });
    return ul;
  }
  function loadProjects() {
    var box = $('#pjList');
    fetch('/api/projects').then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (list) {
      box.textContent = '';
      if (!list.length) { box.appendChild(el('div', { 'class': 'empty', text: 'مفيش مشاريع لسه. ابعت طلب عميل جديد.' })); return; }
      list.forEach(function (p) {
        var wait = p.state === 'waiting_approval' || p.state === 'needs_approval';
        var card = el('article', { 'class': 'pj-card', 'aria-label': 'مشروع ' + p.id }, [
          el('div', { 'class': 'row' }, [el('strong', { text: p.id + (p.title ? ' - ' + p.title : '') }),
            el('span', { 'class': 'pj-state' + (wait ? ' st-wait' : ''), text: STATE[p.state] || p.state || '-' })]),
          el('div', { 'class': 'pj-cur', text: 'المرحلة الحالية: ' + (nameOf(p.current_stage) || '-') }), strip(p)]);
        if (wait) { card.appendChild(el('strong', { 'class': 'pj-need', text: 'محتاج موافقتك' })); card.appendChild(cmdBlock(p.id)); }
        box.appendChild(card);
      });
    }).catch(function () {
      box.textContent = ''; var b = el('button', { text: 'إعادة المحاولة' }); b.onclick = loadProjects;
      box.appendChild(el('div', { 'class': 'empty', role: 'alert', text: 'تعذّر تحميل المشاريع. ' }, [b]));
    });
  }
  function nameOf(id) { for (var i = 0; i < agents.length; i++) if (agents[i].id === id) return agents[i].title_ar || id; return id; }

  /* ---------- polling ---------- */
  function visible() { return !$('#tab-projects').hidden && !document.hidden; }
  function tick() { if (visible()) loadProjects(); }
  function loadAgents() {
    return fetch('/api/agents').then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (a) { agents = Array.isArray(a) ? a : (a.agents || []); }).catch(function () { agents = []; });
  }
  document.querySelector('[data-tab="projects"]').addEventListener('click', function () {
    (agents.length ? Promise.resolve() : loadAgents()).then(function () { tick(); });
    if (!timer) timer = setInterval(tick, 5000);
  });
  document.addEventListener('visibilitychange', function () { if (visible()) tick(); });
})();
