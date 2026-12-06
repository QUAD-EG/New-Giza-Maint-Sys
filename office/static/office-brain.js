// Behaviour director: pathing, status reconciliation, handoffs, ambient life, meetings.
import { PIPELINE, WORLD, MEETING, COFFEE, TUNE, AISLES, V, homeSpot, deskSide, visitSpot, doorSpot, meetingSpots } from './office-config.js';

const CORR = WORLD.CORR_X, inDesks = (x) => x < 2.5;
const nearAisle = (z) => AISLES.reduce((b, a) => (Math.abs(a - z) < Math.abs(b - z) ? a : b));
const rand = (a, b) => a + Math.random() * (b - a), pick = (arr) => arr[(Math.random() * arr.length) | 0];
const SEATED = (s) => s !== 'needs_approval' && s !== 'failed';

// Waypoint route: desk aisle -> corridor -> target aisle -> target. No collision system.
export function route(from, to, tail = []) {
  const pts = []; let f = from;
  if (from.x > 8.6) {   // leaving the meeting room
    if (from.x > 12.5) pts.push(V(from.x, 2.3), V(9.8, 2.3));
    pts.push(V(9.8, MEETING.doorZ), V(8, MEETING.doorZ)); f = V(8, MEETING.doorZ);
  }
  const dF = inDesks(f.x), dT = inDesks(to.x), aF = dF ? nearAisle(f.z) : f.z, aT = dT ? nearAisle(to.z) : to.z;
  if (dF && dT && Math.abs(aF - aT) < 0.1) pts.push(V(f.x, aF), V(to.x, aT));
  else { if (dF) pts.push(V(f.x, aF)); pts.push(V(CORR, aF), V(CORR, aT)); if (dT) pts.push(V(to.x, aT)); }
  pts.push(to.clone(), ...tail); return pts;
}

export class Brain {
  constructor(people) {
    this.people = people; this.prev = new Map(); this.meeting = null; this.meetT = 0; this.ambientT = rand(8, 15);
  }
  from(p) { return p.sitT && p.spot ? p.spot.front : p.pos; }
  go(p, steps, loc, hold) {
    p.plan = [...(p.sitT ? [{ k: 'stand' }] : []), ...steps, { k: 'call', fn: () => { p.loc = loc; } }, ...(hold ? [hold] : [])]; p.loc = 'moving';
  }
  setStatuses(map) {
    const ups = [];
    map.forEach((s, id) => { const p = this.people.get(id); if (!p) return; const old = this.prev.get(id); this.prev.set(id, s); p.setStatus(s); if (old !== undefined && old !== 'done' && s === 'done') ups.push(id); });
    ups.forEach((id) => this.handoff(id));
  }
  reconcile(p) {
    if (p.inMeeting) { p.plan = [{ k: 'hold', keep: true }]; return; }
    const s = p.status, from = this.from(p), h = homeSpot(p.id);
    if (s === 'needs_approval') {
      if (p.loc === 'door') { p.plan = [{ k: 'hold', yaw: Math.PI / 2 }]; return; }
      this.go(p, [{ k: 'walk', pts: route(from, doorSpot(Math.max(0, PIPELINE.indexOf(p.id)))) }, { k: 'face', yaw: Math.PI / 2 }], 'door', { k: 'hold', yaw: Math.PI / 2 });
    } else if (s === 'failed') {
      if (p.loc === 'desk') { p.plan = [{ k: 'hold', anim: 'headshake' }]; return; }
      this.go(p, [{ k: 'walk', pts: route(from, deskSide(p.id)) }, { k: 'face', yaw: -Math.PI / 2 }], 'desk', { k: 'hold', anim: 'headshake', yaw: -Math.PI / 2 });
    } else if (p.loc !== 'seat') {
      this.go(p, [{ k: 'walk', pts: route(from, h.front) }, { k: 'sit', spot: h }], 'seat');
    }
  }
  visit(p, targetId, dur) {
    const np = this.people.get(targetId), h = homeSpot(p.id), v = visitSpot(targetId);
    this.go(p, [{ k: 'walk', pts: route(this.from(p), v) }, { k: 'talk', partner: np, dur },
      { k: 'walk', pts: route(v, h.front) }, { k: 'sit', spot: h }], 'seat');
  }
  free(p) { return p && p.loc === 'seat' && !p.plan.length && !p.inMeeting; }
  handoff(id) {
    const p = this.people.get(id), n = PIPELINE[PIPELINE.indexOf(id) + 1], np = n && this.people.get(n);
    if (!p || !np || !this.free(p) || np.loc !== 'seat' || (np.status !== 'in_progress' && np.status !== 'idle')) return;
    this.visit(p, n, TUNE.talkDur);
  }
  ambient() {
    const c = [...this.people.values()].filter((p) => this.free(p) && SEATED(p.status) && p.status !== 'in_progress');
    if (!c.length) return; const p = pick(c), h = homeSpot(p.id);
    const others = [...this.people.values()].filter((o) => o !== p && o.loc === 'seat' && !o.inMeeting);
    if (Math.random() < 0.5 || !others.length) {
      const cof = V(COFFEE.x, COFFEE.z);
      this.go(p, [{ k: 'walk', pts: route(this.from(p), cof) }, { k: 'face', yaw: COFFEE.yaw }, { k: 'wait', t: rand(4, 7), anim: 'idle' },
        { k: 'walk', pts: route(cof, h.front) }, { k: 'sit', spot: h }], 'seat');
    } else this.visit(p, pick(others).id, 4);
  }
  startMeeting(ids) {
    this.endMeeting(true); const spots = meetingSpots(), list = [];
    ids.filter((id) => this.people.has(id)).slice(0, 10).forEach((id, i) => {
      const p = this.people.get(id), sp = spots[i], tail = [V(9.8, MEETING.doorZ)];
      if (sp.side === 'R') tail.push(V(9.8, 2.3), V(sp.front.x, 2.3)); tail.push(sp.front.clone());
      p.inMeeting = true; p.talk = null; p.bubble.visible = false;
      this.go(p, [{ k: 'walk', pts: route(this.from(p), V(8, MEETING.doorZ), tail) }, { k: 'sit', spot: sp }], 'meeting', { k: 'hold', keep: true });
      list.push(p);
    });
    this.meeting = list; this.meetT = 0;
  }
  endMeeting(silent) {
    if (!this.meeting) return;
    this.meeting.forEach((p) => { p.inMeeting = false; p.plan = []; p.talk = null; p.bubble.visible = false; p.loc = 'away'; });
    this.meeting = null; this.ambientT = rand(TUNE.ambientMin, TUNE.ambientMax);
  }
  update(dt) {
    if (this.meeting) {
      this.meetT -= dt;
      if (this.meetT <= 0) {
        this.meetT = TUNE.meetingTurn; const sit = this.meeting.filter((p) => p.loc === 'meeting');
        if (sit.length) { const sp = pick(sit); sit.forEach((p) => { if (p === sp) p.beginTalk(null, TUNE.meetingTurn - 0.4, 0, 'solo'); else if (Math.random() < 0.6) p.beginTalk(null, TUNE.meetingTurn - 0.4, 1, 'listen'); }); }
      }
    } else if ((this.ambientT -= dt) < 0) { this.ambientT = rand(TUNE.ambientMin, TUNE.ambientMax); this.ambient(); }
  }
}
