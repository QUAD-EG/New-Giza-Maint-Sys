'use strict';

// Daily Cloud D1 -> Google Drive SQL backup (service account, no GitHub).
// Secrets: GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GDRIVE_REFRESH_TOKEN (OAuth, owner's account). Optional GDRIVE_FOLDER_ID.

const DEFAULT_FOLDER_ID = '1OjjdCxhBMV4sDPaY_9tNTO2WjLgOr4GI';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FILE_PREFIX = 'maint-d1-';

// sessions and push_subscriptions are intentionally excluded; pin_hash is kept (full restore).
const BACKUP_TABLES = [
  { name: 'branches', orderBy: 'id', cols: ['id', 'name', 'code', 'address', 'created_at'] },
  { name: 'equipment', orderBy: 'id', cols: ['id', 'branch_id', 'branch_deleted', 'name', 'model', 'serial', 'asset_code', 'location', 'qr_token', 'created_at'] },
  { name: 'users', orderBy: 'id', cols: ['id', 'name', 'username', 'pin_hash', 'role', 'branch_id', 'full_name', 'phone', 'job_title', 'profile_complete', 'active', 'created_at'] },
  { name: 'inventory', orderBy: 'id', cols: ['id', 'name', 'part_code', 'unit', 'quantity', 'previous_quantity', 'counted_quantity', 'counted_at', 'counted_by', 'description', 'branch_id', 'created_at', 'updated_at'] },
  { name: 'tickets', orderBy: 'id', cols: ['id', 'code', 'branch_id', 'equipment_id', 'requester_name', 'requester_role', 'requester_phone', 'maintenance_type', 'symptoms', 'fault_description', 'general_cause', 'status', 'assigned_to', 'confirm_token', 'requester_key', 'requester_user_id', 'resolution_note', 'created_at', 'assigned_at', 'closed_at', 'confirmed_at', 'rejection_reason'] },
  { name: 'ticket_actions', orderBy: 'id', cols: ['id', 'ticket_id', 'action', 'actor', 'note', 'created_at'] },
  { name: 'spare_parts', orderBy: 'id', cols: ['id', 'ticket_id', 'part_no', 'name', 'qty', 'notes'] },
  { name: 'purchase_requests', orderBy: 'id', cols: ['id', 'ticket_id', 'part_no', 'name', 'qty', 'notes', 'status', 'requested_by', 'created_at', 'approved_at', 'purchased_at'] },
  { name: 'inventory_issues', orderBy: 'id', cols: ['id', 'inventory_id', 'qty', 'branch_id', 'issued_by', 'notes', 'returned_qty', 'created_at'] },
  { name: 'inventory_returns', orderBy: 'id', cols: ['id', 'issue_id', 'qty', 'returned_by', 'created_at'] },
  { name: 'settings', orderBy: 'key', cols: ['key', 'value'] },
];

function sqlLiteral(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return String(v);
  return "'" + String(v).replace(/'/g, "''") + "'";
}

async function getSettingVal(db, key, fallback = '') {
  const r = await db.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r && r.value !== null && r.value !== undefined ? String(r.value) : fallback;
}

async function setSettingVal(db, key, val) {
  await db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).bind(key, String(val)).run();
}

async function buildSqlDump(db) {
  const lines = [
    `-- FM Maintenance Ticket System - D1 backup ${new Date().toISOString()}`,
    'PRAGMA foreign_keys = OFF;',
  ];
  for (const tbl of BACKUP_TABLES) {
    const { results = [] } = await db.prepare(
      `SELECT ${tbl.cols.join(', ')} FROM ${tbl.name} ORDER BY ${tbl.orderBy}`
    ).all();
    for (const row of results) {
      const vals = tbl.cols.map((c) => sqlLiteral(row[c]));
      lines.push(`INSERT OR REPLACE INTO ${tbl.name} (${tbl.cols.join(', ')}) VALUES (${vals.join(', ')});`);
    }
  }
  lines.push('PRAGMA foreign_keys = ON;');
  return lines.join('\n') + '\n';
}

async function getAccessToken(env, fetchImpl) {
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: String(env.GDRIVE_CLIENT_ID),
      client_secret: String(env.GDRIVE_CLIENT_SECRET),
      refresh_token: String(env.GDRIVE_REFRESH_TOKEN),
    }).toString(),
  });
  if (!res.ok) throw new Error(`Google token refresh failed (${res.status})`);
  const out = await res.json();
  if (!out || !out.access_token) throw new Error('Google token response missing access_token');
  return out.access_token;
}

async function uploadDump(token, folderId, name, text, fetchImpl) {
  const boundary = 'maintbackup' + Math.random().toString(36).slice(2);
  const meta = JSON.stringify({ name, parents: [folderId] });
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
    `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n` +
    `--${boundary}--`;
  const res = await fetchImpl(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    }
  );
  if (!res.ok) throw new Error(`Drive upload failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const out = await res.json();
  return out && out.id ? out.id : null;
}

// Owner decision: keep only the newest KEEP_LAST backups in the folder, delete the rest.
const KEEP_LAST = 2;
async function pruneOld(token, folderId, fetchImpl) {
  const q = `'${folderId}' in parents and name contains '${FILE_PREFIX}' and trashed = false`;
  const files = [];
  let pageToken = '';
  do {
    const url = 'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&includeItemsFromAllDrives=true&pageSize=100' +
      '&fields=' + encodeURIComponent('nextPageToken,files(id,name)') + '&q=' + encodeURIComponent(q) +
      (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
    const res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Drive list failed (${res.status})`);
    const out = await res.json();
    files.push(...(out.files || []));
    pageToken = out.nextPageToken || '';
  } while (pageToken);
  // names end in YYYY-MM-DD.sql, so a descending name sort is newest-first
  files.filter((f) => f.name.startsWith(FILE_PREFIX)).sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    .slice(KEEP_LAST).forEach((f) => f.stale = true);
  let deleted = 0;
  for (const f of files) {
    if (!f.stale) continue;
    const del = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}?supportsAllDrives=true`,
      { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
    if (del.ok || del.status === 404) deleted++;
  }
  return deleted;
}

async function maybeBackupD1ToDrive(env, { force = false, fetchImpl = fetch } = {}) {
  if (!env.GDRIVE_CLIENT_ID || !env.GDRIVE_CLIENT_SECRET || !env.GDRIVE_REFRESH_TOKEN) return { skipped: true, reason: 'no_key' };
  try {
    const db = env.DB;
    const today = new Date().toISOString().slice(0, 10);
    if (!force && (await getSettingVal(db, 'gdrive_last_backup_day', '')) === today) {
      return { skipped: true, reason: 'already_done_today' };
    }
    const folderId = String(env.GDRIVE_FOLDER_ID || DEFAULT_FOLDER_ID).trim();
    const sqlText = await buildSqlDump(db);
    const token = await getAccessToken(env, fetchImpl);
    const name = `${FILE_PREFIX}${today}.sql`;
    const fileId = await uploadDump(token, folderId, name, sqlText, fetchImpl);
    await setSettingVal(db, 'gdrive_last_backup_day', today);
    let pruned = 0;
    try { pruned = await pruneOld(token, folderId, fetchImpl); } catch (_) {}
    return { ok: true, name, fileId, pruned };
  } catch (err) {
    return { ok: false, error: err && err.message ? String(err.message).slice(0, 300) : 'unknown' };
  }
}

module.exports = {
  maybeBackupD1ToDrive,
};
