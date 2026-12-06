import * as THREE from 'three';
import { OrbitControls } from './vendor/OrbitControls.js';

const ST = {
  idle: ['خامل', '#9ca3af'], in_progress: ['شغال', '#3b82f6'], done: ['خلّص', '#22c55e'],
  failed: ['فشل', '#ef4444'], needs_approval: ['محتاج موافقتك', '#f59e0b'], other: ['حالة أخرى', '#a78bfa'],
};
const DEPTS = [
  ['المبيعات والاستقبال', ['intake', 'finance', 'sales', 'account-manager']],
  ['الإدارة', ['orchestrator', 'requirements']],
  ['التصميم والمعمارية', ['uiux', 'architecture']],
  ['الهندسة', ['database', 'backend', 'frontend']],
  ['الجودة والتشغيل', ['review', 'qa', 'devops', 'monitoring']],
];
const ROW_Z = [-7.5, -3.5, 0.5, 4.5, 8.5];
const $ = (id) => document.getElementById(id);
const sec = $('tab-office3d'), wrap = $('o3Wrap'), stateEl = $('o3State'), panel = $('o3Panel'), viewBtn = $('o3View');

let renderer, scene, camera, controls, inited = false, failed = false, running = false;
let data = new Map(), timer = null, selected = null, top = false, anim = null, loading = false;
const desks = new Map(), pickables = [];
const VIEW3D = { pos: new THREE.Vector3(0, 15, 22), tgt: new THREE.Vector3(0, 0, 1) };
const VIEWTOP = { pos: new THREE.Vector3(0, 30, 1.01), tgt: new THREE.Vector3(0, 0, 1) };

// legend
$('o3Legend').innerHTML = Object.values(ST).map(([n, c]) => `<li><i style="background:${c}"></i>${n}</li>`).join('');

function makeLabel(text, w = 3.2, h = 0.8, bg = 'rgba(17,24,39,.8)') {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = Math.round(512 * h / w);
  const tex = new THREE.CanvasTexture(cv);
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  spr.scale.set(w, h, 1); spr.renderOrder = 10;
  spr.userData.set = (t) => {
    if (spr.userData.text === t) return;
    spr.userData.text = t;
    const g = cv.getContext('2d'); g.clearRect(0, 0, cv.width, cv.height);
    g.fillStyle = bg; g.beginPath(); g.roundRect(4, 4, cv.width - 8, cv.height - 8, 24); g.fill();
    g.fillStyle = '#fff'; g.font = `bold ${Math.round(cv.height * 0.42)}px Tahoma, Arial, sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.direction = 'rtl';
    g.fillText(t, cv.width / 2, cv.height / 2 + 2, cv.width - 30); tex.needsUpdate = true;
  };
  spr.userData.set(text); return spr;
}
const box = (w, h, d, color, x, y, z, parent, opts = {}) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ color, ...opts }));
  m.position.set(x, y, z); parent.add(m); return m;
};

function buildDesk(id, x, z) {
  const g = new THREE.Group(); g.position.set(x, 0, z); scene.add(g);
  box(2.4, 0.1, 1.2, 0xb08968, 0, 0.8, 0, g);
  box(0.1, 0.75, 1.1, 0x6b7280, -1.1, 0.4, 0, g); box(0.1, 0.75, 1.1, 0x6b7280, 1.1, 0.4, 0, g);
  box(0.9, 0.55, 0.05, 0x111827, 0, 1.3, 0.1, g, { emissive: 0x1e3a8a }); box(0.1, 0.25, 0.1, 0x374151, 0, 0.98, 0.1, g);
  const person = new THREE.Group(); person.position.set(0, 0, -0.95); g.add(person);
  const mat = new THREE.MeshLambertMaterial({ color: 0x64748b });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.6, 4, 10), mat); body.position.y = 0.85;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 12), new THREE.MeshLambertMaterial({ color: 0xf1c27d })); head.position.y = 1.55;
  person.add(body, head);
  const halo = new THREE.MeshBasicMaterial({ color: 0x9ca3af, transparent: true, side: THREE.DoubleSide });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.72, 32), halo); ring.rotation.x = -Math.PI / 2; ring.position.set(0, 0.03, -0.95); g.add(ring);
  const light = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 10), halo); light.position.set(0, 2.0, -0.95); g.add(light);
  const label = makeLabel(id); label.position.set(0, 2.6, -0.95); g.add(label);
  body.userData.id = head.userData.id = id; pickables.push(body, head);
  desks.set(id, { person, light, ring, halo, label, status: 'idle' });
}

function buildScene() {
  scene = new THREE.Scene(); scene.background = new THREE.Color(0xe8ecf2);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8892a6, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.2); sun.position.set(8, 16, 10); scene.add(sun);
  box(26, 0.2, 26, 0xd9dee7, 0, -0.1, 0, scene);
  box(26, 3.5, 0.3, 0xf8fafc, 0, 1.75, -13, scene); box(0.3, 3.5, 26, 0xf1f5f9, -13, 1.75, 0, scene);
  DEPTS.forEach(([name, ids], r) => {
    const z = ROW_Z[r]; const lb = makeLabel(name, 3.6, 0.7, 'rgba(29,78,216,.85)'); lb.position.set(-11, 0.5, z); scene.add(lb);
    ids.forEach((id, i) => buildDesk(id, -7.5 + i * 3.6, z));
  });
  // manager's office corner (glass)
  const mo = new THREE.Group(); mo.position.set(9, 0, -9); scene.add(mo);
  box(6, 0.06, 6, 0x94a3b8, 0, 0.03, 0, mo);
  const glass = box(6, 2.6, 6, 0x7dd3fc, 0, 1.3, 0, mo, { transparent: true, opacity: 0.25 });
  glass.userData.office = true; pickables.push(glass);
  box(2.2, 0.1, 1.1, 0x78350f, 0, 0.8, 0.5, mo); box(0.1, 0.75, 1, 0x57534e, -1, 0.4, 0.5, mo); box(0.1, 0.75, 1, 0x57534e, 1, 0.4, 0.5, mo);
  const lb = makeLabel('مكتب المدير', 3.4, 0.8, 'rgba(120,53,15,.9)'); lb.position.set(0, 3.4, 0); mo.add(lb);
  // meeting room (glass, long table) on the floor
  const mr = new THREE.Group(); mr.position.set(9, 0, 5); scene.add(mr);
  box(6, 0.06, 7, 0xcbd5e1, 0, 0.03, 0, mr);
  const mg = box(6, 2.6, 7, 0x7dd3fc, 0, 1.3, 0, mr, { transparent: true, opacity: 0.25 });
  mg.userData.meeting = true; pickables.push(mg);
  const tb = box(1.4, 0.1, 5, 0x78350f, 0, 0.8, 0, mr); tb.userData.meeting = true; pickables.push(tb);
  box(0.1, 0.75, 4.6, 0x57534e, 0, 0.4, 0, mr);
  const ml = makeLabel('غرفة الاجتماعات', 3.6, 0.8, 'rgba(15,118,110,.9)'); ml.position.set(0, 3.4, 0); mr.add(ml);
  const grid = new THREE.GridHelper(26, 26, 0xc3cad6, 0xd0d6e0); grid.position.y = 0.01; scene.add(grid);
}

function resize() {
  if (!renderer) return;
  const w = wrap.clientWidth, h = wrap.clientHeight; if (!w || !h) return;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}

function init() {
  inited = true;
  try { renderer = new THREE.WebGLRenderer({ antialias: true }); } catch (e) { renderer = null; }
  if (!renderer) { failed = true; stateEl.textContent = 'المتصفح أو الجهاز ده مش بيدعم WebGL، فمش هينفع نعرض المكتب 3D.'; return; }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  wrap.prepend(renderer.domElement);
  camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200); camera.position.copy(VIEW3D.pos);
  controls = new OrbitControls(camera, renderer.domElement); controls.target.copy(VIEW3D.tgt);
  controls.enableDamping = true; controls.maxPolarAngle = Math.PI / 2.05; controls.update();
  buildScene(); resize(); new ResizeObserver(resize).observe(wrap);
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2(); let down = null;
  const pick = (e) => {
    const r = renderer.domElement.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camera);
    const hit = ray.intersectObjects(pickables, false)[0]; return hit && hit.object.userData;
  };
  const cv = renderer.domElement;
  cv.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
  cv.addEventListener('pointermove', (e) => { cv.style.cursor = pick(e) ? 'pointer' : 'grab'; });
  cv.addEventListener('click', (e) => {
    if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const u = pick(e);
    if (!u) return closePanel();
    if (u.office) document.querySelector('[data-tab="pricing"]').click();
    else if (u.meeting) document.querySelector('[data-tab="meeting"]').click();
    else openPanel(u.id);
  });
}

function toggleView() {
  top = !top; const v = top ? VIEWTOP : VIEW3D;
  anim = { t0: performance.now(), p0: camera.position.clone(), t0v: controls.target.clone(), v };
  viewBtn.textContent = top ? 'منظور 3D' : 'منظور علوي';
}
viewBtn.addEventListener('click', () => { if (camera) toggleView(); });

function frame(now) {
  if (!running) return; requestAnimationFrame(frame);
  const t = now / 1000;
  desks.forEach((d) => {
    const s = d.status, k = 0.5 + 0.5 * Math.sin(t * 4), bob = s === 'in_progress' ? Math.sin(t * 3) * 0.06 : 0;
    d.person.position.y = bob; d.light.position.y = 2.0 + bob * 1.5;
    d.light.scale.setScalar(s === 'needs_approval' ? 1 + 0.6 * k : 1);
    d.halo.opacity = s === 'needs_approval' ? 0.35 + 0.65 * k : 0.9;
  });
  if (anim) {
    const f = Math.min(1, (now - anim.t0) / 700), e = f * f * (3 - 2 * f);
    camera.position.lerpVectors(anim.p0, anim.v.pos, e); controls.target.lerpVectors(anim.t0v, anim.v.tgt, e);
    if (f >= 1) anim = null;
  }
  controls.update(); renderer.render(scene, camera);
}

function applyData() {
  desks.forEach((d, id) => {
    const a = data.get(id); if (!a) return;
    d.status = ST[a.status] ? a.status : 'other';
    d.halo.color.set(ST[d.status][1]); d.label.userData.set(a.title_ar || id);
    if (window.OfficeChat) window.OfficeChat.titles[id] = a.title_ar || id;
  });
  if (selected) fillPanel(selected);
}

async function load() {
  if (loading || failed) return; loading = true;
  if (!data.size) { stateEl.hidden = false; stateEl.textContent = 'جارٍ تحميل الموظفين…'; }
  try {
    const r = await fetch('/api/agents', { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const list = await r.json(); if (!Array.isArray(list)) throw new Error('bad');
    data = new Map(list.map((a) => [a.id, a])); applyData(); stateEl.hidden = true;
  } catch (e) {
    if (!data.size) {
      stateEl.hidden = false; stateEl.textContent = 'حصلت مشكلة وإحنا بنحمّل بيانات الموظفين.';
      const b = document.createElement('button'); b.type = 'button'; b.textContent = 'حاول تاني'; b.onclick = load;
      stateEl.append(b);
    }
  } finally { loading = false; }
}

function fillPanel(id) {
  const a = data.get(id) || { id }, s = ST[a.status] ? a.status : (a.status ? 'other' : 'idle');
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
    if (!running) { running = true; resize(); requestAnimationFrame(frame); }
    if (!timer) { load(); timer = setInterval(load, 5000); }
  } else {
    running = false; clearInterval(timer); timer = null;
    if (thread) thread.stop();
  }
}
new MutationObserver(sync).observe(sec, { attributes: true, attributeFilter: ['hidden'] });
document.addEventListener('visibilitychange', sync);
sync();
