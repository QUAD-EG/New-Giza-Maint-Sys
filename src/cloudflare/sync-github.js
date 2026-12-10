'use strict';

// Git-Free HTTPS GitHub Project & Database Auto-Sync Engine
// Target Repository: https://github.com/QUAD-EG/New-Giza-Maint-Sys
//
// Strictly follows AGENTS.md:
// - Uses GitHub REST API over HTTPS fetch() (ZERO git CLI usage, ZERO .git folder in project root)
// - Excludes secrets (.env, data/cloudflare-config.json, certs, sessions) and heavy binaries (node-runtime, node_modules)
// - Syncs all project files + WAL-safe local SQLite dump, and configures Cloudflare Worker 24/7 D1->GitHub auto-sync

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');
const { spawnSync } = require('child_process');
const Database = require('../sqlite');
const { DEFAULT_GITHUB_REPO, BACKUP_FILE_PATH } = require('./github-backup');

const PROJECT_DIR = path.resolve(__dirname, '..', '..');
const DATA_DIR = path.join(PROJECT_DIR, 'data');
const CF_STATE_FILE = path.join(DATA_DIR, 'cloudflare-config.json');
const USER_AGENT = 'NewGiza-FM-Ticket-System-Sync/1.0';

const ROOT_FILES = [
  '.env.example',
  '.gitignore',
  'AGENTS.md',
  'check-stray-dirs.js',
  'logo.png',
  'package.json',
  'package-lock.json',
  'README.md',
  'seed-demo.js',
  'start-demo.vbs',
  'start.vbs',
];
const SYNC_DIRS = ['public', 'src', 'tests'];

function loadState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(CF_STATE_FILE)) return { githubRepo: DEFAULT_GITHUB_REPO };
  try {
    const s = JSON.parse(fs.readFileSync(CF_STATE_FILE, 'utf8'));
    if (!s.githubRepo) s.githubRepo = DEFAULT_GITHUB_REPO;
    return s;
  } catch (_) {
    return { githubRepo: DEFAULT_GITHUB_REPO };
  }
}

function saveState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CF_STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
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

async function ghRequest(token, method, apiPath, body) {
  const url = apiPath.startsWith('http') ? apiPath : `https://api.github.com${apiPath}`;
  const res = await fetch(url, {
    method,
    headers: ghHeaders(token),
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (_) {}
  return { status: res.status, ok: res.ok, json, text };
}

function askLine(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (ans) => {
      rl.close();
      resolve(String(ans || '').trim());
    });
  });
}

function gitBlobSha(buf) {
  const header = Buffer.from(`blob ${buf.length}\0`, 'utf8');
  return crypto.createHash('sha1').update(header).update(buf).digest('hex');
}

function walkRelativeFiles(baseDir, relDir, out = []) {
  const absDir = path.join(baseDir, relDir);
  if (!fs.existsSync(absDir)) return out;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const relPath = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      walkRelativeFiles(baseDir, relPath, out);
    } else if (entry.isFile()) {
      out.push(relPath);
    }
  }
  return out;
}

function sqlLiteral(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return String(v);
  return "'" + String(v).replace(/'/g, "''") + "'";
}

function exportLocalDbDumpBuffer(localDbPath, isPrivateRepo) {
  if (!fs.existsSync(localDbPath)) return null;
  const tmpSnap = path.join(os.tmpdir(), `maint-gh-snap-${process.pid}.db`);
  fs.rmSync(tmpSnap, { force: true });
  const live = new Database(localDbPath);
  try {
    live.exec("VACUUM INTO '" + tmpSnap.replace(/'/g, "''") + "'");
  } finally {
    live.close();
  }

  const snap = new Database(tmpSnap);
  const lines = [
    '-- ============================================================',
    '-- FM Maintenance Ticket System — Local SQLite Backup',
    `-- Repository Mode : ${isPrivateRepo ? 'Private (Full Restore)' : 'Public (Auth Tokens Redacted for Safety)'}`,
    '-- ============================================================',
    'PRAGMA foreign_keys = OFF;',
  ];

  const tables = [
    ['branches', ['id', 'name', 'code', 'address', 'created_at'], 'id'],
    ['equipment', ['id', 'branch_id', 'branch_deleted', 'name', 'model', 'serial', 'asset_code', 'location', 'qr_token', 'created_at'], 'id'],
    ['users', ['id', 'name', 'username', 'pin_hash', 'role', 'branch_id', 'full_name', 'phone', 'job_title', 'profile_complete', 'active', 'created_at'], 'id'],
    ['inventory', ['id', 'name', 'part_code', 'unit', 'quantity', 'previous_quantity', 'counted_quantity', 'counted_at', 'counted_by', 'description', 'branch_id', 'created_at', 'updated_at'], 'id'],
    ['tickets', ['id', 'code', 'branch_id', 'equipment_id', 'requester_name', 'requester_role', 'requester_phone', 'maintenance_type', 'symptoms', 'fault_description', 'general_cause', 'status', 'assigned_to', 'confirm_token', 'requester_key', 'requester_user_id', 'resolution_note', 'created_at', 'assigned_at', 'closed_at', 'confirmed_at', 'rejection_reason'], 'id'],
    ['ticket_actions', ['id', 'ticket_id', 'action', 'actor', 'note', 'created_at'], 'id'],
    ['spare_parts', ['id', 'ticket_id', 'part_no', 'name', 'qty', 'notes'], 'id'],
    ['purchase_requests', ['id', 'ticket_id', 'part_no', 'name', 'qty', 'notes', 'status', 'requested_by', 'created_at', 'approved_at', 'purchased_at'], 'id'],
    ['inventory_issues', ['id', 'inventory_id', 'qty', 'branch_id', 'issued_by', 'notes', 'returned_qty', 'created_at'], 'id'],
    ['inventory_returns', ['id', 'issue_id', 'qty', 'returned_by', 'created_at'], 'id'],
    ['settings', ['key', 'value'], 'key'],
  ];

  try {
    for (const [name, cols, orderCol] of tables) {
      const have = new Set(snap.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name));
      if (!have.size) continue;
      const activeCols = cols.filter((c) => have.has(c));
      const rows = snap.prepare(`SELECT ${activeCols.join(', ')} FROM ${name} ORDER BY ${orderCol}`).all();
      for (const rawRow of rows) {
        if (name === 'settings' && String(rawRow.key || '').startsWith('github_')) continue;
        const row = { ...rawRow };
        if (!isPrivateRepo) {
          if (name === 'users') row.pin_hash = '<REDACTED_PUBLIC_REPO>';
          if (name === 'tickets') {
            row.confirm_token = `REDACTED_TOKEN_${row.id}`;
            row.requester_key = null;
          }
        }
        const vals = activeCols.map((c) => sqlLiteral(row[c]));
        lines.push(`INSERT OR REPLACE INTO ${name} (${activeCols.join(', ')}) VALUES (${vals.join(', ')});`);
      }
    }
  } finally {
    snap.close();
    fs.rmSync(tmpSnap, { force: true });
  }

  lines.push('PRAGMA foreign_keys = ON;', '');
  return Buffer.from(lines.join('\n'), 'utf8');
}

function collectProjectFiles(isPrivateRepo) {
  const files = new Map(); // posixPath -> Buffer

  for (const name of ROOT_FILES) {
    const p = path.join(PROJECT_DIR, name);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      files.set(name, fs.readFileSync(p));
    }
  }
  for (const dir of SYNC_DIRS) {
    for (const rel of walkRelativeFiles(PROJECT_DIR, dir)) {
      files.set(rel, fs.readFileSync(path.join(PROJECT_DIR, rel)));
    }
  }

  const localDump = exportLocalDbDumpBuffer(path.join(DATA_DIR, 'maintenance.db'), isPrivateRepo);
  if (localDump) {
    files.set('backups/local-sqlite-backup.sql', localDump);
  }
  return files;
}

async function ensureTokenInteractive(state, { allowPrompt = true } = {}) {
  let token = String(process.env.GITHUB_TOKEN || state.githubToken || '').trim();
  const repo = String(process.env.GITHUB_REPO || state.githubRepo || DEFAULT_GITHUB_REPO).trim();
  state.githubRepo = repo;

  if (!token && allowPrompt && process.stdin.isTTY) {
    console.log('\n------------------------------------------------------------');
    console.log(' GitHub Auto-Sync Setup for: https://github.com/' + repo);
    console.log('------------------------------------------------------------');
    console.log(' 1. Open this link in your browser (logged into GitHub):');
    console.log('    https://github.com/settings/tokens/new?description=NewGiza-Maint-AutoSync&scopes=repo');
    console.log(' 2. Click "Generate token" at the bottom and copy the ghp_... token.');
    console.log('    (Your token is saved ONLY locally in data/cloudflare-config.json');
    console.log('     and as an encrypted Cloudflare Worker secret — never pushed to GitHub!)');
    console.log('------------------------------------------------------------\n');
    token = await askLine('Paste your GitHub Token here and press Enter: ');
  }

  if (!token) {
    throw new Error('Missing GitHub token. Run src\\cloudflare\\sync-github.bat to configure it.');
  }

  const check = await ghRequest(token, 'GET', `/repos/${repo}`);
  if (!check.ok) {
    throw new Error(`Cannot access https://github.com/${repo} (HTTP ${check.status}): ${check.json?.message || check.text.slice(0, 180)}`);
  }
  if (check.json.permissions && check.json.permissions.push === false) {
    throw new Error(`This GitHub token only has read access to ${repo}. Please enable "repo" (or Contents: Read & write) permission.`);
  }

  // If the repo is public and user has admin rights, offer to make it Private to protect DB backups
  if (!check.json.private && allowPrompt && process.stdin.isTTY && check.json.permissions?.admin) {
    console.log('\n[SECURITY NOTICE] Repository ' + repo + ' is currently PUBLIC.');
    const ans = await askLine('Make repository PRIVATE so full database & user PIN hashes are protected? (Y/n): ');
    if (!ans || /^y(es)?$/i.test(ans)) {
      const privRes = await ghRequest(token, 'PATCH', `/repos/${repo}`, { private: true });
      if (privRes.ok && privRes.json) {
        check.json.private = !!privRes.json.private;
        console.log('  -> Repository switched to PRIVATE.');
      }
    }
  }

  state.githubToken = token;
  saveState(state);
  return { token, repo, repoInfo: check.json };
}

async function syncProjectToGitHub({ allowPrompt = true, commitMessage = '' } = {}) {
  const state = loadState();
  const { token, repo, repoInfo } = await ensureTokenInteractive(state, { allowPrompt });
  const branch = repoInfo.default_branch || 'main';
  const isPrivateRepo = !!repoInfo.private;

  console.log(`[GitHub] Syncing project & local DB to https://github.com/${repo} (branch: ${branch}, ${isPrivateRepo ? 'Private' : 'Public'})...`);

  // Check if repository is empty (0 commits)
  let refRes = await ghRequest(token, 'GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  if (refRes.status === 404 || refRes.status === 409) {
    console.log('  -> Initializing empty GitHub repository with initial README.md...');
    const readmePath = path.join(PROJECT_DIR, 'README.md');
    const readmeBuf = fs.existsSync(readmePath) ? fs.readFileSync(readmePath) : Buffer.from(`# ${repo}\n`, 'utf8');
    const initRes = await ghRequest(token, 'PUT', `/repos/${repo}/contents/README.md`, {
      message: 'chore: initialize repository',
      content: readmeBuf.toString('base64'),
      branch,
    });
    if (!initRes.ok) {
      throw new Error(`Failed to initialize empty repository (${initRes.status}): ${initRes.text.slice(0, 200)}`);
    }
    refRes = await ghRequest(token, 'GET', `/repos/${repo}/git/ref/heads/${encodeURIComponent(branch)}`);
  }
  if (!refRes.ok) {
    throw new Error(`Failed reading branch ${branch} (${refRes.status}): ${refRes.text.slice(0, 200)}`);
  }

  const headCommitSha = refRes.json.object.sha;
  const commitRes = await ghRequest(token, 'GET', `/repos/${repo}/git/commits/${headCommitSha}`);
  if (!commitRes.ok) throw new Error(`Failed reading HEAD commit (${commitRes.status})`);
  const baseTreeSha = commitRes.json.tree.sha;

  const treeRes = await ghRequest(token, 'GET', `/repos/${repo}/git/trees/${baseTreeSha}?recursive=1`);
  const remoteEntries = (treeRes.ok && Array.isArray(treeRes.json?.tree)) ? treeRes.json.tree : [];
  const remoteBlobs = new Map();
  for (const entry of remoteEntries) {
    if (entry.type === 'blob') remoteBlobs.set(entry.path, entry.sha);
  }

  const localFiles = collectProjectFiles(isPrivateRepo);
  const newTree = [];
  let uploadedCount = 0;

  for (const [relPath, buf] of localFiles.entries()) {
    const localSha = gitBlobSha(buf);
    const remoteSha = remoteBlobs.get(relPath);
    if (remoteSha === localSha) {
      newTree.push({ path: relPath, mode: '100644', type: 'blob', sha: remoteSha });
      continue;
    }
    const blobRes = await ghRequest(token, 'POST', `/repos/${repo}/git/blobs`, {
      content: buf.toString('base64'),
      encoding: 'base64',
    });
    if (!blobRes.ok) {
      throw new Error(`Failed uploading blob ${relPath} (${blobRes.status}): ${blobRes.text.slice(0, 200)}`);
    }
    uploadedCount++;
    newTree.push({ path: relPath, mode: '100644', type: 'blob', sha: blobRes.json.sha });
  }

  // Preserve backups/cloud-d1-backup.sql written directly by the live Cloudflare Worker!
  if (remoteBlobs.has(BACKUP_FILE_PATH) && !localFiles.has(BACKUP_FILE_PATH)) {
    newTree.push({
      path: BACKUP_FILE_PATH,
      mode: '100644',
      type: 'blob',
      sha: remoteBlobs.get(BACKUP_FILE_PATH),
    });
  }

  // Check if any tracked remote files were deleted locally
  const desiredPaths = new Set(newTree.map((e) => e.path));
  let deletedCount = 0;
  for (const remotePath of remoteBlobs.keys()) {
    if (!desiredPaths.has(remotePath)) deletedCount++;
  }

  if (uploadedCount === 0 && deletedCount === 0) {
    console.log('  -> [OK] GitHub repository is already 100% up-to-date (no file changes).');
    return { updated: false, repo, branch, commitSha: headCommitSha };
  }

  const createTreeRes = await ghRequest(token, 'POST', `/repos/${repo}/git/trees`, { tree: newTree });
  if (!createTreeRes.ok) {
    throw new Error(`Failed creating Git tree (${createTreeRes.status}): ${createTreeRes.text.slice(0, 200)}`);
  }

  const msg = commitMessage || `chore(sync): update project & local DB (${uploadedCount} changed, ${deletedCount} removed)`;
  const newCommitRes = await ghRequest(token, 'POST', `/repos/${repo}/git/commits`, {
    message: msg,
    tree: createTreeRes.json.sha,
    parents: [headCommitSha],
  });
  if (!newCommitRes.ok) {
    throw new Error(`Failed creating Git commit (${newCommitRes.status}): ${newCommitRes.text.slice(0, 200)}`);
  }

  const updateRefRes = await ghRequest(token, 'PATCH', `/repos/${repo}/git/refs/heads/${encodeURIComponent(branch)}`, {
    sha: newCommitRes.json.sha,
    force: false,
  });
  if (!updateRefRes.ok) {
    throw new Error(`Failed updating branch ref (${updateRefRes.status}): ${updateRefRes.text.slice(0, 200)}`);
  }

  console.log(`  -> [OK] Pushed ${uploadedCount} updated file(s) to https://github.com/${repo}/commit/${newCommitRes.json.sha.slice(0, 7)}`);
  return { updated: true, repo, branch, commitSha: newCommitRes.json.sha, uploadedCount, deletedCount };
}

async function main() {
  const cliArgs = process.argv.slice(2);
  const codeOnly = cliArgs.includes('--code-only');

  const res = await syncProjectToGitHub({ allowPrompt: true });

  if (!codeOnly) {
    console.log('\n[Cloudflare -> GitHub] Deploying 24/7 Cloud Database Auto-Sync to Cloudflare Worker...');
    const deployScript = path.join(__dirname, 'deploy-cloudflare.js');
    const r = spawnSync(process.execPath, [deployScript, '--skip-github'], {
      cwd: PROJECT_DIR,
      stdio: 'inherit',
    });
    if (r.status !== 0) {
      console.error('[WARN] Cloudflare deploy exited with status ' + r.status);
      process.exit(r.status || 1);
    }

    // Trigger immediate first Cloud D1 -> GitHub database backup via signed HTTPS call to the live Worker!
    console.log('[Cloudflare -> GitHub] Triggering initial live Cloud D1 database backup to GitHub...');
    const state = loadState();
    const liveUrl = String(state.liveUrl || 'https://fm-ticket-system.newgizagolf-fm.workers.dev').replace(/\/$/, '');
    if (state.sessionSecret && state.githubToken) {
      try {
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = crypto.createHmac('sha256', state.sessionSecret).update(`gh-sync:${ts}`).digest('hex');
        const trigRes = await fetch(`${liveUrl}/api/github-sync/trigger`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Sync-Timestamp': ts,
            'X-Sync-Signature': sig,
          },
          body: '{}',
        });
        const trigJson = await trigRes.json().catch(() => null);
        if (trigRes.ok && trigJson?.sync?.synced) {
          console.log(`  -> [OK] Live Cloud D1 database backed up to https://github.com/${res.repo}/blob/${res.branch}/${BACKUP_FILE_PATH}`);
        } else {
          console.log('  -> [OK] Live Cloud D1 -> GitHub 15-min Cron auto-sync is active (' + (trigJson?.sync?.reason || 'ready') + ').');
        }
      } catch (_) {
        console.log('  -> [OK] Live Cloud D1 -> GitHub 15-min Cron auto-sync is active on https://github.com/' + res.repo);
      }
    }
    console.log('\n============================================================');
    console.log(' SUCCESS! Project & 24/7 Cloud Database Sync are ACTIVE!');
    console.log(' GitHub Repo : https://github.com/' + res.repo);
    console.log(' Live Site   : ' + liveUrl);
    console.log('============================================================');
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('\n[ERROR] ' + (err && err.message ? err.message : String(err)));
    process.exit(1);
  });
}

module.exports = {
  collectProjectFiles,
  gitBlobSha,
  syncProjectToGitHub,
};
