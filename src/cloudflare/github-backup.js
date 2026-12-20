'use strict';

// Automatic 24/7 Cloud D1 -> GitHub SQL Backup Module for Cloudflare Workers
// - Pushes backups/cloud-d1-backup.sql via GitHub REST API whenever D1 data changes
// - Uses SHA-256 content hashing (excluding github_* internal settings) so unchanged DBs never create empty commits
// - Automatically redacts auth hashes/tokens if the target GitHub repository is Public

const nodeCrypto = require('node:crypto');

const DEFAULT_GITHUB_REPO = 'QUAD-EG/New-Giza-Maint-Sys';
const BACKUP_FILE_PATH = 'backups/cloud-d1-backup.sql';
const USER_AGENT = 'NewGiza-FM-Ticket-System-Sync/1.0';

const BACKUP_TABLES = [
  {
    name: 'branches',
    orderBy: 'id',
    cols: ['id', 'name', 'code', 'address', 'created_at'],
  },
  {
    name: 'equipment',
    orderBy: 'id',
    cols: ['id', 'branch_id', 'branch_deleted', 'name', 'model', 'serial', 'asset_code', 'location', 'qr_token', 'created_at'],
  },
  {
    name: 'users',
    orderBy: 'id',
    cols: ['id', 'name', 'username', 'pin_hash', 'role', 'branch_id', 'full_name', 'phone', 'job_title', 'profile_complete', 'active', 'created_at'],
  },
  {
    name: 'inventory',
    orderBy: 'id',
    cols: ['id', 'name', 'part_code', 'unit', 'quantity', 'previous_quantity', 'counted_quantity', 'counted_at', 'counted_by', 'description', 'branch_id', 'created_at', 'updated_at'],
  },
  {
    name: 'tickets',
    orderBy: 'id',
    cols: ['id', 'code', 'branch_id', 'equipment_id', 'requester_name', 'requester_role', 'requester_phone', 'maintenance_type', 'symptoms', 'fault_description', 'general_cause', 'status', 'assigned_to', 'confirm_token', 'requester_key', 'requester_user_id', 'resolution_note', 'created_at', 'assigned_at', 'closed_at', 'confirmed_at', 'rejection_reason'],
  },
  {
    name: 'ticket_actions',
    orderBy: 'id',
    cols: ['id', 'ticket_id', 'action', 'actor', 'note', 'created_at'],
  },
  {
    name: 'spare_parts',
    orderBy: 'id',
    cols: ['id', 'ticket_id', 'part_no', 'name', 'qty', 'notes'],
  },
  {
    name: 'purchase_requests',
    orderBy: 'id',
    cols: ['id', 'ticket_id', 'part_no', 'name', 'qty', 'notes', 'status', 'requested_by', 'created_at', 'approved_at', 'purchased_at'],
  },
  {
    name: 'inventory_issues',
    orderBy: 'id',
    cols: ['id', 'inventory_id', 'qty', 'branch_id', 'issued_by', 'notes', 'returned_qty', 'created_at'],
  },
  {
    name: 'inventory_returns',
    orderBy: 'id',
    cols: ['id', 'issue_id', 'qty', 'returned_by', 'created_at'],
  },
  {
    name: 'settings',
    orderBy: 'key',
    cols: ['key', 'value'],
  },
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

async function buildDeterministicD1SqlDump(db, { isPrivateRepo = true } = {}) {
  const bodyLines = ['PRAGMA foreign_keys = OFF;'];
  const counts = {};

  for (const tbl of BACKUP_TABLES) {
    const sql = `SELECT ${tbl.cols.join(', ')} FROM ${tbl.name} ORDER BY ${tbl.orderBy}`;
    const { results = [] } = await db.prepare(sql).all();
    let tableCount = 0;

    for (const rawRow of results) {
      if (tbl.name === 'settings' && String(rawRow.key || '').startsWith('github_')) {
        continue; // Exclude internal sync state keys to prevent self-triggering hash changes
      }
      const row = { ...rawRow };
      if (!isPrivateRepo) {
        if (tbl.name === 'users') {
          row.pin_hash = '<REDACTED_PUBLIC_REPO>';
        } else if (tbl.name === 'tickets') {
          row.confirm_token = `REDACTED_TOKEN_${row.id}`;
          row.requester_key = null;
        }
      }
      const vals = tbl.cols.map((c) => sqlLiteral(row[c]));
      bodyLines.push(`INSERT OR REPLACE INTO ${tbl.name} (${tbl.cols.join(', ')}) VALUES (${vals.join(', ')});`);
      tableCount++;
    }
    counts[tbl.name] = tableCount;
  }

  bodyLines.push('PRAGMA foreign_keys = ON;');
  const deterministicBody = bodyLines.join('\n');
  const contentHash = nodeCrypto.createHash('sha256')
    .update(deterministicBody + `|private=${isPrivateRepo ? '1' : '0'}`)
    .digest('hex');

  const header = [
    '-- ============================================================',
    '-- FM Maintenance Ticket System — Automated Cloud D1 Backup',
    `-- Repository Mode : ${isPrivateRepo ? 'Private (Full Restore)' : 'Public (Auth Tokens Redacted for Safety)'}`,
    `-- Content SHA-256 : ${contentHash}`,
    `-- Row Summary     : branches=${counts.branches || 0}, equipment=${counts.equipment || 0}, users=${counts.users || 0}, tickets=${counts.tickets || 0}, inventory=${counts.inventory || 0}`,
    '-- ============================================================',
    '',
  ].join('\n');

  return {
    sqlText: header + deterministicBody + '\n',
    contentHash,
    counts,
  };
}

function ghHeaders(token) {
  return {
    'Authorization': `Bearer ${token}`,
    'Accept': 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': USER_AGENT,
    'Content-Type': 'application/json',
  };
}

async function putFileToGitHub({ repo, branch, filePath, contentText, message, token, fetchImpl = fetch }) {
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const baseUrl = `https://api.github.com/repos/${repo}/contents/${encodedPath}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    let existingSha = null;
    const getRes = await fetchImpl(`${baseUrl}?ref=${encodeURIComponent(branch)}`, {
      method: 'GET',
      headers: ghHeaders(token),
    });
    if (getRes.status === 200) {
      const meta = await getRes.json();
      if (meta && meta.sha) existingSha = meta.sha;
    } else if (getRes.status !== 404 && getRes.status !== 409) {
      const errTxt = await getRes.text();
      throw new Error(`GitHub GET contents failed (${getRes.status}): ${errTxt.slice(0, 200)}`);
    }

    const body = {
      message,
      content: Buffer.from(contentText, 'utf8').toString('base64'),
      branch,
    };
    if (existingSha) body.sha = existingSha;

    const putRes = await fetchImpl(baseUrl, {
      method: 'PUT',
      headers: ghHeaders(token),
      body: JSON.stringify(body),
    });

    if (putRes.status === 200 || putRes.status === 201) {
      const out = await putRes.json();
      return { ok: true, commitSha: out?.commit?.sha || null };
    }
    // 409 Conflict means concurrent update changed file SHA; retry once
    if (putRes.status === 409 && attempt === 0) continue;

    const errTxt = await putRes.text();
    throw new Error(`GitHub PUT contents failed (${putRes.status}): ${errTxt.slice(0, 240)}`);
  }
  throw new Error('GitHub PUT conflict retry exhausted');
}

async function maybeSyncD1ToGitHub(env, { reason = 'auto', minIntervalMs = 30000, force = false, fetchImpl = fetch } = {}) {
  const token = String(env.GITHUB_TOKEN || '').trim();
  if (!token) return { synced: false, reason: 'no_token' };
  // Owner decision: the database goes ONLY to an explicitly configured PRIVATE backup repo, never the public code repo.
  const repo = String(env.GITHUB_REPO || '').trim();
  if (!repo || repo.toLowerCase() === DEFAULT_GITHUB_REPO.toLowerCase()) return { skipped: true, reason: 'no_private_backup_repo' };
  const db = env.DB;

  try {
    const now = Date.now();
    if (!force && minIntervalMs > 0) {
      const lastMs = Number(await getSettingVal(db, 'github_last_sync_ms', '0')) || 0;
      if (now - lastMs < minIntervalMs) {
        await setSettingVal(db, 'github_pending', '1');
        return { synced: false, reason: 'throttled' };
      }
    }

    // Fetch repo metadata (checks private vs public + default_branch)
    const repoRes = await fetchImpl(`https://api.github.com/repos/${repo}`, {
      method: 'GET',
      headers: ghHeaders(token),
    });
    if (!repoRes.ok) {
      const txt = await repoRes.text();
      throw new Error(`GitHub repo check failed (${repoRes.status}): ${txt.slice(0, 200)}`);
    }
    const repoInfo = await repoRes.json();
    const isPrivateRepo = !!repoInfo.private;
    if (!isPrivateRepo) return { skipped: true, reason: 'repo_not_private' };
    const branch = repoInfo.default_branch || 'main';

    const dump = await buildDeterministicD1SqlDump(db, { isPrivateRepo });
    const lastHash = await getSettingVal(db, 'github_last_hash', '');
    if (!force && dump.contentHash === lastHash) {
      await setSettingVal(db, 'github_pending', '0');
      return { synced: false, reason: 'unchanged', hash: dump.contentHash };
    }

    // Record attempt timestamp early to prevent parallel bursts
    await setSettingVal(db, 'github_last_sync_ms', String(now));

    const commitMsg = `chore(db-backup): auto-sync D1 database (${reason})`;
    const putOut = await putFileToGitHub({
      repo,
      branch,
      filePath: BACKUP_FILE_PATH,
      contentText: dump.sqlText,
      message: commitMsg,
      token,
      fetchImpl,
    });

    await setSettingVal(db, 'github_last_hash', dump.contentHash);
    await setSettingVal(db, 'github_last_sync_ms', String(Date.now()));
    await setSettingVal(db, 'github_pending', '0');
    await setSettingVal(db, 'github_last_error', '');

    return {
      synced: true,
      repo,
      branch,
      private: isPrivateRepo,
      hash: dump.contentHash,
      commitSha: putOut.commitSha,
      counts: dump.counts,
    };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    console.error('[GitHub Sync Error]', msg);
    try {
      await setSettingVal(db, 'github_pending', '1');
      await setSettingVal(db, 'github_last_error', msg.slice(0, 300));
    } catch (_) {}
    return { synced: false, reason: 'error', error: msg };
  }
}

module.exports = {
  DEFAULT_GITHUB_REPO,
  BACKUP_FILE_PATH,
  buildDeterministicD1SqlDump,
  maybeSyncD1ToGitHub,
};
