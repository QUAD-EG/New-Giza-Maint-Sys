-- ============================================================
-- FM Maintenance Ticket System — Local SQLite Backup
-- Repository Mode : Public (Auth Tokens Redacted for Safety)
-- ============================================================
PRAGMA foreign_keys = OFF;
INSERT OR REPLACE INTO branches (id, name, code, address, created_at) VALUES (11, 'G-lakes', 'BR-001', 'NH3', '2026-12-06 10:37:30');
INSERT OR REPLACE INTO equipment (id, branch_id, branch_deleted, name, model, serial, asset_code, location, qr_token, created_at) VALUES (5, 11, 0, 'Coffee Blender', 'Sm01', '6677q', 'AST-BR001-001', '', '793b4099647034c9b4d5747fc4d687acf9c1d944d173ee01', '2026-12-06 10:38:12');
INSERT OR REPLACE INTO users (id, name, username, pin_hash, role, branch_id, full_name, phone, job_title, profile_complete, active, created_at) VALUES (1, 'مدير الصيانة', 'admin', '<REDACTED_PUBLIC_REPO>', 'manager', NULL, 'مدير الصيانة', '0100000000', 'مدير صيانة', 1, 1, '2026-11-30 14:58:30');
INSERT OR REPLACE INTO tickets (id, code, branch_id, equipment_id, requester_name, requester_role, requester_phone, maintenance_type, symptoms, fault_description, general_cause, status, assigned_to, confirm_token, requester_key, requester_user_id, resolution_note, created_at, assigned_at, closed_at, confirmed_at, rejection_reason) VALUES (1, 'MT-20261206-8B1D20', 11, 5, 'مدير الصيانة', 'مدير صيانة', '0100000000', 'دورية', 'عطلانه', NULL, NULL, 'new', NULL, 'REDACTED_TOKEN_1', NULL, 1, NULL, '2026-12-06 10:39:49', NULL, NULL, NULL, NULL);
INSERT OR REPLACE INTO ticket_actions (id, ticket_id, action, actor, note, created_at) VALUES (1, 1, 'new', 'مدير الصيانة', 'تم إنشاء البلاغ', '2026-12-06 10:39:50');
INSERT OR REPLACE INTO settings (key, value) VALUES ('base_url', 'http://10.28.119.15:3000');
INSERT OR REPLACE INTO settings (key, value) VALUES ('oee_days_per_month', '30');
INSERT OR REPLACE INTO settings (key, value) VALUES ('oee_planned_hours', '15');
INSERT OR REPLACE INTO settings (key, value) VALUES ('whatsapp_group', 'جروب صيانه الجولف 🛠️🧰');
PRAGMA foreign_keys = ON;
