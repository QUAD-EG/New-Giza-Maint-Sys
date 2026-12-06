import { get, post } from './api.js';
import { h, clear } from './ui.js';
import { loginView } from './views/login.js';
import { guardianHome, guardianProgress } from './views/guardian.js';
import { teacherHome, teacherRoster, teacherStudent } from './views/teacher.js';
import { directorReports, directorReport, directorStudents, directorGuardians, directorSetup } from './views/director.js';

const main = document.getElementById('main');
const appbar = document.getElementById('appbar');
const nav = document.getElementById('nav');
const backBtn = document.getElementById('backBtn');
let me = null;
let token = 0;
let flash = null;
let backTo = null;

const HOME = { guardian: '#/g', teacher: '#/t', director: '#/d' };
const NAV = {
  director: [['#/d', 'التقارير'], ['#/d/students', 'الطلاب'], ['#/d/guardians', 'أولياء الأمور'], ['#/d/setup', 'الحلقات والمعلمين']],
  teacher: [], guardian: [],
};
const ROUTES = [
  ['guardian', /^#\/g$/, guardianHome], ['guardian', /^#\/g\/s\/(\d+)$/, guardianProgress],
  ['teacher', /^#\/t$/, teacherHome], ['teacher', /^#\/t\/h\/(\d+)$/, teacherRoster], ['teacher', /^#\/t\/h\/(\d+)\/s\/(\d+)$/, teacherStudent],
  ['director', /^#\/d$/, directorReports], ['director', /^#\/d\/r\/(\d+)(?:\?m=(\d{4}-\d{2}))?$/, directorReport], ['director', /^#\/d\/students$/, directorStudents],
  ['director', /^#\/d\/guardians$/, directorGuardians], ['director', /^#\/d\/setup$/, directorSetup],
];

export const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

function chrome() {
  appbar.hidden = !me;
  if (!me) return;
  document.getElementById('whoName').textContent = me.full_name || '';
  const items = NAV[me.role] || [];
  nav.hidden = items.length === 0;
  clear(nav).append(...items.map(([href, label]) => {
    const cur = location.hash === href || (href === '#/d' && /^#\/d\/r\//.test(location.hash));
    return h('a', { href, 'aria-current': cur ? 'page' : false }, label);
  }));
  backBtn.hidden = !backTo;
}

async function route() {
  const my = ++token;
  const hash = location.hash || '#/';
  backTo = null;
  clear(main);
  if (!me) {
    chrome();
    const as = hash === '#/login/staff' ? 'staff' : 'guardian';
    const msg = flash; flash = null;
    loginView({ main, as, notice: msg, onDone: (u) => { me = u; go(HOME[me.role]); } });
    document.title = 'دخول - متابعة الحلقات';
    return;
  }
  let hit = null;
  for (const [role, re, fn] of ROUTES) {
    const m = re.exec(hash);
    if (m && role === me.role) { hit = { fn, args: m.slice(1) }; break; }
  }
  if (!hit) { go(HOME[me.role]); return; }
  const ctx = { main, me, args: hit.args, alive: () => my === token, back: (to) => { backTo = to; chrome(); }, go };
  chrome();
  document.title = 'متابعة الحلقات';
  try { await hit.fn(ctx); } catch (e) { if (ctx.alive()) { clear(main).append(h('div', { class: 'state', role: 'alert' }, h('p', null, 'حصل خطأ غير متوقع في الشاشة.'))); console.error(e); } }
  if (ctx.alive()) { chrome(); const hd = main.querySelector('h1'); if (hd) { hd.tabIndex = -1; hd.focus({ preventScroll: true }); } window.scrollTo(0, 0); }
}

backBtn.addEventListener('click', () => { if (backTo) go(backTo); });
document.getElementById('logoutBtn').addEventListener('click', async () => {
  try { await post('/api/auth/logout'); } catch { /* session already gone */ }
  me = null; location.hash = '#/login'; route();
});
window.addEventListener('hashchange', route);
window.addEventListener('unauth', () => {
  if (!me) return;
  me = null; flash = 'انتهت الجلسة. سجل دخولك تاني.';
  if (location.hash.startsWith('#/login')) route(); else location.hash = '#/login';
});

(async function boot() {
  try {
    const r = await get('/api/auth/me').catch((e) => { if (e.status === 401) return null; throw e; });
    if (r) me = { role: r.role, full_name: r.full_name, id: r.id };
  } catch { /* network down: show login */ }
  if (!me && !location.hash.startsWith('#/login')) location.hash = '#/login';
  else if (me && (!location.hash || location.hash === '#/' || location.hash.startsWith('#/login'))) location.hash = HOME[me.role];
  route();
})();
