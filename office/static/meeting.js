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
        it.tabIndex = 0; it.setAttribute('role', 'button'); it.style.cursor = 'pointer';
        it.onclick = function () { openMeeting(m.id); };
        it.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openMeeting(m.id); } };
        box.append(it);
      });
    }).catch(function () { if (!loaded) box.textContent = 'تعذّر تحميل الاجتماعات.'; });
  }
  // ---- meeting details + voice playback ----
  var synth = window.speechSynthesis, detail = el('div', 'item'), cur = null, lines = [], idx = 0, state = 'stop', playTok = 0;
  detail.id = 'mtDetail'; detail.hidden = true; detail.setAttribute('aria-live', 'polite');
  $('mtList').parentNode.insertBefore(detail, $('mtList'));
  function titleOf(id) {
    if (id === 'owner') return 'صاحب الشركة';
    var a = agents.filter(function (x) { return x.id === id; })[0]; return a ? (a.title_ar || id) : id;
  }
  function hash(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  function parse(t) {
    return String(t || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
      var m = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(l); return m ? { id: m[1], text: m[2] } : { id: null, text: l };
    }).filter(function (x) { return x.text; });
  }
  function arVoices() {
    var v = synth ? synth.getVoices() : [];
    var eg = v.filter(function (x) { return /^ar[-_]EG/i.test(x.lang); }), any = v.filter(function (x) { return /^ar/i.test(x.lang); });
    return eg.length ? eg.concat(any.filter(function (x) { return eg.indexOf(x) < 0; })) : any;
  }
  // Egyptian voices: Edge has Microsoft Shakir (male) and Salma (female) ar-EG online voices
  var MALE = /shakir|hamed|naayf|male|رجل/i, FEMALE = /salma|hoda|zariyah|female|امرأة/i;
  function pickVoice(voices, g) {
    if (!voices.length) return null;
    var eg = voices.filter(function (x) { return /^ar[-_]EG/i.test(x.lang); }), pool = eg.length ? eg : voices;
    var re = g === 'f' ? FEMALE : MALE, hit = pool.filter(function (x) { return re.test(x.name); });
    return hit[0] || pool[g === 'f' ? pool.length - 1 : 0];
  }
  function openMeeting(id) {
    detail.hidden = false; detail.textContent = 'جارٍ تحميل الاجتماع…'; stopPlay();
    (agents.length ? Promise.resolve() : fetch('/api/agents').then(function (r) { return r.json(); }).then(function (l) { agents = l; }).catch(function () {}))
      .then(function () { return fetch('/api/meetings/' + encodeURIComponent(id), { cache: 'no-store' }); })
      .then(function (r) { if (!r.ok) throw 0; return r.json(); })
      .then(function (m) { cur = m; renderDetail(m); })
      .catch(function () { detail.textContent = 'تعذّر تحميل تفاصيل الاجتماع.'; });
  }
  function renderDetail(m) {
    detail.textContent = ''; var d = m.at ? new Date(m.at) : null;
    var head = el('div'); head.append(el('strong', null, m.title || 'بدون عنوان'));
    var close = el('button', null, 'إغلاق'); close.type = 'button'; close.style.marginInlineStart = '12px';
    close.onclick = function () { stopPlay(); detail.hidden = true; }; head.append(close);
    detail.append(head, el('div', null, (d && !isNaN(d) ? d.toLocaleString('ar-EG') : '') + ' · الحضور: ' + ((m.attendees || []).map(titleOf).join('، ') || '—')));
    var bar = el('div'); bar.style.margin = '8px 0';
    var play = el('button', null, '▶ اسمع الاجتماع'), pause = el('button', null, '⏸ إيقاف مؤقت'), stop = el('button', null, '⏹ إيقاف');
    [play, pause, stop].forEach(function (b) { b.type = 'button'; b.style.marginInlineEnd = '6px'; bar.append(b); });
    pause.disabled = stop.disabled = true;
    var note = el('div', 'chat-err'); note.hidden = true; bar.append(note);
    detail.append(bar);
    lines = parse(m.transcript); var box = el('div'); box.setAttribute('role', 'log');
    if (!lines.length) box.append(el('div', 'empty', 'المحضر فاضي.'));
    lines.forEach(function (ln, i) {
      var row = el('div'); row.style.cssText = 'padding:4px 8px;margin:3px 0;border-radius:8px;border:1px solid transparent';
      var who = ln.id ? titleOf(ln.id) : '';
      if (who) { var s = el('strong', null, who + ': '); row.append(s); } row.append(document.createTextNode(ln.text));
      ln.row = row; box.append(row);
    });
    detail.append(box);
    function lst(title, arr, fmt) {
      if (!Array.isArray(arr) || !arr.length) return;
      detail.append(el('h4', null, title)); var ul = el('ul'); arr.forEach(function (x) { ul.append(el('li', null, fmt(x))); }); detail.append(ul);
    }
    lst('القرارات', m.decisions, function (x) { return String(x); });
    lst('المهام', m.actions, function (x) { return titleOf(x.agent) + ': ' + x.task; });
    detail._ui = { play: play, pause: pause, stop: stop, note: note };
    play.onclick = startPlay;
    pause.onclick = function () {
      if (state === 'play') { synth.pause(); state = 'pause'; pause.textContent = '▶ كمّل'; }
      else if (state === 'pause') { synth.resume(); state = 'play'; pause.textContent = '⏸ إيقاف مؤقت'; }
    };
    stop.onclick = stopPlay;
  }
  function mark(i) {
    lines.forEach(function (l, k) { if (l.row) { l.row.style.background = k === i ? '#fef3c7' : ''; l.row.style.borderColor = k === i ? '#f59e0b' : 'transparent'; } });
    if (lines[i] && lines[i].row && lines[i].row.scrollIntoView) lines[i].row.scrollIntoView({ block: 'nearest' });
  }
  function ui(on) {
    var u = detail._ui; if (!u) return; u.play.disabled = on; u.pause.disabled = u.stop.disabled = !on; u.pause.textContent = '⏸ إيقاف مؤقت';
  }
  function stopPlay() {
    var was = state !== 'stop'; state = 'stop'; playTok++;
    if (synth) synth.cancel(); mark(-1); ui(false);
    if (was && window.office3dEndMeeting) { try { window.office3dEndMeeting(); } catch (e) {} }
  }
  function startPlay() {
    var u = detail._ui; if (!cur || !lines.length) return;
    if (!synth || !window.SpeechSynthesisUtterance) { u.note.hidden = false; u.note.textContent = 'المتصفح ده مش بيدعم القراءة بالصوت.'; return; }
    var voices = arVoices(); var hasEG = voices.some(function (x) { return /^ar[-_]EG/i.test(x.lang); }); u.note.hidden = hasEG;
    if (voices.length && !hasEG) u.note.textContent = 'للصوت المصري (شاكر وسلمى) افتح المكتب من متصفح Microsoft Edge.';
    if (!voices.length) u.note.textContent = 'مفيش صوت عربي على الجهاز. افتح المكتب من Microsoft Edge عشان الصوت المصري (شاكر وسلمى).';
    synth.cancel(); var tok = ++playTok; state = 'play'; idx = 0; ui(true);
    if (window.office3dMeeting) { try { window.office3dMeeting(cur.attendees || []); } catch (e) {} }
    function next() {
      if (tok !== playTok) return;
      if (idx >= lines.length) { stopPlay(); return; }
      var ln = lines[idx], i = idx++; mark(i);
      if (ln.id && window.office3dMeetingSpeak) { try { window.office3dMeetingSpeak(ln.id); } catch (e) {} }
      var h = hash(ln.id || 'x'), ut = new SpeechSynthesisUtterance(ln.text);
      var g = (window.office3dGender && window.office3dGender(ln.id)) || (h % 2 ? 'f' : 'm'), v = pickVoice(voices, g);
      ut.lang = 'ar-EG'; if (v) { ut.voice = v; ut.lang = v.lang; }
      ut.pitch = 0.9 + (h % 5) * 0.06; ut.rate = 0.95 + ((h >> 3) % 3) * 0.05;
      ut.onend = next; ut.onerror = function () { setTimeout(next, 0); };
      synth.speak(ut);
    }
    // wait one tick so cancel() settles before speaking
    setTimeout(next, 80);
  }
  if (synth && synth.addEventListener) synth.addEventListener('voiceschanged', function () {});

  $('mtForm').onsubmit = function (e) {
    e.preventDefault();
    var title = titleEl.value.trim(), text = tr.value.trim();
    if (!title) { say('اكتب عنوان الاجتماع الأول', true); titleEl.focus(); return; }
    if (!text) { say('المحضر فاضي', true); tr.focus(); return; }
    text = text.split(/\r?\n/).map(function (l) {
      l = l.trim(); if (!l) return '';
      return /^[A-Za-z][\w-]*\s*:/.test(l) ? l : 'owner: ' + l;
    }).filter(Boolean).join('\n');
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
