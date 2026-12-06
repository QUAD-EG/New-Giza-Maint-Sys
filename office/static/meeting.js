/* Meeting room tab: voice transcript (Web Speech API) + saved meetings. */
(function () {
  'use strict';
  var sec = document.getElementById('tab-meeting'); if (!sec) return;
  var $ = function (id) { return document.getElementById(id); };
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var agents = [], rec = null, listening = false, base = '', loaded = false;
  var titleEl = $('mtTitle'), tr = $('mtTranscript'), startBtn = $('mtStart'), saveBtn = $('mtSave'), msgEl = $('mtMsg'), att = $('mtAttendees');
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }
  function say(t, bad) { msgEl.textContent = t; msgEl.className = bad ? 'chat-err' : 'ok'; }

  if (!SR) { startBtn.disabled = true; $('mtUnsup').hidden = false; }
  else {
    rec = new SR(); rec.lang = 'ar-EG'; rec.continuous = true; rec.interimResults = true;
    rec.onresult = function (e) {
      var fin = '', interim = '';
      for (var i = 0; i < e.results.length; i++) { var r = e.results[i]; if (r.isFinal) fin += r[0].transcript + ' '; else interim += r[0].transcript; }
      tr.value = base + fin + interim;
      if (!interim) base = tr.value.replace(/\s*$/, ' ');
    };
    rec.onerror = function (e) { say('خطأ في التعرف على الصوت: ' + (e.error === 'not-allowed' ? 'مفيش إذن للميكروفون' : e.error), true); setListen(false); };
    rec.onend = function () { if (listening) { try { rec.start(); } catch (x) { setListen(false); } } };
  }
  function setListen(on) {
    listening = on; startBtn.textContent = on ? 'إيقاف التسجيل' : 'ابدأ التسجيل';
    startBtn.setAttribute('aria-pressed', on ? 'true' : 'false'); startBtn.classList.toggle('danger', on);
  }
  startBtn.onclick = function () {
    if (!rec) return;
    if (listening) { setListen(false); rec.stop(); return; }
    base = tr.value ? tr.value.replace(/\s*$/, ' ') : ''; say('');
    try { rec.start(); setListen(true); } catch (e) { say('مقدرتش أبدأ التسجيل', true); }
  };
  tr.addEventListener('input', function () { base = tr.value; });

  function loadAgents() {
    fetch('/api/agents', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (l) {
      agents = l; att.textContent = '';
      l.forEach(function (a) {
        var lb = el('label', 'mt-att'), cb = el('input'); cb.type = 'checkbox'; cb.value = a.id;
        lb.append(cb, document.createTextNode(' ' + (a.title_ar || a.id))); att.append(lb);
      });
    }).catch(function () { att.textContent = 'تعذّر تحميل الموظفين.'; });
  }
  function loadMeetings() {
    var box = $('mtList');
    if (!loaded) box.textContent = 'جارٍ تحميل الاجتماعات…';
    fetch('/api/meetings', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (l) {
      loaded = true; box.textContent = '';
      if (!Array.isArray(l) || !l.length) { box.append(el('div', 'empty', 'مفيش اجتماعات متسجلة لسه.')); return; }
      l.slice().reverse().forEach(function (m) {
        var d = m.at ? new Date(m.at) : null, names = (m.attendees || []).map(function (id) {
          var a = agents.filter(function (x) { return x.id === id; })[0]; return a ? a.title_ar : id;
        }).join('، ');
        var it = el('div', 'item'); it.append(el('strong', null, m.title || 'بدون عنوان'),
          el('div', null, (d && !isNaN(d) ? d.toLocaleString('ar-EG') : '') + (names ? ' · الحضور: ' + names : '')));
        box.append(it);
      });
    }).catch(function () { if (!loaded) box.textContent = 'تعذّر تحميل الاجتماعات.'; });
  }
  $('mtForm').onsubmit = function (e) {
    e.preventDefault();
    var title = titleEl.value.trim(), text = tr.value.trim();
    if (!title) { say('اكتب عنوان الاجتماع الأول', true); titleEl.focus(); return; }
    if (!text) { say('المحضر فاضي', true); tr.focus(); return; }
    var ids = Array.prototype.map.call(att.querySelectorAll('input:checked'), function (c) { return c.value; });
    saveBtn.disabled = true; say('جارٍ الحفظ…');
    fetch('/api/meetings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: title, attendees: ids, transcript: text }) })
      .then(function (r) { if (!r.ok) throw 0; titleEl.value = ''; tr.value = ''; base = ''; say('تم حفظ الاجتماع'); loadMeetings(); })
      .catch(function () { say('الحفظ فشل. جرّب تاني.', true); })
      .then(function () { saveBtn.disabled = false; });
  };
  new MutationObserver(function () {
    if (sec.hidden) { if (listening) { setListen(false); rec.stop(); } return; }
    if (!agents.length) loadAgents();
    loadMeetings();
  }).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
})();
