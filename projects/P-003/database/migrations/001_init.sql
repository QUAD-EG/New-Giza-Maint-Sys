-- P-003 initial schema (SQLite, node:sqlite). Source: architecture/arch.json data_model.
-- Idempotent: every statement uses IF NOT EXISTS. Run inside one transaction by server/db.js.
-- Connection pragmas (foreign_keys=ON, journal_mode=WAL) are set per connection in db.js, not here.
-- Timestamps: ISO UTC text. Dates: Cairo local YYYY-MM-DD text. Surah/ayah: integers.
-- schema_migrations row for version 1 is written by db.js, not here.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version     INTEGER PRIMARY KEY,
  applied_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id             INTEGER PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE CHECK (length(username) BETWEEN 3 AND 40),
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('teacher', 'director')),
  full_name      TEXT NOT NULL CHECK (length(full_name) >= 1),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS halaqat (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 80),
  teacher_id  INTEGER NOT NULL REFERENCES users(id),
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
CREATE INDEX IF NOT EXISTS idx_halaqat_teacher_id ON halaqat(teacher_id);

CREATE TABLE IF NOT EXISTS students (
  id          INTEGER PRIMARY KEY,
  full_name   TEXT NOT NULL CHECK (length(full_name) BETWEEN 1 AND 100),
  halaqa_id   INTEGER NOT NULL REFERENCES halaqat(id),
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_students_halaqa_id ON students(halaqa_id);

CREATE TABLE IF NOT EXISTS student_halaqa_history (
  id          INTEGER PRIMARY KEY,
  student_id  INTEGER NOT NULL REFERENCES students(id),
  halaqa_id   INTEGER NOT NULL REFERENCES halaqat(id),
  from_date   TEXT NOT NULL CHECK (from_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  to_date     TEXT,
  CHECK (to_date IS NULL OR (to_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND to_date >= from_date))
);
CREATE INDEX IF NOT EXISTS idx_student_halaqa_history_student_from ON student_halaqa_history(student_id, from_date);
CREATE INDEX IF NOT EXISTS idx_student_halaqa_history_halaqa_id ON student_halaqa_history(halaqa_id);
-- At most one open (to_date NULL) assignment per student.
CREATE UNIQUE INDEX IF NOT EXISTS uq_student_halaqa_history_open ON student_halaqa_history(student_id) WHERE to_date IS NULL;

CREATE TABLE IF NOT EXISTS guardians (
  id            INTEGER PRIMARY KEY,
  mobile        TEXT NOT NULL UNIQUE CHECK (mobile GLOB '01[0125][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'),
  full_name     TEXT NOT NULL CHECK (length(full_name) >= 1),
  code_hash     TEXT,
  code_salt     TEXT,
  code_status   TEXT NOT NULL DEFAULT 'none' CHECK (code_status IN ('none', 'active', 'disabled')),
  code_version  INTEGER NOT NULL DEFAULT 0 CHECK (code_version >= 0),
  created_at    TEXT NOT NULL,
  CHECK ((code_hash IS NULL) = (code_salt IS NULL)),
  CHECK (code_status <> 'active' OR (code_hash IS NOT NULL AND code_salt IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS student_guardians (
  student_id   INTEGER NOT NULL REFERENCES students(id),
  guardian_id  INTEGER NOT NULL REFERENCES guardians(id),
  PRIMARY KEY (student_id, guardian_id)
);
CREATE INDEX IF NOT EXISTS idx_student_guardians_guardian_id ON student_guardians(guardian_id);

CREATE TABLE IF NOT EXISTS daily_records (
  id           INTEGER PRIMARY KEY,
  student_id   INTEGER NOT NULL REFERENCES students(id),
  record_date  TEXT NOT NULL CHECK (record_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  halaqa_id    INTEGER NOT NULL REFERENCES halaqat(id),
  attendance   TEXT NOT NULL CHECK (attendance IN ('present', 'absent')),
  recorded_by  INTEGER NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  CONSTRAINT uq_daily_records_student_date UNIQUE (student_id, record_date)
);
-- (student_id, record_date) is served by the UNIQUE constraint's automatic index.
CREATE INDEX IF NOT EXISTS idx_daily_records_halaqa_date ON daily_records(halaqa_id, record_date);
CREATE INDEX IF NOT EXISTS idx_daily_records_recorded_by ON daily_records(recorded_by);

CREATE TABLE IF NOT EXISTS memorization_entries (
  id               INTEGER PRIMARY KEY,
  daily_record_id  INTEGER NOT NULL REFERENCES daily_records(id) ON DELETE CASCADE,
  kind             TEXT NOT NULL CHECK (kind IN ('new', 'review')),
  start_surah      INTEGER NOT NULL CHECK (start_surah BETWEEN 1 AND 114),
  start_ayah       INTEGER NOT NULL CHECK (start_ayah >= 1),
  end_surah        INTEGER NOT NULL CHECK (end_surah BETWEEN 1 AND 114),
  end_ayah         INTEGER NOT NULL CHECK (end_ayah >= 1),
  rating           TEXT NOT NULL CHECK (rating IN ('excellent', 'good', 'repeat')),
  ayah_count       INTEGER NOT NULL CHECK (ayah_count >= 1),
  CHECK (start_surah < end_surah OR (start_surah = end_surah AND start_ayah <= end_ayah))
);
CREATE INDEX IF NOT EXISTS idx_memorization_entries_daily_record_id ON memorization_entries(daily_record_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash    TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
  subject_type  TEXT NOT NULL CHECK (subject_type IN ('user', 'guardian')),
  subject_id    INTEGER NOT NULL,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  expires_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_sessions_subject ON sessions(subject_type, subject_id);

CREATE TABLE IF NOT EXISTS login_attempts (
  id            INTEGER PRIMARY KEY,
  subject_type  TEXT NOT NULL CHECK (subject_type IN ('user', 'guardian')),
  identifier    TEXT NOT NULL,
  success       INTEGER NOT NULL CHECK (success IN (0, 1)),
  ip            TEXT,
  at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts_identifier_at ON login_attempts(identifier, at);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip_at ON login_attempts(ip, at);

CREATE TABLE IF NOT EXISTS audit_log (
  id           INTEGER PRIMARY KEY,
  at           TEXT NOT NULL,
  actor_type   TEXT NOT NULL,
  actor_id     INTEGER,
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    INTEGER,
  detail_json  TEXT CHECK (detail_json IS NULL OR json_valid(detail_json))
);
CREATE INDEX IF NOT EXISTS idx_audit_log_at ON audit_log(at);
