/* Voice input (window.OfficeVoice.attach): Web Speech API, ar-EG, with real error messages.
   attach(textarea, button, noteEl) -> { start, stop, active } */
(function () {
  'use strict';
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var FATAL = {
    'not-allowed': 'الميكروفون مش مسموح. اضغط على أيقونة القفل جنب العنوان واسمح بالميكروفون، أو من إعدادات Windows > الخصوصية > الميكروفون.',
    'service-not-allowed': 'خدمة التعرف على الصوت مقفولة في المتصفح ده. جرّب Microsoft Edge أو Chrome.',
    'audio-capture': 'مفيش ميكروفون متوصّل أو متاح. وصّل ميكروفون واختاره في إعدادات Windows.',
    'network': 'التعرف على الصوت محتاج اتصال بالنت. اتأكد من الشبكة وجرّب تاني.',
    'language-not-supported': 'اللغة العربية (مصر) مش مدعومة في المتصفح ده.'
  };

  // Asks for the microphone first so a denied/missing mic gives a clear message instead of silence.
  function preflight() {
    if (!window.isSecureContext) return Promise.resolve('الميكروفون محتاج 127.0.0.1 أو https. افتح المكتب من العنوان المحلي أو من رابط https.');
    var md = navigator.mediaDevices;
    if (!md || !md.getUserMedia) return Promise.resolve(null);
    return md.getUserMedia({ audio: true }).then(function (s) {
      s.getTracks().forEach(function (t) { t.stop(); });
      return null;
    }).catch(function (e) {
      var n = e && e.name;
      if (n === 'NotFoundError' || n === 'DevicesNotFoundError') return FATAL['audio-capture'];
      if (n === 'NotReadableError') return 'الميكروفون مشغول بتطبيق تاني. اقفل التطبيق التاني وجرّب.';
      return FATAL['not-allowed'];
    });
  }

  function attach(ta, btn, note) {
    var want = false, rec = null, base = '', retry = 0, label = btn.textContent;
    if (!note) { note = document.createElement('span'); note.className = 'chat-err'; btn.parentNode.insertBefore(note, btn.nextSibling); }
    function say(t) { note.textContent = t || ''; note.hidden = !t; }
    function ui(on) {
      btn.setAttribute('aria-pressed', on ? 'true' : 'false'); btn.classList.toggle('rec', on);
      btn.textContent = on ? '⏹ وقّف' : label;
    }
    function fail(msg) { want = false; if (rec) { try { rec.abort(); } catch (e) { /* ignore */ } rec = null; } ui(false); say(msg); }
    if (!window.isSecureContext) {
      // Plain HTTP over the LAN (e.g. http://192.168.x.x:8765) hides the microphone API entirely.
      btn.disabled = true; say('الميكروفون مش شغال هنا لأن الصفحة مفتوحة على HTTP عادي من الشبكة. افتح المكتب من 127.0.0.1 على نفس الجهاز، أو من رابط https.');
      return { start: function () {}, stop: function () {}, active: function () { return false; } };
    }
    if (!SR) {
      btn.disabled = true; say('المتصفح ده مش بيدعم التعرف على الصوت. افتح المكتب من Microsoft Edge أو Chrome.');
      return { start: function () {}, stop: function () {}, active: function () { return false; } };
    }
    function run() {
      var r = new SR(), got = false; rec = r;
      r.lang = 'ar-EG'; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
      var guard = setTimeout(function () { if (!got && rec === r) fail('الميكروفون ما استجابش. اتأكد إنه مسموح ومش مقفول.'); }, 8000);
      r.onstart = function () { got = true; clearTimeout(guard); retry = 0; ui(true); say(''); };
      r.onresult = function (e) {
        var fin = '', interim = '';
        for (var i = 0; i < e.results.length; i++) { var x = e.results[i]; if (x.isFinal) fin += x[0].transcript + ' '; else interim += x[0].transcript; }
        ta.value = base + fin + interim;
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      };
      r.onerror = function (e) {
        if (rec !== r) return;
        if (FATAL[e.error]) { clearTimeout(guard); fail(FATAL[e.error]); }
        // no-speech / aborted: harmless, onend restarts while the user still wants to talk
      };
      r.onend = function () {
        clearTimeout(guard);
        if (rec !== r) return;
        rec = null;
        if (!want) { ui(false); return; }
        base = ta.value ? ta.value.replace(/\s*$/, ' ') : '';
        if (++retry > 6) { fail('الصوت بيقف لوحده. اضغط على الميكروفون تاني.'); return; }
        setTimeout(function () { if (want && !rec) run(); }, 250);
      };
      try { r.start(); } catch (err) { fail('مقدرتش أشغّل الميكروفون: ' + (err && err.message || err)); }
    }
    function start() {
      if (want) return;
      want = true; say('بطلب إذن الميكروفون…'); btn.disabled = true;
      preflight().then(function (msg) {
        btn.disabled = false;
        if (!want) return;
        if (msg) { fail(msg); return; }
        base = ta.value ? ta.value.replace(/\s*$/, ' ') : ''; retry = 0; say('');
        run();
      });
    }
    function stop() {
      want = false;
      if (rec) { try { rec.stop(); } catch (e) { /* ignore */ } }
      ui(false); say('');
    }
    btn.addEventListener('click', function () { if (want) stop(); else start(); });
    return { start: start, stop: stop, active: function () { return want; } };
  }
  window.OfficeVoice = { attach: attach, supported: Boolean(SR) };
})();
