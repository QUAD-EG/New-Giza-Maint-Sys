-- ============================================================
-- FM Maintenance Ticket System — Automated Cloud D1 Backup
-- Repository Mode : Public (Auth Tokens Redacted for Safety)
-- Content SHA-256 : a9744457963c90ec742013f0d0911626fc44f4ad53e74a914c7369d76450d80b
-- Row Summary     : branches=8, equipment=1, users=6, tickets=0, inventory=0
-- ============================================================
PRAGMA foreign_keys = OFF;
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (12, 'G-Lakes', 'BR-001', 'New Giza', '2026-12-09 10:45:44');
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (13, 'Pizzaria Luca', 'BR-002', 'New Giza', '2026-12-09 10:46:03');
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (14, 'G-House', 'BR-003', 'New Giza', '2026-12-09 10:46:46');
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (15, 'Amberville', 'BR-004', 'New Giza', '2026-12-09 10:47:31');
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (16, 'Pastry', 'BR-005', 'New Giza Club', '2026-12-09 10:49:52');
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (17, 'Hospital Kitchen', 'BR-006', 'New Giza Hospital', '2026-12-09 10:50:12');
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (18, 'B1 Cafeteria', 'BR-007', 'New Giza Clinics', '2026-12-09 10:51:42');
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (19, 'Woodridge', 'BR-008', 'New Giza', '2026-12-09 10:52:12');
INSERT OR REPLACE INTO equipment (id, branch_id, branch_deleted, name, model, serial, asset_code, location, qr_token, created_at) VALUES (11, 12, 0, 'espresso machine', '', '', 'AST-BR001-001', '', '28112924472447766f10c294d9e7395a10c44d9885c7a1d4', '2026-12-13 09:56:58');
INSERT OR REPLACE INTO users (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at) VALUES (1, 'مدير الصيانة', 'admin', '<REDACTED_PUBLIC_REPO>', 'manager', NULL, 'مدير الصيانة', '0100000000', 'مدير صيانة', 1, 1, '2026-11-30 14:58:30');
INSERT OR REPLACE INTO users (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at) VALUES (2, 'محمود محفوظ', 'mahfouz', '<REDACTED_PUBLIC_REPO>', 'supervisor', NULL, NULL, NULL, NULL, 0, 1, '2026-12-09 10:35:09');
INSERT OR REPLACE INTO users (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at) VALUES (3, 'ابراهيم ناجي', 'ibrahim nagy', '<REDACTED_PUBLIC_REPO>', 'technician', NULL, NULL, NULL, NULL, 0, 1, '2026-12-09 14:17:27');
INSERT OR REPLACE INTO users (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at) VALUES (4, 'هشام ايهاب', 'hesham ehab', '<REDACTED_PUBLIC_REPO>', 'technician', NULL, NULL, NULL, NULL, 0, 1, '2026-12-09 14:18:24');
INSERT OR REPLACE INTO users (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at) VALUES (5, 'محمد ناصر', 'mohamed nasser', '<REDACTED_PUBLIC_REPO>', 'technician', NULL, NULL, NULL, NULL, 0, 1, '2026-12-09 14:19:24');
INSERT OR REPLACE INTO users (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at) VALUES (6, 'باسم احمد', 'Bassem Ahmed', '<REDACTED_PUBLIC_REPO>', 'requester', NULL, 'باسم احمد', '012', 'مدير العمليات', 1, 1, '2026-12-09 15:23:41');
INSERT OR REPLACE INTO settings (key, value) VALUES ('base_url', 'https://fm-ticket-system.newgizagolf-fm.workers.dev');
INSERT OR REPLACE INTO settings (key, value) VALUES ('oee_days_per_month', '30');
INSERT OR REPLACE INTO settings (key, value) VALUES ('oee_planned_hours', '15');
INSERT OR REPLACE INTO settings (key, value) VALUES ('whatsapp_group', 'جروب صيانه الجولف 🛠️🧰');
PRAGMA foreign_keys = ON;
