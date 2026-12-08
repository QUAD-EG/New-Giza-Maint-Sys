/* Shared messenger-style chat thread (window.OfficeChat) + team chat tab + manager chat tab. */
(function () {
  'use strict';
  var titles = {}, agentList = [];
  function el(t, a, txt) {
    var e = document.createElement(t);
    for (var k in (a || {})) e.setAttribute(k, a[k]);
    if (txt != null) e.textContent = txt;
    return e;
  }
  function loadAgents() {
    return fetch('/api/agents', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (l) { agentList = l; l.forEach(function (a) { titles[a.id] = a.title_ar || a.id; }); return l; });
  }
  function fmt(at) { var d = at ? new Date(at) : null; return d && !isNaN(d) ? d.toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit' }) : ''; }
  function hue(s) { var h = 0; s = String(s || ''); for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h % 360; }
  function nameOf(id) { return id === 'owner' ? 'أنت' : (titles[id] || id || 'موظف'); }
  function avatar(id) {
    var n = nameOf(id), a = el('span', { 'class': 'av', 'aria-hidden': 'true' }, id === 'owner' ? 'أ' : n.replace(/^ال/, '').charAt(0));
    a.style.background = id === 'owner' ? '#1d4ed8' : 'hsl(' + hue(id) + ',55%,42%)';
    return a;
  }

  // mount(container, channel, opts{showSender, typingName, onMessages, readOnly}) -> {start, stop, setReadOnly}
  function mount(box, channel, opts) {
    opts = opts || {};
    var uid = 'ch' + Math.random().toString(36).slice(2, 8);
    box.textContent = '';
    var list = el('div', { 'class': 'chat-list', role: 'log', 'aria-live': 'polite', 'aria-label': 'الرسائل' });
    var err = el('div', { 'class': 'chat-err', role: 'alert' }); err.hidden = true;
    var typing = el('div', { 'class': 'chat-typing', 'aria-live': 'polite' }); typing.hidden = true;
    var form = el('form', { 'class': 'chat-form' });
    var lb = el('label', { 'for': uid, 'class': 'sr-only' }, 'رسالتك');
    var ta = el('textarea', { id: uid, rows: '2', placeholder: 'اكتب أو اتكلم… (Enter للإرسال، Shift+Enter سطر جديد)' });
    var mic = el('button', { type: 'button', 'class': 'mic', 'aria-pressed': 'false', title: 'اتكلم بدل ما تكتب' }, '🎤 اتكلم');
    var btn = el('button', { type: 'submit', 'class': 'primary' }, 'إرسال');
    var row = el('div', { 'class': 'chat-row' }); row.append(ta, mic, btn);
    var vnote = el('div', { 'class': 'chat-err', role: 'status' }); vnote.hidden = true;
    form.append(lb, row, vnote); box.append(list, typing, err, form);
    var voice = window.OfficeVoice ? window.OfficeVoice.attach(ta, mic, vnote) : null;
    var timer = null, busy = false, loaded = false, lastKey = '', fast = null, polling = false, active = true;

    function render(msgs) {
      var key = JSON.stringify(msgs); if (key === lastKey) return; lastKey = key;
      var stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 30 || !loaded;
      list.textContent = '';
      if (!msgs.length) list.appendChild(el('div', { 'class': 'empty' }, 'مفيش رسايل لسه. ابدأ المحادثة.'));
      var prev = null;
      msgs.forEach(function (m) {
        if (m.from === 'system') { list.appendChild(el('div', { 'class': 'msg-sys' }, m.text || '')); prev = null; return; }
        var own = m.from === 'owner', grouped = prev === m.from;
        var wrap = el('div', { 'class': 'msg-row ' + (own ? 'mine' : 'theirs') + (grouped ? ' grouped' : '') });
        var b = el('div', { 'class': 'msg ' + (own ? 'msg-owner' : 'msg-agent') });
        if (!own && !grouped && opts.showSender !== false) b.appendChild(el('strong', {}, nameOf(m.from)));
        b.appendChild(el('div', { 'class': 'msg-text' }, m.text || ''));
        b.appendChild(el('small', {}, fmt(m.at)));
        wrap.append(grouped ? el('span', { 'class': 'av av-gap', 'aria-hidden': 'true' }) : avatar(m.from), b);
        list.appendChild(wrap); prev = m.from;
      });
      if (stick) list.scrollTop = list.scrollHeight;
      loaded = true;
      if (opts.onMessages) opts.onMessages(msgs);
    }
    function poll() {
      if (polling || !active) return;
      polling = true;
      if (!loaded) { list.textContent = ''; list.appendChild(el('div', { 'class': 'empty' }, 'جارٍ تحميل المحادثة…')); }
      fetch('/api/chat/' + encodeURIComponent(channel), { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw 0; return r.json(); })
        .then(function (m) { if (!active) return; err.hidden = true; render(Array.isArray(m) ? m : []); status(); })
        .catch(function () {
          if (!loaded) { list.textContent = ''; list.appendChild(el('div', { 'class': 'empty' }, 'تعذّر تحميل المحادثة.')); }
          err.hidden = false; err.textContent = 'مش قادر أوصل للسيرفر. هحاول تاني.';
        })
        .then(function () { polling = false; });
    }
    function status() {
      fetch('/api/chat/' + encodeURIComponent(channel) + '/status', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (st) {
          if (!st || !active) return;
          var who = opts.typingName || titles[st.responder] || st.responder || 'الموظف';
          typing.textContent = '';
          if (st.typing) { typing.hidden = false; typing.append(el('span', { 'class': 'dots', 'aria-hidden': 'true' }, '●●●'), document.createTextNode(' ' + who + ' بيكتب…')); }
          else if (!st.available) { typing.hidden = false; typing.textContent = 'Claude Code مش متسطّب على الجهاز، فالموظفين مش هيردوا هنا لوحدهم.'; }
          else if (st.error && /401|login|not logged|sign/i.test(st.error)) { typing.hidden = false; typing.textContent = 'Claude مش مسجّل. '; loginBtn(); }
          else if (st.error) { typing.hidden = false; typing.textContent = 'الرد ماوصلش: ' + st.error; }
          else typing.hidden = true;
          clearTimeout(fast); if (st.typing) fast = setTimeout(poll, 1500);
        }).catch(function () {});
    }
    function loginBtn() {
      if (typing.querySelector('button')) return;
      var b = document.createElement('button'); b.type = 'button'; b.textContent = 'تسجيل الدخول';
      b.onclick = function () { if (window.QuadAuth) window.QuadAuth.open(); };
      typing.appendChild(b);
    }
    function send() {
      var text = ta.value.trim(); if (!text || busy) return;
      if (voice && voice.active()) voice.stop();
      busy = true; btn.disabled = true;
      fetch('/api/chat/' + encodeURIComponent(channel), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text }) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw (j.errors || [])[0] || 0; }); })
        .then(function () { ta.value = ''; err.hidden = true; poll(); })
        .catch(function (e) { err.hidden = false; err.textContent = typeof e === 'string' ? e : 'الرسالة ماتبعتتش. جرّب تاني.'; })
        .then(function () { busy = false; btn.disabled = false; });
    }
    form.addEventListener('submit', function (e) { e.preventDefault(); send(); });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
    function setReadOnly(on) { form.hidden = on; if (on && voice) voice.stop(); }
    if (opts.readOnly) setReadOnly(true);
    return {
      start: function () { active = true; loaded = false; lastKey = ''; poll(); clearInterval(timer); timer = setInterval(poll, 5000); },
      stop: function () { active = false; clearTimeout(fast); fast = null; clearInterval(timer); timer = null; if (voice) voice.stop(); },
      setReadOnly: setReadOnly
    };
  }
  window.OfficeChat = { mount: mount, loadAgents: loadAgents, titles: titles, nameOf: nameOf, agents: function () { return agentList; } };

  function tabSync(sec, onShow, onHide) {
    if (!sec) return;
    function sync() { if (!sec.hidden && !document.hidden) onShow(); else onHide(); }
    new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
    document.addEventListener('visibilitychange', sync);
  }

  // team chat tab
  var tsec = document.getElementById('tab-chat'), th = null;
  tabSync(tsec, function () {
    if (!th) th = mount(tsec.querySelector('#teamChat'), 'team');
    loadAgents().catch(function () {}).then(function () { th.start(); });
  }, function () { if (th) th.stop(); });

  // manager chat tab: the single control point (natural language, the manager runs the actions)
  var msec = document.getElementById('tab-manager'), mh = null, ttimer = null;
  var STATUS = { open: 'لسه', doing: 'شغالين', done: 'خلصت' };
  function loadTasks() {
    var box = document.getElementById('mgrTasks'); if (!box) return;
    fetch('/api/manager/tasks', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (l) {
      box.textContent = '';
      var open = l.filter(function (t) { return t.status !== 'done'; }).slice(-30).reverse();
      if (!open.length) { box.append(el('div', { 'class': 'empty' }, 'مفيش مهام مفتوحة. اطلب من المدير يوزّع الشغل.')); return; }
      open.forEach(function (t) {
        var it = el('div', { 'class': 'task' });
        it.append(el('strong', {}, nameOf(t.owner)), el('span', {}, ' ' + t.task + (t.project ? ' · ' + t.project : '') + (t.due ? ' · ' + t.due : '')));
        var sel = el('select', { 'aria-label': 'حالة المهمة' });
        Object.keys(STATUS).forEach(function (k) { var o = el('option', { value: k }, STATUS[k]); if (k === t.status) o.selected = true; sel.append(o); });
        sel.onchange = function () {
          fetch('/api/manager/tasks/' + encodeURIComponent(t.id), { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status: sel.value }) })
            .then(loadTasks, loadTasks);
        };
        it.append(sel);
        var x = el('button', { 'class': 'task-del', type: 'button', title: 'حذف' }, '✕');
        x.onclick = function () {
          if (x.textContent === '✕') { x.textContent = 'تأكيد الحذف؟'; setTimeout(function () { x.textContent = '✕'; }, 3000); return; }
          fetch('/api/manager/tasks/' + encodeURIComponent(t.id), { method: 'DELETE' }).then(loadTasks, loadTasks);
        };
        it.append(x); box.append(it);
      });
    }).catch(function () { box.textContent = 'تعذّر تحميل المهام.'; });
  }
  tabSync(msec, function () {
    if (!mh) mh = mount(msec.querySelector('#mgrChat'), 'manager', { typingName: 'المدير', showSender: false, onMessages: loadTasks });
    loadAgents().catch(function () {}).then(function () { mh.start(); loadTasks(); });
    clearInterval(ttimer); ttimer = setInterval(loadTasks, 10000);
  }, function () { if (mh) mh.stop(); clearInterval(ttimer); });
})();
