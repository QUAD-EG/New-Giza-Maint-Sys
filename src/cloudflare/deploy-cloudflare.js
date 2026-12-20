'use strict';

// Automated 1-Click Deployer for Cloudflare Workers + D1 (Cloud SQLite)
// - Uses bundled node-runtime (no global Node.js installation required)
// - Stages everything in %TEMP%\maint-cf-deploy (zero stray files in project root!)
// - Creates D1 database, applies schema.sql, migrates local data/maintenance.db on first deploy,
//   configures VAPID Web Push & SESSION_SECRET, and deploys the live HTTPS website.
//
// Usage:
//   ".\node-runtime\node.exe" "src\cloudflare\deploy-cloudflare.js"
//   ".\node-runtime\node.exe" "src\cloudflare\deploy-cloudflare.js" --prepare-only
//   ".\node-runtime\node.exe" "src\cloudflare\deploy-cloudflare.js" --fresh-db
//   ".\node-runtime\node.exe" "src\cloudflare\deploy-cloudflare.js" --force-sync-db

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const Database = require('../sqlite');
const helpers = require('./helpers');

const PROJECT_DIR = path.resolve(__dirname, '..', '..');
const NODE_RUNTIME_DIR = path.join(PROJECT_DIR, 'node-runtime');
const DATA_DIR = path.join(PROJECT_DIR, 'data');
const CF_STATE_FILE = path.join(DATA_DIR, 'cloudflare-config.json');

const args = process.argv.slice(2);
const prepareOnly = args.includes('--prepare-only');
const freshDb = args.includes('--fresh-db');
const forceSyncDb = args.includes('--force-sync-db');
const skipGithub = args.includes('--skip-github');

const nameIdx = args.indexOf('--name');
const pinIdx = args.indexOf('--admin-pin');

function loadDotEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function loadOrInitState(localEnv) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  let state = {};
  if (fs.existsSync(CF_STATE_FILE)) {
    try { state = JSON.parse(fs.readFileSync(CF_STATE_FILE, 'utf8')); } catch (_) { state = {}; }
  }
  state.workerName = (nameIdx >= 0 && args[nameIdx + 1]) ? args[nameIdx + 1] : (state.workerName || 'fm-ticket-system');
  state.dbName = state.dbName || 'fm-ticket-db';
  state.liveUrl = state.liveUrl || `https://${state.workerName}.newgizagolf-fm.workers.dev`;

  if (!state.sessionSecret || state.sessionSecret.length < 32) {
    state.sessionSecret = crypto.randomBytes(32).toString('hex');
  }

  if (!state.vapidPublicKey || !state.vapidPrivateKey) {
    if (localEnv.VAPID_PUBLIC_KEY && localEnv.VAPID_PRIVATE_KEY) {
      state.vapidPublicKey = localEnv.VAPID_PUBLIC_KEY;
      state.vapidPrivateKey = localEnv.VAPID_PRIVATE_KEY;
    } else {
      const webpush = require(path.join(PROJECT_DIR, 'node_modules', 'web-push'));
      const keys = webpush.generateVAPIDKeys();
      state.vapidPublicKey = keys.publicKey;
      state.vapidPrivateKey = keys.privateKey;
    }
  }
  if (!state.vapidSubject || state.vapidSubject === 'mailto:admin@example.com') {
    state.vapidSubject = (localEnv.VAPID_SUBJECT && localEnv.VAPID_SUBJECT !== 'mailto:admin@example.com')
      ? localEnv.VAPID_SUBJECT
      : 'mailto:newgizagolf@gmail.com';
  }

  const cliPin = (pinIdx >= 0 && args[pinIdx + 1]) ? args[pinIdx + 1] : '';
  const envPin = (localEnv.ADMIN_PIN && localEnv.ADMIN_PIN !== '1234' && localEnv.ADMIN_PIN.length >= 6) ? localEnv.ADMIN_PIN : '';
  state.adminPin = cliPin || state.adminPin || envPin || 'Admin@2026';

  fs.writeFileSync(CF_STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  return state;
}

function saveState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CF_STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function sqlLiteral(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return String(v);
  return "'" + String(v).replace(/'/g, "''") + "'";
}

async function exportLocalSqliteToSql(dbPath, outSqlFile, adminPinForFastHash) {
  const tmpSnap = path.join(os.tmpdir(), `maint-cf-snap-${process.pid}.db`);
  fs.rmSync(tmpSnap, { force: true });
  const srcDb = new Database(dbPath);
  try {
    srcDb.exec("VACUUM INTO '" + tmpSnap.replace(/'/g, "''") + "'");
  } finally {
    srcDb.close();
  }

  const snap = new Database(tmpSnap);
  const lines = ['-- Exported local SQLite data for Cloudflare D1'];
  try {
    const tables = [
      {
        name: 'branches',
        cols: ['id', 'name', 'code', 'address', 'created_at'],
      },
      {
        name: 'equipment',
        cols: ['id', 'branch_id', 'branch_deleted', 'name', 'model', 'serial', 'asset_code', 'location', 'qr_token', 'created_at'],
      },
      {
        name: 'users',
        cols: ['id', 'name', 'username', 'pin_hash', 'role', 'branch_id', 'full_name', 'phone', 'job_title', 'profile_complete', 'active', 'created_at'],
      },
      {
        name: 'inventory',
        cols: ['id', 'name', 'part_code', 'unit', 'quantity', 'previous_quantity', 'counted_quantity', 'counted_at', 'counted_by', 'description', 'branch_id', 'created_at', 'updated_at'],
      },
      {
        name: 'tickets',
        cols: ['id', 'code', 'branch_id', 'equipment_id', 'requester_name', 'requester_role', 'requester_phone', 'maintenance_type', 'symptoms', 'fault_description', 'general_cause', 'status', 'assigned_to', 'confirm_token', 'requester_key', 'requester_user_id', 'resolution_note', 'created_at', 'assigned_at', 'closed_at', 'confirmed_at', 'rejection_reason'],
      },
      {
        name: 'ticket_actions',
        cols: ['id', 'ticket_id', 'action', 'actor', 'note', 'created_at'],
      },
      {
        name: 'spare_parts',
        cols: ['id', 'ticket_id', 'part_no', 'name', 'qty', 'notes'],
      },
      {
        name: 'purchase_requests',
        cols: ['id', 'ticket_id', 'part_no', 'name', 'qty', 'notes', 'status', 'requested_by', 'created_at', 'approved_at', 'purchased_at'],
      },
      {
        name: 'inventory_issues',
        cols: ['id', 'inventory_id', 'qty', 'branch_id', 'issued_by', 'notes', 'returned_qty', 'created_at'],
      },
      {
        name: 'inventory_returns',
        cols: ['id', 'issue_id', 'qty', 'returned_by', 'created_at'],
      },
      {
        name: 'settings',
        cols: ['key', 'value'],
      },
    ];

    for (const tbl of tables) {
      const existingCols = new Set(snap.prepare(`PRAGMA table_info(${tbl.name})`).all().map((c) => c.name));
      if (!existingCols.size) continue;
      const activeCols = tbl.cols.filter((c) => existingCols.has(c));
      const rows = snap.prepare(`SELECT ${activeCols.join(', ')} FROM ${tbl.name}`).all();
      for (const row of rows) {
        // Skip old LAN IP base_url so the Worker auto-adopts its real HTTPS .workers.dev domain
        if (tbl.name === 'settings' && row.key === 'base_url') continue;

        // Pre-upgrade admin's bcrypt hash to fast WebCrypto PBKDF2 when matching adminPinForFastHash
        if (tbl.name === 'users' && String(row.username).toLowerCase() === 'admin' && adminPinForFastHash) {
          const check = await helpers.verifyPin(adminPinForFastHash, row.pin_hash);
          if (check.valid && check.needsUpgrade) {
            row.pin_hash = await helpers.hashPin(adminPinForFastHash);
          }
        }
        const vals = activeCols.map((c) => sqlLiteral(row[c]));
        lines.push(`INSERT OR REPLACE INTO ${tbl.name} (${activeCols.join(', ')}) VALUES (${vals.join(', ')});`);
      }
    }
  } finally {
    snap.close();
    fs.rmSync(tmpSnap, { force: true });
  }

  fs.writeFileSync(outSqlFile, lines.join('\n') + '\n', 'utf8');
  return lines.length - 1;
}

function patchCloudPublicAppJs(appJsPath) {
  let code = fs.readFileSync(appJsPath, 'utf8').replace(/\r\n/g, '\n');

  // 1) Add 1-click WhatsApp send button in notify-text modal
  code = code.replace(
    `modal('<h3>نص إشعار الواتساب</h3><textarea style="min-height:220px" dir="ltr">' + h(d.text) + '</textarea>' +\n        '<div class="actions"><button class="btn ghost" data-act="close-modal">إغلاق</button></div>');`,
    `modal('<h3>نص إشعار الواتساب</h3><textarea style="min-height:220px" dir="ltr">' + h(d.text) + '</textarea>' +\n        '<div class="actions" style="display:flex;gap:8px;flex-wrap:wrap">' +\n        '<a class="btn green" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(d.text) + '">📲 فتح وإرسال في واتساب</a>' +\n        '<button class="btn ghost" data-act="close-modal">إغلاق</button></div>');`
  );

  // 2) Add 1-click WhatsApp share button right after public QR ticket submission
  code = code.replace(
    `'<p><a href="' + h(d.confirmUrl) + '">🔗 رابط تأكيد الصيانة</a></p>' +`,
    `'<p><a href="' + h(d.confirmUrl) + '">🔗 رابط تأكيد الصيانة</a></p>' +\n        (d.whatsappShareText ? '<p style="margin:12px 0"><a class="btn green" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(d.whatsappShareText) + '">📲 إرسال البلاغ على واتساب بضغطة واحدة</a></p>' : '') +`
  );

  // 3) Add 1-click WhatsApp share button right after internal ticket submission
  code = code.replace(
    `'<p><a href="' + h(d.trackUrl) + '">🔗 تتبع الطلب</a> · <a href="' + h(d.confirmUrl) + '">🔗 تأكيد الصيانة</a></p>' +`,
    `'<p><a href="' + h(d.trackUrl) + '">🔗 تتبع الطلب</a> · <a href="' + h(d.confirmUrl) + '">🔗 تأكيد الصيانة</a></p>' +\n        (d.whatsappShareText ? '<p style="margin:12px 0"><a class="btn green" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(d.whatsappShareText) + '">📲 إرسال البلاغ على واتساب بضغطة واحدة</a></p>' : '') +`
  );

  fs.writeFileSync(appJsPath, code, 'utf8');
}

function writeWranglerConfig(stageDir, state) {
  const cfg = {
    name: state.workerName,
    main: 'worker.mjs',
    compatibility_date: '2025-03-01',
    compatibility_flags: ['nodejs_compat'],
    assets: {
      directory: './public',
      binding: 'ASSETS',
      not_found_handling: 'single-page-application',
      run_worker_first: ['/api/*', '/setup', '/t/*', '/requester'],
    },
    triggers: {
      crons: ['*/15 * * * *'],
    },
    d1_databases: [
      {
        binding: 'DB',
        database_name: state.dbName,
        database_id: state.databaseId || '00000000-0000-0000-0000-000000000000',
      },
    ],
  };
  fs.writeFileSync(path.join(stageDir, 'wrangler.jsonc'), JSON.stringify(cfg, null, 2) + '\n', 'utf8');
}

function stageBuildDir(state) {
  const stageDir = path.join(process.env.TEMP || os.tmpdir(), 'maint-cf-deploy');
  fs.mkdirSync(stageDir, { recursive: true });

  for (const f of ['worker.mjs', 'helpers.js', 'github-backup.js', 'gdrive-backup.js', 'schema.sql']) {
    fs.copyFileSync(path.join(__dirname, f), path.join(stageDir, f));
  }

  // Copy public/ frontend and enhance with 1-click WhatsApp buttons
  const pubDst = path.join(stageDir, 'public');
  fs.rmSync(pubDst, { recursive: true, force: true });
  fs.cpSync(path.join(PROJECT_DIR, 'public'), pubDst, { recursive: true });
  patchCloudPublicAppJs(path.join(pubDst, 'app.js'));

  // Copy minimal pure-JS node_modules required by helpers.js (qrcode, dijkstrajs, bcryptjs)
  const nmDst = path.join(stageDir, 'node_modules');
  fs.mkdirSync(nmDst, { recursive: true });
  for (const pkg of ['qrcode', 'dijkstrajs', 'bcryptjs']) {
    const srcPkg = path.join(PROJECT_DIR, 'node_modules', pkg);
    const dstPkg = path.join(nmDst, pkg);
    if (fs.existsSync(srcPkg) && !fs.existsSync(dstPkg)) {
      fs.cpSync(srcPkg, dstPkg, { recursive: true });
    }
  }

  fs.writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify({
    name: state.workerName,
    private: true,
  }, null, 2) + '\n', 'utf8');

  writeWranglerConfig(stageDir, state);
  return stageDir;
}

function runWrangler(stageDir, wranglerArgs, { interactive = false } = {}) {
  const nodeExe = fs.existsSync(path.join(NODE_RUNTIME_DIR, 'node.exe'))
    ? path.join(NODE_RUNTIME_DIR, 'node.exe')
    : process.execPath;
  const npxCliJs = path.join(NODE_RUNTIME_DIR, 'node_modules', 'npm', 'bin', 'npx-cli.js');

  const env = {
    ...process.env,
    PATH: `${NODE_RUNTIME_DIR}${path.delimiter}${process.env.PATH || ''}`,
  };
  if (interactive) delete env.CI;
  else env.CI = '1';

  if (fs.existsSync(npxCliJs)) {
    return spawnSync(nodeExe, [npxCliJs, '--loglevel=error', '--yes', 'wrangler@latest', ...wranglerArgs], {
      cwd: stageDir,
      env,
      encoding: 'utf8',
      stdio: interactive ? 'inherit' : 'pipe',
    });
  }

  return spawnSync('npx', ['--loglevel=error', '--yes', 'wrangler@latest', ...wranglerArgs], {
    cwd: stageDir,
    env,
    shell: true,
    encoding: 'utf8',
    stdio: interactive ? 'inherit' : 'pipe',
  });
}

function parseJsonArrayFromOutput(raw) {
  const s = String(raw || '');
  const start = s.indexOf('[');
  const end = s.lastIndexOf(']');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch (_) { return null; }
}

async function main() {
  const localEnv = loadDotEnv(path.join(PROJECT_DIR, '.env'));
  const state = loadOrInitState(localEnv);

  console.log('============================================================');
  console.log(' FM Ticket System — Free 24/7 Cloudflare Website Deployer');
  console.log(' Worker Name : ' + state.workerName);
  console.log(' D1 Database : ' + state.dbName);
  console.log('============================================================');

  const stageDir = stageBuildDir(state);
  const seedSqlPath = path.join(stageDir, 'data-seed.sql');
  const localDbPath = path.join(DATA_DIR, 'maintenance.db');
  let exportedCount = 0;
  if (!freshDb && fs.existsSync(localDbPath)) {
    exportedCount = await exportLocalSqliteToSql(localDbPath, seedSqlPath, state.adminPin);
    console.log(`[1/6] Prepared cloud stage & exported ${exportedCount} local SQLite rows -> ${stageDir}`);
  } else {
    console.log(`[1/6] Prepared clean cloud stage -> ${stageDir}`);
  }

  if (prepareOnly) {
    console.log('[OK] --prepare-only complete. Ready in: ' + stageDir);
    return;
  }

  // Step 2: Check Cloudflare login
  console.log('[2/6] Checking Cloudflare account login...');
  const who = runWrangler(stageDir, ['whoami']);
  if (who.status !== 0 || /not authenticated|login/i.test(String(who.stdout || '') + String(who.stderr || ''))) {
    console.log('  -> Opening your browser to sign in / sign up for a FREE Cloudflare account (no credit card needed)...');
    const login = runWrangler(stageDir, ['login'], { interactive: true });
    if (login.status !== 0) {
      console.error('[ERROR] Cloudflare login did not complete. Re-run this script when ready.');
      process.exit(1);
    }
  } else {
    console.log('  -> Authenticated with Cloudflare.');
  }

  // Step 3: Ensure D1 database exists
  console.log('[3/6] Ensuring Cloudflare D1 Cloud SQLite database exists...');
  if (!state.databaseId) {
    const listRes = runWrangler(stageDir, ['d1', 'list', '--json']);
    if (listRes.status === 0) {
      const list = parseJsonArrayFromOutput(listRes.stdout);
      const found = Array.isArray(list) && list.find((d) => d && d.name === state.dbName);
      if (found && found.uuid) state.databaseId = found.uuid;
    }
  }
  if (!state.databaseId) {
    console.log(`  -> Creating D1 database "${state.dbName}"...`);
    const createRes = runWrangler(stageDir, ['d1', 'create', state.dbName]);
    const combined = String(createRes.stdout || '') + '\n' + String(createRes.stderr || '');
    const uuidMatch = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(combined);
    if (!uuidMatch) {
      console.error('[ERROR] Could not create or parse D1 database ID:\n' + combined);
      process.exit(1);
    }
    state.databaseId = uuidMatch[0];
  }
  saveState(state);
  writeWranglerConfig(stageDir, state);
  console.log(`  -> D1 Database ID: ${state.databaseId}`);

  // Step 4: Apply schema.sql & migrate initial data (only if remote DB is empty or --force-sync-db)
  console.log('[4/6] Applying SQLite schema to Cloudflare D1...');
  const schemaRes = runWrangler(stageDir, ['d1', 'execute', state.dbName, '--remote', '--file=schema.sql', '--yes']);
  if (schemaRes.status !== 0) {
    console.error('[ERROR] Failed applying schema.sql:\n' + (schemaRes.stderr || schemaRes.stdout));
    process.exit(1);
  }

  if (!freshDb && exportedCount > 0 && fs.existsSync(seedSqlPath)) {
    let shouldSeed = forceSyncDb;
    if (!shouldSeed) {
      const countRes = runWrangler(stageDir, ['d1', 'execute', state.dbName, '--remote', '--command', 'SELECT COUNT(*) AS n FROM users', '--json']);
      if (countRes.status === 0) {
        const parsed = parseJsonArrayFromOutput(countRes.stdout);
        const n = Number(parsed?.[0]?.results?.[0]?.n ?? 0);
        if (Array.isArray(parsed) && n === 0) shouldSeed = true;
      }
    }
    if (shouldSeed) {
      console.log('  -> Migrating your local branches, equipment QR tokens, users, and tickets to Cloud D1...');
      const seedRes = runWrangler(stageDir, ['d1', 'execute', state.dbName, '--remote', '--file=data-seed.sql', '--yes']);
      if (seedRes.status !== 0) {
        console.warn('[WARN] Data seed warning:\n' + (seedRes.stderr || seedRes.stdout));
      } else {
        console.log('  -> Local data migrated to Cloud D1!');
      }
    } else {
      console.log('  -> Remote D1 already contains user data (skipping seed to protect live tickets; use --force-sync-db to overwrite).');
    }
  }

  // Step 5: Deploy Worker + Static Assets (interactive so first-time accounts can pick a free *.workers.dev subdomain)
  console.log('[5/6] Deploying Worker + Frontend Assets to Cloudflare...');
  console.log('  (Tip: If asked to register a free workers.dev subdomain, press Y and type e.g. newgizagolf)');
  const deployRes = runWrangler(stageDir, ['deploy'], { interactive: true });
  if (deployRes.status !== 0) {
    console.error('[ERROR] Deployment failed. Check the message above and re-run deploy-cloudflare.bat.');
    process.exit(1);
  }

  // Step 6: Upload production secrets atomically
  console.log('[6/6] Configuring SESSION_SECRET, ADMIN_PIN, and VAPID Web Push keys...');
  const secretsFile = path.join(stageDir, 'secrets.json');
  try {
    const secrets = {
      SESSION_SECRET: state.sessionSecret,
      ADMIN_PIN: state.adminPin,
      VAPID_PUBLIC_KEY: state.vapidPublicKey,
      VAPID_PRIVATE_KEY: state.vapidPrivateKey,
      VAPID_SUBJECT: state.vapidSubject,
    };
    if (state.githubToken) {
      secrets.GITHUB_TOKEN = state.githubToken;
      secrets.GITHUB_REPO = state.githubRepo || 'QUAD-EG/New-Giza-Maint-Sys';
    }
    fs.writeFileSync(secretsFile, JSON.stringify(secrets), 'utf8');
    const secRes = runWrangler(stageDir, ['secret', 'bulk', 'secrets.json']);
    if (secRes.status !== 0) {
      console.warn('[WARN] Could not upload secrets automatically:\n' + (secRes.stderr || secRes.stdout));
    }
  } finally {
    fs.rmSync(secretsFile, { force: true });
  }

  if (!skipGithub && state.githubToken) {
    try {
      const { syncProjectToGitHub } = require('./sync-github');
      await syncProjectToGitHub({ allowPrompt: false });
    } catch (ghErr) {
      console.warn('[WARN] GitHub project sync warning:', ghErr && ghErr.message ? ghErr.message : ghErr);
    }
  }

  console.log('\n============================================================');
  console.log(' LIVE! Your FM Ticket System is online 24/7 for FREE!');
  console.log(' Website URL : See the https://' + state.workerName + '.<your-subdomain>.workers.dev URL printed above!');
  console.log(' Admin Login : admin');
  console.log(' Admin PIN   : (your existing local Admin PIN / ' + (localEnv.ADMIN_PIN ? 'from .env' : state.adminPin) + ')');
  console.log('============================================================\n');
}

main().catch((err) => {
  console.error('[FATAL]', err && err.stack ? err.stack : err);
  process.exit(1);
});
