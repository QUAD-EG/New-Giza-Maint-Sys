'use strict';

// S3/N1: حماية محاولات الدخول — قفل مركّب (IP + اسم المستخدم) بدل قفل عالمي للحساب،
// مع TTL وتنظيف دوري وسقف لحجم الذاكرة، وعّداد منفصل لا يُمحى بنجاح عابر.

const LOGIN_MAX_FAILURES = 5;
const LOGIN_WINDOW_MS = 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const LOGIN_ENTRY_TTL_MS = 60 * 60 * 1000;
const LOGIN_MAP_MAX = 500;
const CLEANUP_INTERVAL_MS = 60 * 1000;

class LoginGuard {
  constructor(opts = {}) {
    this.maxFailures = opts.maxFailures || LOGIN_MAX_FAILURES;
    this.windowMs = opts.windowMs || LOGIN_WINDOW_MS;
    this.lockMs = opts.lockMs || LOGIN_LOCK_MS;
    this.ttl = opts.ttl || LOGIN_ENTRY_TTL_MS;
    this.max = opts.max || LOGIN_MAP_MAX;
    this.map = new Map();
    this.timer = setInterval(() => this.prune(), CLEANUP_INTERVAL_MS);
    if (this.timer.unref) this.timer.unref();
  }

  // مفاتيح منفصلة: IP (يمنع الهجوم على عدة أسماء)، اسم المستخدم (للتنبيه/التأخير فقط،
  // لا يُقفل عالمياً)، ومركّب IP|اسم (القفل الفعلي للحساب من نفس المصدر).
  keys(ip, username) {
    const u = String(username || '').trim().toLowerCase();
    return { ip: `ip:${ip}`, user: `user:${u}`, pair: `pair:${ip}|${u}` };
  }

  state(key, now = Date.now()) {
    let s = this.map.get(key);
    if (!s || now - s.lastAt > this.ttl || (s.blockedUntil && now >= s.blockedUntil)) {
      const total = s ? s.total : 0; // العدّاد التراكمي لا يُمحى
      s = { count: 0, firstAt: now, lastAt: now, blockedUntil: 0, total };
      this.map.set(key, s);
      if (this.map.size > this.max) this.evictOldest();
    }
    return s;
  }

  evictOldest() {
    let oldestKey = null; let oldestAt = Infinity;
    for (const [k, v] of this.map) {
      if (v.lastAt < oldestAt) { oldestAt = v.lastAt; oldestKey = k; }
    }
    if (oldestKey !== null) this.map.delete(oldestKey);
  }

  prune(now = Date.now()) {
    let removed = 0;
    for (const [k, v] of this.map) {
      const expired = now - v.lastAt > this.ttl ||
        (v.blockedUntil && now >= v.blockedUntil && v.count === 0 && now - v.lastAt > this.windowMs);
      if (expired) { this.map.delete(k); removed++; }
    }
    while (this.map.size > this.max) { this.evictOldest(); removed++; }
    return removed;
  }

  isBlocked(key, now = Date.now()) {
    const s = this.map.get(key);
    return !!s && !!s.blockedUntil && now < s.blockedUntil;
  }

  record(key, now = Date.now()) {
    const s = this.state(key, now);
    // نافذة المحاولات (LOGIN_WINDOW_MS): بعد انقضائها من أول محاولة يبدأ العدّ من جديد.
    // بدونها كانت المحاولات المتفرقة على مدى ساعة تتراكم فتقفل IP كاملاً.
    if (now - s.firstAt > this.windowMs) { s.count = 0; s.firstAt = now; }
    s.count++;
    s.total++;
    s.lastAt = now;
    if (s.count >= this.maxFailures) {
      s.blockedUntil = now + this.lockMs;
      s.count = 0;
      s.firstAt = now;
    }
    return s;
  }

  // نجاح عابر يُعيد نافذة المحاولات فقط، ويحتفظ بالعدّاد التراكمي منفصلاً
  clear(key, now = Date.now()) {
    const s = this.map.get(key);
    if (!s) return;
    s.count = 0;
    s.firstAt = now;
    s.blockedUntil = 0;
    s.lastAt = now;
  }

  delayFor(key) {
    const s = this.map.get(key);
    return 200 + Math.min(5, Math.floor((s ? s.total : 0) / 5)) * 200;
  }

  stop() { if (this.timer) clearInterval(this.timer); }
}

module.exports = {
  LoginGuard,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  LOGIN_LOCK_MS,
  LOGIN_ENTRY_TTL_MS,
  LOGIN_MAP_MAX,
};
