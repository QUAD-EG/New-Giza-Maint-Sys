// Realistic people: model loading, animation retargeting, procedural sitting pose, plan runner.
import * as THREE from 'three';
import { GLTFLoader } from './vendor/loaders/GLTFLoader.js';
import * as SkeletonUtils from './vendor/utils/SkeletonUtils.js';
import { TUNE, SIT_POSE, ST, TINTS, BUBBLE_LINES } from './office-config.js';
import { makeLabel, dotTexture } from './office-world.js';

const URLS = { man: './models/man.glb', woman: './models/woman.glb', base: './models/anim-base.glb', gest: './models/anim-gestures.glb' };
const D2R = Math.PI / 180, UPV = new THREE.Vector3(0, 1, 0), DOWN = new THREE.Vector3(0, -1, 0);
const TINT_MAT = /(top|bottom|footwear|shoe|cloth|outfit|shirt|pant|jacket|dress|jean|skirt|coat|suit)/i;
const BONES = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot'];
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (t) => t * t * (3 - 2 * t);
const angDiff = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

export async function loadAssets() {
  const loader = new GLTFLoader();
  const load = (u) => new Promise((res, rej) => loader.load(u, res, undefined, () => rej(new Error('تعذّر تحميل ' + u))));
  const [man, woman, base, gest] = await Promise.all(Object.values(URLS).map(load));
  const raw = {};
  base.animations.forEach((c) => { raw[c.name.toLowerCase()] = c; });
  gest.animations.forEach((c) => { const k = c.name.toLowerCase(); if (k === 'agree' || k === 'headshake') raw[k] = c; });
  const prep = (gltf, h) => {
    const obj = gltf.scene; obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj, true); obj.scale.multiplyScalar(h / (box.max.y - box.min.y)); obj.updateMatrixWorld(true);
    box.setFromObject(obj, true); obj.position.y -= box.min.y; obj.updateMatrixWorld(true);
    let hips = null; obj.traverse((o) => { if (!hips && o.isBone && /Hips$/.test(o.name)) hips = o; });
    if (!hips) throw new Error('الموديل ناقصه عضم Hips');
    const prefix = hips.name.slice(0, -4), hy = new THREE.Vector3().setFromMatrixPosition(hips.matrixWorld).y, clips = {};
    for (const [name, clip] of Object.entries(raw)) {
      const tracks = clip.tracks.filter((t) => t.name.endsWith('.quaternion') && !/Hips\.quaternion$/.test(t.name)).map((t) => {
        const n = t.clone(); n.name = prefix + t.name.slice(0, -11).replace(/^mixamorig:?/, '') + '.quaternion'; return n;
      });
      clips[name] = new THREE.AnimationClip(name, clip.duration, tracks);
    }
    return { obj, prefix, hipsY: hy, clips };
  };
  return { man: prep(man, TUNE.heights.man), woman: prep(woman, TUNE.heights.woman) };
}

// world-space bone helpers (robust to different rest poses / bone roll)
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _a = new THREE.Vector3(), _b = new THREE.Vector3();
const _pq = new THREE.Quaternion(), _q = new THREE.Quaternion(), _qd = new THREE.Quaternion();
function rotWorld(bone, qd, w) {
  bone.parent.matrixWorld.decompose(_p, _pq, _s);
  _q.copy(_pq).invert().multiply(qd).multiply(_pq).multiply(bone.quaternion);
  bone.quaternion.slerp(_q, w); bone.updateMatrixWorld(true);
}
function aim(bone, child, dir, w) {
  _a.setFromMatrixPosition(bone.matrixWorld); _b.setFromMatrixPosition(child.matrixWorld).sub(_a).normalize();
  rotWorld(bone, _qd.setFromUnitVectors(_b, dir), w);
}
const fwd = new THREE.Vector3(), left = new THREE.Vector3(), dir = new THREE.Vector3(), axisQ = new THREE.Quaternion();
const rotAxis = (bone, axis, rad, w) => rotWorld(bone, axisQ.setFromAxisAngle(axis, rad), w);
function pitchDir(out, pitch, lateral, latAmt) {   // down -> forward by pitch, plus sideways
  const p = pitch * D2R; return out.copy(DOWN).multiplyScalar(Math.cos(p)).addScaledVector(fwd, Math.sin(p)).addScaledVector(left, lateral * Math.sin(latAmt * D2R)).normalize();
}

let sharedProxy = null, sharedDot = null;

export class Person {
  constructor(id, idx, assets, brain) {
    this.id = id; this.brain = brain; this.status = 'idle'; this.T = 0;
    const t = this.tmpl = idx % 2 === 0 ? assets.man : assets.woman; this.gender = idx % 2 === 0 ? 'm' : 'f';
    this.root = new THREE.Group(); this.root.userData.id = id; this._ownMats = [];
    this.model = SkeletonUtils.clone(t.obj); this.root.add(this.model);
    const tint = new THREE.Color(TINTS[idx % TINTS.length]);
    // Models whose material names match nothing (e.g. a single-material avatar) would stay flat light-gray: tint every material with a stronger per-person colour instead.
    let named = false; this.model.traverse((o) => { if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => { if (TINT_MAT.test(m.name || '')) named = true; }); });
    const strong = new THREE.Color().setHSL((idx * 0.137) % 1, 0.42, 0.5);
    this.model.traverse((o) => {
      if (!o.isMesh) return; o.castShadow = true; o.receiveShadow = true; o.frustumCulled = false;
      const ms = Array.isArray(o.material) ? o.material : [o.material], out = ms.map((m) => {
        if (named && !TINT_MAT.test(m.name || '')) return m;
        let c = m.clone();
        if (c.isMeshBasicMaterial) { const s = new THREE.MeshStandardMaterial({ map: c.map, color: c.color, roughness: 0.75, metalness: 0 }); c.dispose(); c = s; }   // flat unlit -> shaded
        if (named) c.color.multiply(tint); else c.color.lerp(strong, 0.55);
        this._ownMats.push(c); return c; });
      o.material = Array.isArray(o.material) ? out : out[0];
    });
    this.b = {}; BONES.forEach((n) => { this.b[n] = this.model.getObjectByName(t.prefix + n) || null; });
    this.mixer = new THREE.AnimationMixer(this.model); this.act = {};
    for (const [k, c] of Object.entries(t.clips)) this.act[k] = this.mixer.clipAction(c);
    this.cur = null; this.want = 'idle'; this._play('idle');
    // picking proxy + tag
    sharedProxy = sharedProxy || new THREE.CylinderGeometry(0.38, 0.38, 1.85, 8); sharedDot = sharedDot || dotTexture();
    this.proxy = new THREE.Mesh(sharedProxy, new THREE.MeshBasicMaterial({ visible: false })); this.proxy.position.y = 0.92; this.proxy.userData.id = id; this.root.add(this.proxy);
    this.tag = new THREE.Group(); this.label = makeLabel(id, 1.1, 0.22, 'rgba(15,23,42,.72)'); this.tag.add(this.label);
    this.dotMat = new THREE.SpriteMaterial({ map: sharedDot, color: ST.idle[1], depthTest: false, transparent: true });
    this.labelFull = true;
    this.dot = new THREE.Sprite(this.dotMat); this.dot.scale.set(0.15, 0.15, 1); this.dot.position.x = -0.66; this.dot.renderOrder = 11; this.tag.add(this.dot);
    this.bubble = makeLabel('…', 2.2, 0.5, 'rgba(255,255,255,.96)', '#111827'); this.bubble.visible = false; this.root.add(this.bubble, this.tag);
    // state
    this.plan = []; this.loc = 'seat'; this.inMeeting = false; this.talk = null;
    this.pos = new THREE.Vector3(); this.sitFrom = new THREE.Vector3(); this.spot = null; this.sitW = 0; this.sitT = 0;
    this.yaw = 0; this.yawT = 0; this.headYaw = 0; this.headYawT = 0; this.headNext = 3; this.phase = Math.random() * 6.28;
    this.dropY = t.hipsY - SIT_POSE.hipsY; this.pose = 'idle'; this.pulse = 0;
  }
  dispose() {   // free per-person GPU resources (cloned tint materials, label/bubble textures, sprite + proxy materials, mixer); shared geometry/dot texture stay
    this.mixer.stopAllAction(); this.mixer.uncacheRoot(this.model);
    this._ownMats.forEach((m) => m.dispose()); this._ownMats.length = 0;
    [this.label, this.bubble].forEach((s) => { if (s.material.map) s.material.map.dispose(); s.material.dispose(); });
    this.dotMat.dispose(); this.proxy.material.dispose();
    if (this.root.parent) this.root.parent.remove(this.root);
  }
  placeAt(spot) {   // start seated at a spot
    this.spot = spot; this.pos.copy(spot.front); this.sitFrom.copy(spot.front); this.sitW = this.sitT = 1; this.yaw = this.yawT = spot.yaw; this.loc = 'seat';
  }
  setTitle(t) { this.label.userData.set(t); }
  // Overview zoom: idle desks show only the status dot; the full role label appears on hover, selection or close zoom.
  setLabelFull(on) {
    on = Boolean(on); if (on === this.labelFull) return; this.labelFull = on;
    this.label.visible = on; this.dot.position.x = on ? -0.66 : 0;
  }
  setStatus(s) {
    if (s === this.status) return; this.status = s; this.dotMat.color.set(ST[s][1]);
    const h = this.plan[0]; if (h && h.k === 'hold' && !h.keep) this.plan.length = 0;
  }
  beginTalk(partner, dur, order, mode) { this.talk = { partner, start: this.T, until: this.T + dur, order, mode, seg: -1, gesture: 'idle', speaking: false }; }
  _play(name) {
    const a = this.act[name] || this.act.idle; if (!a || a === this.cur) return;
    a.reset().setEffectiveWeight(1).fadeIn(TUNE.fade).play(); if (this.cur) this.cur.fadeOut(TUNE.fade); this.cur = a;
  }
  _talkTick() {
    const k = this.talk;
    if (this.T >= k.until) { this.talk = null; this.bubble.visible = false; return; }
    const seg = Math.floor((this.T - k.start) / TUNE.segment);
    if (seg !== k.seg) {
      k.seg = seg; k.speaking = k.mode === 'solo' || (k.mode === 'pair' && seg % 2 === k.order);
      k.gesture = k.speaking ? pick(['agree', 'agree', 'headshake', 'idle']) : pick(['idle', 'idle', 'agree']);
      if (k.speaking) this.bubble.userData.set(pick(BUBBLE_LINES));
    }
    this.bubble.visible = k.speaking && k.mode !== 'listen';
    if (this.want === 'idle') this.want = k.gesture;
    if (k.partner) {
      const pp = k.partner.root.position, h = Math.atan2(pp.x - this.root.position.x, pp.z - this.root.position.z);
      this.yawT = this.sitT && this.spot ? this.spot.yaw + clamp(angDiff(this.spot.yaw, h), -1.1, 1.1) : h;
    }
  }
  _runPlan(dt) {
    if (!this.plan.length) { this.brain.reconcile(this); if (!this.plan.length) return; }
    const s = this.plan[0], next = () => this.plan.shift();
    switch (s.k) {
      case 'walk': {
        const t = s.pts[0]; if (!t) { next(); break; }
        this.want = 'walk'; const dx = t.x - this.pos.x, dz = t.z - this.pos.z, d = Math.hypot(dx, dz), st = TUNE.walkSpeed * dt;
        if (d <= st) { this.pos.x = t.x; this.pos.z = t.z; s.pts.shift(); } else { this.pos.x += dx / d * st; this.pos.z += dz / d * st; this.yawT = Math.atan2(dx, dz); }
        break; }
      case 'stand': if (!s.on) { s.on = 1; if (this.spot) { this.pos.copy(this.spot.front); this.sitFrom.copy(this.spot.front); } this.sitT = 0; }
        if (this.sitW <= 0.001) next(); break;
      case 'sit': if (!s.on) { s.on = 1; this.spot = s.spot; this.sitFrom.copy(this.pos); this.sitT = 1; this.yawT = s.spot.yaw; }
        if (this.sitW >= 0.999) { this.pos.copy(s.spot.front); next(); } break;
      case 'face': this.yawT = s.yaw; if (Math.abs(angDiff(this.yaw, s.yaw)) < 0.05) next(); break;
      case 'wait': this.want = s.anim || 'idle'; if ((s.t -= dt) <= 0) next(); break;
      case 'talk': if (!s.on) { s.on = 1; this.beginTalk(s.partner, s.dur, 0, 'pair'); s.partner.beginTalk(this, s.dur, 1, 'pair'); }
        if (!this.talk) next(); break;
      case 'hold': this.want = s.anim || 'idle'; if (s.yaw !== undefined) this.yawT = s.yaw; break;
      case 'call': s.fn(); next(); break;
      default: next();
    }
  }
  update(dt, T) {
    this.T = T; this.want = 'idle'; this._runPlan(dt); if (this.talk) this._talkTick();
    const st = this.status; this.pose = st === 'in_progress' ? 'type' : st === 'done' ? 'done' : 'idle';
    this.sitW = clamp(this.sitW + (this.sitT ? 1 : -1) * dt / TUNE.sitBlend, 0, 1);
    const e = smooth(this.sitW), r = this.root;
    if (this.spot && this.sitW > 0) r.position.lerpVectors(this.sitFrom, this.spot.pos, e); else r.position.copy(this.pos);
    r.position.y = -this.dropY * e;
    this.yaw += clamp(angDiff(this.yaw, this.yawT), -TUNE.turnRate * dt, TUNE.turnRate * dt); r.rotation.y = this.yaw;
    this._play(this.want); this.mixer.update(dt);
    if (this.sitW > 0.001) this._sit(this.sitW, T, dt);
    // tag / status dot
    this.tag.position.y = TUNE.tagY + this.dropY * e - 0.3 * e; this.bubble.position.y = TUNE.bubbleY + this.dropY * e - 0.3 * e;
    const pulse = st === 'needs_approval' ? 1 + 0.5 * Math.sin(T * 6) : 1; this.dot.scale.setScalar(0.15 * pulse); this.dotMat.opacity = st === 'needs_approval' ? 0.6 + 0.4 * Math.sin(T * 6) : 1;
  }
  _sit(w, T, dt) {
    const b = this.b, P = SIT_POSE, v = P[this.pose], y = this.root.rotation.y;
    fwd.set(Math.sin(y), 0, Math.cos(y)); left.set(Math.cos(y), 0, -Math.sin(y)); this.root.updateMatrixWorld(true);
    const lean = v.lean * D2R;
    if (b.Spine) rotAxis(b.Spine, left, lean * 0.5, w); if (b.Spine1) rotAxis(b.Spine1, left, lean * 0.5 + Math.sin(T * 6.28 * P.breathHz + this.phase) * P.breathAmp, w);
    for (const L of ['Left', 'Right']) {
      const up = b[L + 'UpLeg'], leg = b[L + 'Leg'], foot = b[L + 'Foot'], arm = b[L + 'Arm'], fore = b[L + 'ForeArm'], hand = b[L + 'Hand'];
      const lat = b.Hips && up ? Math.sign(_b.setFromMatrixPosition(up.matrixWorld).sub(_a.setFromMatrixPosition(b.Hips.matrixWorld)).dot(left)) || (L === 'Left' ? 1 : -1) : 1;
      if (up && leg) aim(up, leg, pitchDir(dir, P.thighPitch, lat, P.thighSplay), w);
      if (leg && foot) aim(leg, foot, pitchDir(dir, P.shinPitch, lat, 0), w);
      if (arm && fore) aim(arm, fore, pitchDir(dir, v.upperPitch, lat, P.upperSplay), w);
      const osc = v.typeAmp ? Math.sin(T * 6.28 * P.typeHz + this.phase + (lat > 0 ? 0 : 2.4)) * v.typeAmp : 0;
      if (fore && hand) aim(fore, hand, pitchDir(dir, v.forePitch + osc, lat, -v.foreIn), w);
      if (hand && osc) rotAxis(hand, left, osc * 0.5 * D2R, w);
    }
    if (b.Head) {   // counter-lean + occasional glance
      if ((this.headNext -= dt) < 0) { this.headNext = 3 + Math.random() * 5; this.headYawT = Math.random() < 0.5 ? 0 : (Math.random() - 0.5) * 0.9; }
      this.headYaw += (this.headYawT - this.headYaw) * Math.min(1, dt * 3);
      rotAxis(b.Head, left, -lean * P.headCounter, w); rotAxis(b.Head, UPV, this.headYaw, w);
    }
  }
}
