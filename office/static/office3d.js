import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';
import { ST, stKey, DEPTS, LAYOUT, TUNE, CAMERA, LIGHT, homeSpot, PIPELINE } from './office-config.js';
import { buildWorld } from './office-world.js';
import { loadAssets, Person } from './office-people.js';
import { Brain } from './office-brain.js';

const $ = (id) => document.getElementById(id);
const sec = $('tab-office3d'), wrap = $('o3Wrap'), stateEl = $('o3State'), panel = $('o3Panel'), viewBtn = $('o3View');
const V3 = (a) => new THREE.Vector3(...a);
const VIEW3D = { pos: V3(CAMERA.view3d.pos), tgt: V3(CAMERA.view3d.tgt) }, VIEWTOP = { pos: V3(CAMERA.top.pos), tgt: V3(CAMERA.top.tgt) };

let renderer, scene, camera, controls, world, brain, clock = new THREE.Clock();
let inited = false, failed = false, running = false, top = false, anim = null, T = 0;
let data = new Map(), timer = null, selected = null, loadingData = false, dataErr = false;
let assetsState = 'idle', assetsErr = '', people = new Map(), roomPick = [], personPick = [];
let demo = false, demoTouched = false, demoSt = new Map(), demoClock = 0, meetingOn = false, pendingMeeting = null;

$('o3Legend').innerHTML = Object.values(ST).map(([n, c]) => `<li><i style="background:${c}"></i>${n}</li>`).join('');

// extra toolbar buttons
const bar = viewBtn.parentElement;
const meetBtn = Object.assign(document.createElement('button'), { id: 'o3Meet', type: 'button', textContent: 'ابدأ اجتماع تجريبي' });
const demoBtn = Object.assign(document.createElement('button'), { id: 'o3Demo', type: 'button', textContent: 'حياة المكتب (تجريبي)' });
demoBtn.setAttribute('aria-pressed', 'false'); viewBtn.after(meetBtn, demoBtn);

function showState(msg, retry) {
  if (!msg) { stateEl.hidden = true; return; }
  stateEl.hidden = false; stateEl.textContent = msg;
  if (retry) { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'حاول تاني'; b.onclick = retry; stateEl.append(b); }
}
function refreshState() {
  if (assetsState === 'loading') return showState('بنجهّز المكتب…');
  if (assetsState === 'error') return showState(assetsErr || 'حصلت مشكلة وإحنا بنجهّز المكتب.', loadPeople);
  if (!data.size && dataErr) return showState('حصلت مشكلة وإحنا بنحمّل بيانات الموظفين.', load);
  if (!data.size && loadingData) return showState('جارٍ تحميل الموظفين…');
  showState('');
}

function resize() {
  if (!renderer) return;
  const w = wrap.clientWidth, h = wrap.clientHeight; if (!w || !h) return;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}

function init() {
  inited = true;
  try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch (e) { renderer = null; }
  if (!renderer) { failed = true; showState('المتصفح أو الجهاز ده مش بيدعم WebGL، فمش هينفع نعرض المكتب 3D.'); return; }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, LIGHT.pixelRatioCap));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = LIGHT.exposure; renderer.outputColorSpace = THREE.SRGBColorSpace;
  wrap.prepend(renderer.domElement);
  scene = new THREE.Scene(); scene.background = new THREE.Color(0xcfd8e3);
  camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, 0.1, 250); camera.position.copy(VIEW3D.pos);
  controls = new OrbitControls(camera, renderer.domElement); controls.target.copy(VIEW3D.tgt);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, minDistance: CAMERA.minDist, maxDistance: CAMERA.maxDist, maxPolarAngle: CAMERA.maxPolar });
  window.__o3 = { camera, controls };
  controls.update();
  world = buildWorld(scene);
  try { const pm = new THREE.PMREMGenerator(renderer); scene.environment = pm.fromScene(world.envScene(), 0.04).texture; scene.environmentIntensity = LIGHT.env; } catch (e) { /* env is optional */ }
  roomPick = world.pickables;
  resize(); new ResizeObserver(resize).observe(wrap); setupPicking(); loadPeople();
}

async function loadPeople() {
  assetsState = 'loading'; refreshState();
  try {
    const assets = await loadAssets();
    people.forEach((p) => scene.remove(p.root)); people = new Map(); personPick = [];
    brain = new Brain(people); let idx = 0;
    DEPTS.forEach(([, ids]) => ids.forEach((id) => {
      const p = new Person(id, idx++, assets, brain); p.placeAt(homeSpot(id)); scene.add(p.root); people.set(id, p); personPick.push(p.proxy);
    }));
    assetsState = 'ready'; applyData(true);
    if (pendingMeeting) { brain.startMeeting(pendingMeeting); pendingMeeting = null; }
  } catch (e) { console.error(e); assetsState = 'error'; assetsErr = 'حصلت مشكلة وإحنا بنحمّل موديلات الموظفين: ' + (e && e.message ? e.message : ''); }
  refreshState();
}

function setupPicking() {
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(), cv = renderer.domElement; let down = null;
  const owner = (o) => { while (o) { if (o.userData && o.userData.id) return o.userData.id; o = o.parent; } return null; };
  const pick = (e) => {
    const r = cv.getBoundingClientRect(); mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    const ph = ray.intersectObjects(personPick, false)[0]; if (ph) { const id = owner(ph.object); if (id) return { id }; }
    const rh = ray.intersectObjects(roomPick, false)[0]; return rh ? rh.object.userData : null;
  };
  cv.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  cv.addEventListener('pointermove', (e) => { if (e.buttons) return; cv.style.cursor = pick(e) ? 'pointer' : 'grab'; });
  cv.addEventListener('click', (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const u = pick(e); if (!u) return closePanel();
    if (u.id) openPanel(u.id);
    else if (u.office) document.querySelector('[data-tab="pricing"]').click();
    else if (u.meeting) document.querySelector('[data-tab="meeting"]').click();
    else closePanel();
  });
}

function toggleView() {
  top = !top; const v = top ? VIEWTOP : VIEW3D;
  anim = { t0: performance.now(), p0: camera.position.clone(), t0v: controls.target.clone(), v };
  viewBtn.textContent = top ? 'منظور 3D' : 'منظور علوي';
}
viewBtn.addEventListener('click', () => { if (camera) toggleView(); });

// ---- statuses (real or simulated) ----
const view = (id) => { const a = data.get(id) || { id }; return demo ? { ...a, status: demoSt.get(id) || 'idle' } : a; };
function applyData(force) {
  if (!people.size) return;
  const m = new Map();
  people.forEach((p, id) => { const a = view(id); m.set(id, stKey(a.status || 'idle')); p.setTitle((data.get(id) || {}).title_ar || id); world.setScreen(id, m.get(id) === 'in_progress'); });
  brain.setStatuses(m);
  data.forEach((a, id) => { if (window.OfficeChat) window.OfficeChat.titles[id] = a.title_ar || id; });
  if (selected) fillPanel(selected);
}
function demoInit() {
  demoSt = new Map(); const ids = [...LAYOUT.keys()]; ids.forEach((id) => demoSt.set(id, 'idle'));
  ids.sort(() => Math.random() - 0.5).slice(0, 4).forEach((id) => demoSt.set(id, 'in_progress'));
}
function demoTick() {
  const ids = [...LAYOUT.keys()], id = ids[(Math.random() * ids.length) | 0], s = demoSt.get(id), r = Math.random();
  if (s === 'in_progress') {
    if (r < 0.6) { demoSt.set(id, 'done'); const n = PIPELINE[PIPELINE.indexOf(id) + 1]; if (n && demoSt.get(n) === 'idle') demoSt.set(n, 'in_progress'); }
    else demoSt.set(id, r < 0.8 ? 'needs_approval' : 'failed');
  } else if (s === 'idle') demoSt.set(id, 'in_progress');
  else if (s === 'done') demoSt.set(id, r < 0.5 ? 'idle' : 'in_progress');
  else demoSt.set(id, 'in_progress');
  applyData();
}
function setDemo(on) { demo = on; if (on) { demoInit(); demoClock = 0; } demoBtn.setAttribute('aria-pressed', String(on)); demoBtn.textContent = on ? 'حياة المكتب: شغّالة' : 'حياة المكتب (تجريبي)'; applyData(); }
demoBtn.addEventListener('click', () => { demoTouched = true; setDemo(!demo); });

// ---- meetings ----
function setMeeting(on) { meetingOn = on; meetBtn.textContent = on ? 'إنهاء الاجتماع' : 'ابدأ اجتماع تجريبي'; meetBtn.setAttribute('aria-pressed', String(on)); }
window.office3dMeeting = (ids) => {
  ids = Array.isArray(ids) ? ids : []; setMeeting(true);
  if (brain) brain.startMeeting(ids); else pendingMeeting = ids;
};
window.office3dGender = (id) => { const p = people.get(id); return p ? p.gender : null; };
window.office3dMeetingSpeak = (id) => {
  try {
    const p = people.get(id); if (!p || !p.inMeeting) return;
    people.forEach((q) => { if (q !== p && q.talk && q.inMeeting) { q.talk = null; q.bubble.visible = false; } });
    people.forEach((q) => { if (q !== p && q.inMeeting && q.loc === 'meeting') q.beginTalk(null, 6, 1, 'listen'); });
    p.beginTalk(null, 6, 0, 'solo'); if (brain) brain.meetT = 6;
  } catch (e) { /* keep meeting playback safe */ }
};
window.office3dEndMeeting = () => { setMeeting(false); pendingMeeting = null; if (brain) brain.endMeeting(); };
meetBtn.addEventListener('click', () => {
  if (meetingOn) return window.office3dEndMeeting();
  const ids = [...LAYOUT.keys()].sort(() => Math.random() - 0.5).slice(0, 5); window.office3dMeeting(ids);
});

function frame() {
  if (!running) return; requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.1); T += dt;
  if (brain) { brain.update(dt); people.forEach((p) => p.update(dt, T)); }
  if (demo && (demoClock += dt) > TUNE.demoPeriod) { demoClock = 0; demoTick(); }
  if (anim) {
    const f = Math.min(1, (performance.now() - anim.t0) / CAMERA.animMs), e = f * f * (3 - 2 * f);
    camera.position.lerpVectors(anim.p0, anim.v.pos, e); controls.target.lerpVectors(anim.t0v, anim.v.tgt, e); if (f >= 1) anim = null;
  }
  const t = controls.target, B = CAMERA.bounds; t.x = Math.max(-B, Math.min(B, t.x)); t.z = Math.max(-B, Math.min(B, t.z)); t.y = Math.max(0, Math.min(3, t.y));
  if (camera.position.y < 0.4) camera.position.y = 0.4;
  controls.update(); renderer.render(scene, camera);
}

async function load() {
  if (loadingData || failed) return; loadingData = true;
  try {
    const r = await fetch('/api/agents', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const list = await r.json(); if (!Array.isArray(list)) throw new Error('bad');
    data = new Map(list.map((a) => [a.id, a])); dataErr = false;
    if (!demoTouched) { const allIdle = list.every((a) => !a.status || a.status === 'idle'); if (allIdle !== demo) setDemo(allIdle); }
    applyData();
  } catch (e) { dataErr = true; }
  finally { loadingData = false; refreshState(); }
}

function fillPanel(id) {
  const a = view(id), s = stKey(a.status);
  const dash = (v) => v || '—', up = a.updated ? new Date(a.updated) : null;
  $('o3Title').textContent = a.title_ar || id;
  $('o3Status').textContent = ST[s][0]; $('o3Status').style.color = ST[s][1] === '#9ca3af' ? '#4b5563' : '';
  $('o3Project').textContent = dash(a.project); $('o3Summary').textContent = dash(a.summary_ar);
  $('o3Approval').textContent = dash(a.approval_reason);
  $('o3Updated').textContent = up && !isNaN(up) ? up.toLocaleString('ar-EG') : dash(a.updated);
}
let thread = null;
function openPanel(id) {
  if (selected !== id) {
    if (thread) thread.stop();
    thread = window.OfficeChat ? window.OfficeChat.mount($('o3Chat'), id) : null;
  }
  selected = id; fillPanel(id); panel.hidden = false; $('o3Close').focus({ preventScroll: true });
  if (thread) thread.start();
}
function closePanel() { selected = null; panel.hidden = true; if (thread) { thread.stop(); thread = null; } }
window.office3dOpen = (id) => { openPanel(id); };
$('o3Close').addEventListener('click', closePanel);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && selected) closePanel(); });

function sync() {
  const vis = !sec.hidden && !document.hidden;
  if (vis && !inited) init();
  if (vis && !failed) {
    if (selected && thread) thread.start();
    if (!running) { running = true; clock.getDelta(); resize(); requestAnimationFrame(frame); }
    if (!timer) { load(); timer = setInterval(load, TUNE.pollMs); }
  } else {
    running = false; clearInterval(timer); timer = null;
    if (thread) thread.stop();
  }
}
new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
document.addEventListener('visibilitychange', sync);
sync();
