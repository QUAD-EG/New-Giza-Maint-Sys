'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const Database = require('./sqlite');
const config = require('./config');

const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// الأدوار المعتمدة في جدول المستخدمين — أي إضافة لدور جديد تُحدَّث هنا وفي src/config.js / src/server.js
const USER_ROLE_CHECK = "CHECK(role IN ('manager','technician','supervisor','requester','expenses_manager','ops_manager','ops_supervisor'))";

db.exec(`
CREATE TABLE IF NOT EXISTS branches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  code        TEXT UNIQUE,
  address     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS equipment (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id   INTEGER REFERENCES branches(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  model       TEXT,
  serial      TEXT,
  asset_code  TEXT,
  location    TEXT,
  qr_token    TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  username    TEXT NOT NULL UNIQUE,
  pin_hash    TEXT NOT NULL,
  role        TEXT NOT NULL ${USER_ROLE_CHECK},
  branch_id   INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  full_name   TEXT,
  phone       TEXT,
  job_title   TEXT,
  profile_complete INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tickets (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  code              TEXT NOT NULL UNIQUE,
  branch_id         INTEGER NOT NULL REFERENCES branches(id),
  equipment_id      INTEGER REFERENCES equipment(id) ON DELETE SET NULL,
  requester_name    TEXT NOT NULL,
  requester_role    TEXT,
  requester_phone   TEXT,
  maintenance_type  TEXT NOT NULL DEFAULT 'دورية',
  symptoms          TEXT NOT NULL,
  fault_description TEXT,
  general_cause     TEXT,
  status            TEXT NOT NULL DEFAULT 'new',
  assigned_to       INTEGER REFERENCES users(id) ON DELETE SET NULL,
  confirm_token     TEXT NOT NULL UNIQUE,
  requester_key     TEXT UNIQUE,
  requester_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resolution_note   TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  assigned_at       TEXT,
  closed_at         TEXT,
  confirmed_at      TEXT,
  rejection_reason  TEXT
);

CREATE TABLE IF NOT EXISTS ticket_actions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  action     TEXT NOT NULL,
  actor      TEXT NOT NULL,
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS spare_parts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  part_no    TEXT,
  name       TEXT NOT NULL,
  qty        INTEGER NOT NULL DEFAULT 1,
  notes      TEXT
);

CREATE TABLE IF NOT EXISTS purchase_requests (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id    INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  part_no      TEXT,
  name         TEXT NOT NULL,
  qty          INTEGER NOT NULL DEFAULT 1,
  notes        TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  requested_by TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  approved_at  TEXT,
  purchased_at TEXT
);

CREATE TABLE IF NOT EXISTS inventory (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  part_code   TEXT,
  unit        TEXT NOT NULL DEFAULT 'عدد',
  quantity    REAL NOT NULL DEFAULT 0,
  counted_quantity REAL,
  counted_at  TEXT,
  counted_by  TEXT,
  description TEXT,
  branch_id   INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_inventory_branch ON inventory(branch_id);

-- سجل صرف المخزن: كل عملية صرف تخصم الرصيد وتُسجّل هنا (مدير/مشرف/فني)
CREATE TABLE IF NOT EXISTS inventory_issues (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  inventory_id INTEGER NOT NULL REFERENCES inventory(id) ON DELETE CASCADE,
  qty          INTEGER NOT NULL,
  branch_id    INTEGER NOT NULL REFERENCES branches(id),
  issued_by    TEXT NOT NULL,
  notes        TEXT,
  returned_qty INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_inventory_issues_inventory ON inventory_issues(inventory_id);
CREATE INDEX IF NOT EXISTS idx_inventory_issues_created ON inventory_issues(created_at);

-- سجل المرتجعات: كل مرتجع يزيد رصيد الصنف ويُسجّل هنا
CREATE TABLE IF NOT EXISTS inventory_returns (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_id    INTEGER NOT NULL REFERENCES inventory_issues(id) ON DELETE CASCADE,
  qty         INTEGER NOT NULL,
  returned_by TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_inventory_returns_issue ON inventory_returns(issue_id);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  link       TEXT,
  type       TEXT NOT NULL DEFAULT 'info',
  read_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint     TEXT NOT NULL UNIQUE,
  subscription TEXT NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_branch ON tickets(branch_id);
CREATE INDEX IF NOT EXISTS idx_tickets_equipment ON tickets(equipment_id);
CREATE INDEX IF NOT EXISTS idx_actions_ticket ON ticket_actions(ticket_id);
CREATE INDEX IF NOT EXISTS idx_equipment_branch ON equipment(branch_id);
CREATE INDEX IF NOT EXISTS idx_purchase_status ON purchase_requests(status);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
`);

// ترقية جدول المستخدمين: إضافة دور "مشرف فني" ثم دور "إدارة المصروفات"
try {
  const sql = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").get()?.sql || '';
  if (!sql.includes("'ops_manager'")) {
    db.pragma('foreign_keys = OFF');
    db.exec('BEGIN');
    db.exec(`
      CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        username TEXT NOT NULL UNIQUE,
        pin_hash TEXT NOT NULL,
        role TEXT NOT NULL ${USER_ROLE_CHECK},
        branch_id INTEGER REFERENCES branches(id) ON DELETE SET NULL,
        full_name TEXT,
        phone TEXT,
        job_title TEXT,
        profile_complete INTEGER NOT NULL DEFAULT 0,
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
    db.exec(`INSERT INTO users_new (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at)
             SELECT id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at FROM users`);
    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_new RENAME TO users');
    db.exec('COMMIT');
    db.pragma('foreign_keys = ON');
  }
} catch (e) {
  console.warn('تعذر ترقية جدول المستخدمين:', e.message);
}

// ترقية طلبات الشراء للسماح بطلبات مباشرة من المخزن (بدون تذكرة)
try {
  const info = db.prepare('PRAGMA table_info(purchase_requests)').all();
  if (info.some((c) => c.name === 'ticket_id' && c.notnull === 1)) {
    db.pragma('foreign_keys = OFF');
    db.exec('BEGIN');
    db.exec(`
      CREATE TABLE purchase_requests_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
        part_no TEXT,
        name TEXT NOT NULL,
        qty INTEGER NOT NULL DEFAULT 1,
        notes TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        requested_by TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        approved_at TEXT,
        purchased_at TEXT
      )`);
    db.exec(`INSERT INTO purchase_requests_new (id, ticket_id, part_no, name, qty, notes, status, requested_by, created_at, approved_at, purchased_at)
             SELECT id, ticket_id, part_no, name, qty, notes, status, requested_by, created_at, approved_at, purchased_at FROM purchase_requests`);
    db.exec('DROP TABLE purchase_requests');
    db.exec('ALTER TABLE purchase_requests_new RENAME TO purchase_requests');
    db.exec('COMMIT');
    db.pragma('foreign_keys = ON');
    db.exec('CREATE INDEX IF NOT EXISTS idx_purchase_status ON purchase_requests(status)');
  }
} catch (e) {
  console.warn('تعذر ترقية طلبات الشراء:', e.message);
}

// بيانات أولية (S2): لا حساب افتراضي بPIN 1234 في الوضع الحقيقي إلا بقرار صريح
const defaultPinError = '[أمان] الرقم السري الافتراضي 1234 للمدير ممنوع في الوضع الحقيقي. اضبط ADMIN_PIN بقيمة قوية أو ALLOW_DEFAULT_ADMIN_PIN=true صراحةً.';
if (db.prepare('SELECT COUNT(*) AS n FROM users').get().n === 0) {
  if (!config.createDefaultAdmin) {
    console.warn('[أمان] قاعدة بيانات فارغة ولم يُضبط ADMIN_PIN / CREATE_DEFAULT_ADMIN — لم يُنشأ أي مستخدم.');
  } else {
    // S2: نفس سياسة PIN الموحّدة — 6–128 حرفاً، مع استثناء 1234 المسموح به صراحةً للتجربة/الاختبار
    const adminPin = String(config.adminPin ?? '');
    if (adminPin === '1234' && !config.demo && !config.allowDefaultAdminPin) throw new Error(defaultPinError);
    if (!(adminPin === '1234' && (config.demo || config.allowDefaultAdminPin)) &&
        (adminPin.length < 6 || adminPin.length > 128))
      throw new Error('[أمان] ADMIN_PIN يجب أن يكون بين 6 و128 حرفاً.');
    db.prepare(`INSERT INTO users (name, username, pin_hash, role, full_name, phone, job_title, profile_complete)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1)`)
      .run('مدير الصيانة', 'admin', bcrypt.hashSync(adminPin, 10), 'manager', 'مدير الصيانة', '0100000000', 'مدير صيانة');
  }
}
// حتى لو كانت قاعدة البيانات قديمة: لا يعمل النظام في الإنتاج وكلمة سر المدير ما زالت 1234
if (!config.demo && !config.allowDefaultAdminPin) {
  const admin = db.prepare("SELECT pin_hash FROM users WHERE LOWER(username) = 'admin' AND active = 1").get();
  if (admin && bcrypt.compareSync('1234', admin.pin_hash)) throw new Error(defaultPinError);
}

// التهيئة الأولى فقط: القيمة المخصّصة الموجودة في قاعدة البيانات لا تُلمس (INSERT OR IGNORE أدناه).
const defaults = {
  whatsapp_group: config.whatsapp.groupName || config.defaultGroupForRole('manager'),
  base_url: config.baseUrl,
  oee_planned_hours: '15',
  oee_days_per_month: '30',
};
const setSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
for (const [k, v] of Object.entries(defaults)) setSetting.run(k, v);

function token(n = 24) {
  return crypto.randomBytes(n).toString('hex');
}

// ترقية قاعدة بيانات قديمة: السماح بطلبات "مشكلة عامة" بدون معدة
try {
  const info = db.prepare('PRAGMA table_info(tickets)').all();
  const has = (n) => info.some((c) => c.name === n);
  const needRebuild = (info.some((c) => c.name === 'equipment_id' && c.notnull === 1)) || !has('general_cause');
  if (needRebuild) {
    db.pragma('foreign_keys = OFF');
    db.exec('BEGIN');
    db.exec(`
      CREATE TABLE tickets_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        branch_id INTEGER NOT NULL REFERENCES branches(id),
        equipment_id INTEGER REFERENCES equipment(id) ON DELETE SET NULL,
        requester_name TEXT NOT NULL,
        requester_role TEXT,
        requester_phone TEXT,
        maintenance_type TEXT NOT NULL DEFAULT 'دورية',
        symptoms TEXT NOT NULL,
        fault_description TEXT,
        general_cause TEXT,
        status TEXT NOT NULL DEFAULT 'new',
        assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
        confirm_token TEXT NOT NULL UNIQUE,
        requester_key TEXT UNIQUE,
        requester_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        resolution_note TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        assigned_at TEXT,
        closed_at TEXT,
        confirmed_at TEXT,
        rejection_reason TEXT
      )`);
    const cols = ['id', 'code', 'branch_id', 'equipment_id', 'requester_name', 'requester_role', 'requester_phone',
      'maintenance_type', 'symptoms', 'fault_description', 'status', 'assigned_to', 'confirm_token',
      'requester_key', 'requester_user_id', 'resolution_note', 'created_at', 'assigned_at', 'closed_at',
      'confirmed_at', 'rejection_reason'].filter(has);
    db.exec(`INSERT INTO tickets_new (${cols.join(',')}, general_cause) SELECT ${cols.join(',')}, NULL FROM tickets`);
    db.exec('DROP TABLE tickets');
    db.exec('ALTER TABLE tickets_new RENAME TO tickets');
    db.exec('COMMIT');
    db.pragma('foreign_keys = ON');
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
      CREATE INDEX IF NOT EXISTS idx_tickets_branch ON tickets(branch_id);
      CREATE INDEX IF NOT EXISTS idx_tickets_equipment ON tickets(equipment_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_requester_key ON tickets(requester_key);
    `);
  }
} catch (e) {
  console.warn('تعذر ترقية جدول الطلبات:', e.message);
}

// ترقية قاعدة بيانات قديمة: السماح بمعدات «عامة» بلا فرع (branch_id = NULL)
try {
  const info = db.prepare('PRAGMA table_info(equipment)').all();
  const branchCol = info.find((c) => c.name === 'branch_id');
  if (branchCol && branchCol.notnull === 1) {
    db.pragma('foreign_keys = OFF');
    try {
      db.exec('BEGIN');
      db.exec(`
        CREATE TABLE equipment_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          branch_id INTEGER REFERENCES branches(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          model TEXT,
          serial TEXT,
          asset_code TEXT,
          location TEXT,
          qr_token TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )`);
      db.exec(`INSERT INTO equipment_new (id, branch_id, name, model, serial, asset_code, location, qr_token, created_at)
               SELECT id, branch_id, name, model, serial, asset_code, location, qr_token, created_at FROM equipment`);
      db.exec('DROP TABLE equipment');
      db.exec('ALTER TABLE equipment_new RENAME TO equipment');
      db.exec('COMMIT');
      db.exec('CREATE INDEX IF NOT EXISTS idx_equipment_branch ON equipment(branch_id)');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (_) {}
      throw e;
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }
} catch (e) {
  console.warn('تعذر ترقية جدول المعدات:', e.message);
}

// كود الأصل فريد: نُنظّف تكرارات البيانات القديمة ثم نضيف فهرس UNIQUE جزئي
// (القيم الفارغة/الغائبة مستبعدة حتى تبقى المعدات بلا كود مسموحة)
try {
  const dupes = db.prepare(`
    SELECT asset_code, MIN(id) AS keep_id FROM equipment
    WHERE asset_code IS NOT NULL AND asset_code <> ''
    GROUP BY asset_code HAVING COUNT(*) > 1
  `).all();
  if (dupes.length) {
    const upd = db.prepare('UPDATE equipment SET asset_code=? WHERE id=?');
    for (const d of dupes) {
      const others = db.prepare('SELECT id FROM equipment WHERE asset_code=? AND id<>? ORDER BY id')
        .all(d.asset_code, d.keep_id);
      others.forEach((r, i) => upd.run(`${d.asset_code}-${r.id}-${i + 1}`, r.id));
    }
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_equipment_asset_code
           ON equipment(asset_code) WHERE asset_code IS NOT NULL AND asset_code <> ''`);
} catch (e) {
  console.warn('تعذر إضافة فهرس كود الأصل الفريد:', e.message);
}

// Equipment whose branch was deleted stays in the system (branch_id = NULL) and is
// flagged branch_deleted = 1 so it shows as "N/A" instead of looking like general equipment.
try {
  const cols = db.prepare('PRAGMA table_info(equipment)').all().map((c) => c.name);
  if (!cols.includes('branch_deleted')) {
    db.exec('ALTER TABLE equipment ADD COLUMN branch_deleted INTEGER NOT NULL DEFAULT 0');
  }
} catch (e) {
  console.warn('تعذر إضافة عمود branch_deleted للمعدات:', e.message);
}

// كود الفرع يُولَّد من السيرفر: BR-001, BR-002, ... (أكبر لاحقة رقمية موجودة + 1).
// المعالج متزامن (Node أحادي الخيط)، والعمود UNIQUE يحمي من أي تكرار نادر.
function nextBranchCode() {
  let max = 0;
  for (const r of db.prepare("SELECT code FROM branches WHERE code LIKE 'BR-%'").all()) {
    const m = /^BR-(\d+)$/.exec(String(r.code || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return 'BR-' + String(max + 1).padStart(3, '0');
}

// ترقية آمنة ومتكررة: أي فرع بلا كود (NULL أو فارغ) يأخذ كوداً مولّداً. الأكواد الموجودة لا تُمسّ.
try {
  const blank = db.prepare("SELECT id FROM branches WHERE code IS NULL OR TRIM(code) = '' ORDER BY id").all();
  if (blank.length) {
    const upd = db.prepare('UPDATE branches SET code=? WHERE id=?');
    for (const r of blank) upd.run(nextBranchCode(), r.id);
  }
} catch (e) {
  console.warn('تعذر توليد أكواد الفروع الفارغة:', e.message);
}

// ترقية قاعدة بيانات قديمة
try {
  const userCols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  for (const [col, def] of [['full_name', 'TEXT'], ['phone', 'TEXT'], ['job_title', 'TEXT'], ['profile_complete', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!userCols.includes(col)) db.exec(`ALTER TABLE users ADD COLUMN ${col} ${def}`);
  }
  const ticketCols = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  if (!ticketCols.includes('requester_key')) {
    db.exec('ALTER TABLE tickets ADD COLUMN requester_key TEXT');
    const upd = db.prepare('UPDATE tickets SET requester_key = ? WHERE id = ?');
    for (const r of db.prepare('SELECT id FROM tickets').all()) upd.run(token(), r.id);
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_requester_key ON tickets(requester_key)');
  }
  if (!ticketCols.includes('requester_user_id')) db.exec('ALTER TABLE tickets ADD COLUMN requester_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL');
  const invCols = db.prepare('PRAGMA table_info(inventory)').all().map((c) => c.name);
  for (const [col, def] of [['part_code', 'TEXT'], ['counted_quantity', 'REAL'], ['counted_at', 'TEXT'], ['counted_by', 'TEXT']]) {
    if (!invCols.includes(col)) db.exec(`ALTER TABLE inventory ADD COLUMN ${col} ${def}`);
  }
  // ترقية آمنة لسجل الصرف: إضافة الكمية المرتجعة لقاعدة بيانات قديمة
  const issueCols = db.prepare('PRAGMA table_info(inventory_issues)').all().map((c) => c.name);
  if (!issueCols.includes('returned_qty')) db.exec('ALTER TABLE inventory_issues ADD COLUMN returned_qty INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at)');
} catch (e) {
  console.warn('تعذر ترقية قاعدة البيانات:', e.message);
}

// S4: كود غير متوقع — بادئة التاريخ + 6 أحرف عشوائية بدل رقم متسلسل يمكن تعداده
function ticketCode() {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const prefix = `MT-${ymd}-`;
  const exists = db.prepare('SELECT 1 FROM tickets WHERE code = ?');
  for (let i = 0; i < 20; i++) {
    const code = prefix + crypto.randomBytes(3).toString('hex').toUpperCase();
    if (!exists.get(code)) return code;
  }
  throw new Error('تعذر توليد كود طلب فريد');
}

function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function setSettingValue(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

// F1: includePrivate=false يستبعد بيانات مقدم الطلب الحساسة من تفاصيل التذكرة
// لأدوار الفني/المشرف (المدير وحده يحتفظ بها).
function fullTicket(id, includePrivate = true) {
  const t = db.prepare(`
    SELECT t.*, b.name AS branch_name, COALESCE(e.name, 'مشكلة عامة') AS equipment_name, e.model AS equipment_model,
           e.asset_code AS asset_code, e.serial AS serial, e.location AS location,
           u.name AS technician_name
    FROM tickets t
    JOIN branches b ON b.id = t.branch_id
    LEFT JOIN equipment e ON e.id = t.equipment_id
    LEFT JOIN users u ON u.id = t.assigned_to
    WHERE t.id = ?
  `).get(id);
  if (!t) return null;
  t.actions = db.prepare('SELECT * FROM ticket_actions WHERE ticket_id = ? ORDER BY id').all(id);
  t.parts = db.prepare('SELECT * FROM spare_parts WHERE ticket_id = ? ORDER BY id').all(id);
  if (!includePrivate) {
    delete t.confirm_token;
    delete t.requester_key;
    delete t.requester_phone;
  }
  return t;
}

function notifyUsers(ids, title, body, link, type = 'info') {
  const ins = db.prepare(`INSERT INTO notifications (user_id, title, body, link, type) VALUES (?,?,?,?,?)`);
  const seen = new Set();
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ins.run(id, title, body, link || null, type);
  }
}

function notifyRole(role, title, body, link, type = 'info') {
  const rows = db.prepare('SELECT id FROM users WHERE role = ? AND active = 1').all(role);
  notifyUsers(rows.map((r) => r.id), title, body, link, type);
}

module.exports = { db, token, ticketCode, nextBranchCode, getSetting, setSettingValue, fullTicket, notifyUsers, notifyRole };
