/* Org chart tab: pure CSS tree built from /api/agents. */
(function () {
  'use strict';
  var sec = document.getElementById('tab-org'); if (!sec) return;
  var DEPTS = [
    ['المبيعات والاستقبال', ['intake', 'finance', 'sales', 'account-manager']],
    ['الإدارة', ['requirements']],
    ['التصميم والمعمارية', ['uiux', 'architecture']],
    ['الهندسة', ['database', 'backend', 'frontend']],
    ['الجودة والتشغيل', ['review', 'qa', 'devops', 'monitoring']]
  ];
  var ST = { idle: ['خامل', '#9ca3af'], in_progress: ['شغال', '#3b82f6'], done: ['خلّص', '#22c55e'], failed: ['فشل', '#ef4444'], needs_approval: ['محتاج موافقتك', '#f59e0b'] };
  var data = {}, loading = false, loaded = false;
  function el(t, c, txt) { var e = document.createElement(t); if (c) e.className = c; if (txt != null) e.textContent = txt; return e; }

  function card(id) {
    var a = data[id] || {}, s = ST[a.status] || (a.status ? ['حالة أخرى', '#a78bfa'] : ST.idle);
    var b = el('button', 'org-card'); b.type = 'button';
    b.setAttribute('aria-label', (a.title_ar || id) + ' - ' + s[0] + ' - افتح في المكتب 3D');
    var dot = el('i', 'org-dot'); dot.style.background = s[1]; dot.title = s[0];
    var t = el('span', 'org-t'); t.append(el('strong', null, a.title_ar || id), el('small', null, id + ' · ' + s[0]));
    b.append(dot, t);
    b.onclick = function () {
      document.querySelector('[data-tab="office3d"]').click();
      if (window.office3dOpen) window.office3dOpen(id);
    };
    return b;
  }
  function render() {
    sec.textContent = '';
    var tree = el('div', 'org-tree');
    tree.append(el('div', 'org-owner', 'المالك (إنت)'), el('div', 'org-vline'));
    var pm = el('div', 'org-pm'); pm.append(card('orchestrator'), el('div', 'org-vline'));
    tree.append(pm);
    var deps = el('div', 'org-deps');
    DEPTS.forEach(function (d) {
      var col = el('div', 'org-dept'); col.append(el('h3', null, d[0]));
      d[1].forEach(function (id) { col.append(card(id)); });
      deps.append(col);
    });
    tree.append(deps); sec.append(tree);
  }
  function msg(text, retry) {
    sec.textContent = ''; var d = el('div', 'empty', text);
    if (retry) { var b = el('button', null, 'حاول تاني'); b.type = 'button'; b.onclick = load; d.append(' ', b); }
    sec.append(d); sec.setAttribute('aria-busy', retry ? 'false' : 'true');
  }
  function load() {
    if (loading) return; loading = true;
    if (!loaded) msg('جارٍ تحميل الهيكل…');
    fetch('/api/agents', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw 0; return r.json(); }).then(function (l) {
      if (!Array.isArray(l) || !l.length) { if (!loaded) msg('مفيش موظفين لسه.'); return; }
      data = {}; l.forEach(function (a) { data[a.id] = a; }); loaded = true; sec.setAttribute('aria-busy', 'false'); render();
    }).catch(function () { if (!loaded) msg('حصلت مشكلة وإحنا بنحمّل الهيكل.', true); })
      .then(function () { loading = false; });
  }
  new MutationObserver(function () { if (!sec.hidden) load(); }).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
})();
