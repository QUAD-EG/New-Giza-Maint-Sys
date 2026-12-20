-- Cloudflare D1 (SQLite) Schema for FM Maintenance Ticket System
CREATE TABLE IF NOT EXISTS branches (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  code        TEXT UNIQUE,
  address     TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS equipment (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  branch_id      INTEGER REFERENCES branches(id) ON DELETE CASCADE,
  branch_deleted INTEGER NOT NULL DEFAULT 0,
  name           TEXT NOT NULL,
  model          TEXT,
  serial         TEXT,
  asset_code     TEXT,
  location       TEXT,
  qr_token       TEXT NOT NULL UNIQUE,
  created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_equipment_asset_code
  ON equipment(asset_code) WHERE asset_code IS NOT NULL AND asset_code <> '';
CREATE INDEX IF NOT EXISTS idx_equipment_branch ON equipment(branch_id);

CREATE TABLE IF NOT EXISTS users (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  name             TEXT NOT NULL,
  username         TEXT NOT NULL UNIQUE,
  pin_hash         TEXT NOT NULL,
  role             TEXT NOT NULL CHECK(role IN ('manager','technician','supervisor','requester','expenses_manager','ops_manager','ops_supervisor')),
  branch_id        INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  full_name        TEXT,
  phone            TEXT,
  job_title        TEXT,
  profile_complete INTEGER NOT NULL DEFAULT 0,
  active           INTEGER NOT NULL DEFAULT 1,
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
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

CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_branch ON tickets(branch_id);
CREATE INDEX IF NOT EXISTS idx_tickets_equipment ON tickets(equipment_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_requester_key ON tickets(requester_key);

CREATE TABLE IF NOT EXISTS ticket_actions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id  INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  action     TEXT NOT NULL,
  actor      TEXT NOT NULL,
  note       TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_actions_ticket ON ticket_actions(ticket_id);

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

CREATE INDEX IF NOT EXISTS idx_purchase_status ON purchase_requests(status);

CREATE TABLE IF NOT EXISTS inventory (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT NOT NULL,
  part_code         TEXT,
  unit              TEXT NOT NULL DEFAULT 'عدد',
  quantity          REAL NOT NULL DEFAULT 0,
  previous_quantity REAL,
  counted_quantity  REAL,
  counted_at        TEXT,
  counted_by        TEXT,
  description       TEXT,
  branch_id         INTEGER REFERENCES branches(id) ON DELETE SET NULL,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_inventory_branch ON inventory(branch_id);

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

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at);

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

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS sessions (
  sid     TEXT PRIMARY KEY,
  sess    TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires);
