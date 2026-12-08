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

  // Gate buttons: the owner's own click answers the gate (موافق / عدّل / ارفض). Text is set with textContent only.
  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error((j.errors && j.errors[0]) || 'فشل'); return j; }); });
  }
  function gateBlock(id, after) {
    var note = el('input', { type: 'text', 'aria-label': 'ملاحظة أو تعديل للمشروع ' + id, placeholder: 'تعديل (اختياري للموافقة)', 'class': 'pj-note' });
    var out = el('small', { role: 'status' });
    function go(action) {
      var t = note.value.trim();
      if (action === 'edit' && !t) { out.textContent = 'اكتب التعديل الأول'; return; }
      out.textContent = '…';
      post('/api/projects/' + id + '/decision', { action: action, text: t }).then(function () { out.textContent = 'تمام'; if (after) after(); }, function (e) { out.textContent = e.message; });
    }
    var yes = el('button', { type: 'button', text: 'موافق' }), edit = el('button', { type: 'button', text: 'عدّل' }), no = el('button', { type: 'button', text: 'ارفض' });
    yes.onclick = function () { go('approve'); }; edit.onclick = function () { go('edit'); }; no.onclick = function () { go('reject'); };
    return el('div', { 'class': 'pj-cmd' }, [note, yes, edit, no, out]);
  }
  window.officeGate = gateBlock;

  function msg(text, cls) { var m = $('#pjMsg'); m.textContent = ''; m.className = cls || ''; if (text) m.appendChild(document.createTextNode(text)); return m; }

  /* ---------- confirm + send ---------- */
  function ask(body) {
    pending = body; var c = $('#pjConfirm'); c.hidden = false; $('#pjYes').focus();
  }
  function cancel() { pending = null; $('#pjConfirm').hidden = true; }
  function send() {
    var body = pending; cancel(); if (!body) return;
    if (body.kind === 'new') {
      msg('بنسجّل المشروع ونشغّله…');
      post('/api/projects/new', { request: body.request }).then(function (j) {
        msg(j.started ? 'المشروع ' + j.id + ' اتسجل وبدأ يشتغل. التقدم هنا وفي شات الفريق، والموافقات في "في انتظارك".' : 'المشروع ' + j.id + ' اتسجل بس ما بدأش: ' + j.note, j.started ? 'ok' : 'pj-err');
        $('#pjReq').value = ''; loadProjects();
      }, function (e) { msg(e.message, 'pj-err'); });
      return;
    }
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
        if (wait) {
          card.appendChild(el('strong', { 'class': 'pj-need', text: 'محتاج موافقتك' + (p.pending ? ': ' + p.pending.stage : '') }));
          if (p.pending && p.pending.reason) card.appendChild(el('div', { text: p.pending.reason }));
          card.appendChild(p.pending ? gateBlock(p.id, loadProjects) : cmdBlock(p.id));
        }
        if (p.state === 'queued' || p.state === 'failed') {
          var go = el('button', { type: 'button', text: p.state === 'failed' ? 'كمّل من المرحلة اللي وقفت' : 'ابدأ المشروع' });
          go.onclick = function () { go.disabled = true; post('/api/projects/' + p.id + '/start').then(loadProjects, function (e) { go.textContent = e.message; }); };
          card.appendChild(go);
        }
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
