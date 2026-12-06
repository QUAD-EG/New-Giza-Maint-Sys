/* Shared chat thread (window.OfficeChat) + team chat tab. */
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
  function fmt(at) { var d = at ? new Date(at) : null; return d && !isNaN(d) ? d.toLocaleString('ar-EG') : ''; }

  // mount(container, channel, opts{showSender}) -> {start, stop}
  function mount(box, channel, opts) {
    opts = opts || {};
    var uid = 'ch' + Math.random().toString(36).slice(2, 8);
    box.textContent = '';
    var list = el('div', { 'class': 'chat-list', role: 'log', 'aria-live': 'polite', 'aria-label': 'الرسائل' });
    var err = el('div', { 'class': 'chat-err', role: 'alert' }); err.hidden = true;
    var typing = el('div', { 'class': 'chat-typing', 'aria-live': 'polite' }); typing.hidden = true;
    var form = el('form', { 'class': 'chat-form' });
    var lb = el('label', { 'for': uid }, 'رسالتك');
    var ta = el('textarea', { id: uid, rows: '2', placeholder: 'اكتب رسالتك… (Enter للإرسال، Shift+Enter سطر جديد)' });
    var btn = el('button', { type: 'submit', 'class': 'primary' }, 'إرسال');
    form.append(lb, ta, btn); box.append(list, typing, err, form);
    var timer = null, busy = false, loaded = false, lastKey = '';

    function render(msgs) {
      var key = JSON.stringify(msgs); if (key === lastKey) return; lastKey = key;
      var stick = list.scrollTop + list.clientHeight >= list.scrollHeight - 30 || !loaded;
      list.textContent = '';
      if (!msgs.length) list.appendChild(el('div', { 'class': 'empty' }, 'مفيش رسايل لسه. ابدأ المحادثة.'));
      msgs.forEach(function (m) {
        var own = m.from === 'owner', b = el('div', { 'class': 'msg ' + (own ? 'msg-owner' : 'msg-agent') });
        if (!own || opts.showSender) b.appendChild(el('strong', {}, own ? 'إنت (المدير)' : (titles[m.from] || m.from || 'موظف')));
        b.appendChild(el('div', { 'class': 'msg-text' }, m.text || ''));
        b.appendChild(el('small', {}, fmt(m.at)));
        list.appendChild(b);
      });
      if (stick) list.scrollTop = list.scrollHeight;
      loaded = true;
    }
    function poll() {
      if (!loaded) { list.textContent = ''; list.appendChild(el('div', { 'class': 'empty' }, 'جارٍ تحميل المحادثة…')); }
      fetch('/api/chat/' + encodeURIComponent(channel), { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw 0; return r.json(); })
        .then(function (m) { err.hidden = true; render(Array.isArray(m) ? m : []); status(); })
        .catch(function () {
          if (!loaded) { list.textContent = ''; list.appendChild(el('div', { 'class': 'empty' }, 'تعذّر تحميل المحادثة.')); }
          err.hidden = false; err.textContent = 'مش قادر أوصل للسيرفر. هحاول تاني.';
        });
    }
    function status() {
      fetch('/api/chat/' + encodeURIComponent(channel) + '/status', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (st) {
          if (!st) return;
          var who = titles[st.responder] || st.responder || 'الموظف';
          if (st.typing) { typing.hidden = false; typing.textContent = who + ' بيكتب…'; }
          else if (!st.available) { typing.hidden = false; typing.textContent = 'Claude Code مش متسطّب على الجهاز، فالموظفين مش هيردوا هنا لوحدهم.'; }
          else if (st.error && /401|login|not logged|sign/i.test(st.error)) { typing.hidden = false; typing.textContent = 'Claude مش مسجّل دخول. '; loginBtn(); }
          else if (st.error) { typing.hidden = false; typing.textContent = 'الرد ماوصلش: ' + st.error; }
          else typing.hidden = true;
          clearTimeout(fast); if (st.typing) fast = setTimeout(poll, 1500);
        }).catch(function () {});
    }
    var fast = null;
    function loginBtn() {
      if (typing.querySelector('button')) return;
      var b = document.createElement('button'); b.type = 'button'; b.textContent = 'افتح شباك تسجيل الدخول';
      b.onclick = function () {
        b.disabled = true;
        fetch('/api/claude/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (x) { typing.firstChild.textContent = x.ok ? x.j.note_ar + ' ' : 'تعذّر الفتح: ' + ((x.j.errors || [])[0] || ''); b.disabled = false; })
          .catch(function () { b.disabled = false; });
      };
      typing.appendChild(b);
    }
    function send() {
      var text = ta.value.trim(); if (!text || busy) return;
      busy = true; btn.disabled = true;
      fetch('/api/chat/' + encodeURIComponent(channel), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: text }) })
        .then(function (r) { if (!r.ok) throw 0; ta.value = ''; err.hidden = true; poll(); })
        .catch(function () { err.hidden = false; err.textContent = 'الرسالة ماتبعتتش. جرّب تاني.'; })
        .then(function () { busy = false; btn.disabled = false; });
    }
    form.addEventListener('submit', function (e) { e.preventDefault(); send(); });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
    return {
      start: function () { loaded = false; lastKey = ''; poll(); clearInterval(timer); timer = setInterval(poll, 5000); },
      stop: function () { clearInterval(timer); timer = null; }
    };
  }
  window.OfficeChat = { mount: mount, loadAgents: loadAgents, titles: titles, agents: function () { return agentList; } };

  // team chat tab
  var sec = document.getElementById('tab-chat'), th = null;
  if (!sec) return;
  function sync() {
    if (!sec.hidden && !document.hidden) {
      if (!th) { th = mount(sec.querySelector('#teamChat'), 'team', { showSender: true }); }
      loadAgents().catch(function () {}).then(function () { th.start(); });
    } else if (th) th.stop();
  }
  new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', sync);
})();
