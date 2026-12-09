'use strict';
// Opens the app window and runs the server only while that window is open.
// Closing the window stops the server. Stdlib only. Log: %TEMP%\maint-launcher-PORT.log

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const PORT = process.env.PORT || 3000;
const BASE_URL = `http://localhost:${PORT}`;
const PROBE_URL = `${BASE_URL}/api/auth/me`;
const PROJECT_DIR = path.join(__dirname, '..');
const LOG_FILE = path.join(process.env.TEMP || os.tmpdir(), `maint-launcher-${PORT}.log`);
const PROFILE_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'MaintApp', `profile-${PORT}`);
const LOCK_FILE = path.join(PROFILE_DIR, 'lockfile');
const READY_TIMEOUT_MS = 60000;

let server = null;
let serverExited = false;
let stopping = false;

function log(msg) {
  try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${msg}\n`); } catch (_) { /* best effort */ }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Any HTTP answer means a server is up. The real instance answers plain HTTP with 301 to HTTPS,
// so requiring a 200 would never match there.
function probe(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function findBrowser() {
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function browserArgs() {
  return [
    `--app=${BASE_URL}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=msEdgeStartupBoost',
  ];
}

function startServer() {
  server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: PROJECT_DIR,
    env: process.env,
    windowsHide: true,
    stdio: 'ignore',
  });
  log(`server spawned pid=${server.pid}`);
  server.once('exit', (code, signal) => {
    serverExited = true;
    log(`server exited code=${code} signal=${signal}`);
  });
  server.once('error', (e) => {
    serverExited = true;
    log(`server spawn error: ${e.message}`);
  });
}

async function waitReady() {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (serverExited) return false;
    if (await probe(PROBE_URL, 1000)) return true;
    await sleep(500);
  }
  return false;
}

async function stopServer() {
  if (!server || serverExited) return;
  const pid = server.pid;
  // Tree kill, so child processes such as WhatsApp's Chromium do not get orphaned.
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  const end = Date.now() + 3000;
  while (!serverExited && Date.now() < end) await sleep(200);
  log(serverExited ? `server pid=${pid} stopped (taskkill /T /F)` : `server pid=${pid} still alive after 3s`);
}

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  await stopServer();
  log(`launcher exit code=${code}`);
  process.exit(code);
}

function openDefaultBrowser() {
  spawn('rundll32', ['url.dll,FileProtocolHandler', BASE_URL], { windowsHide: true, stdio: 'ignore' }).unref();
}

async function main() {
  log(`launcher start port=${PORT} url=${BASE_URL}`);
  const exe = findBrowser();

  if (await probe(PROBE_URL, 1000)) {
    log('server already running; not owned by this launcher');
    if (exe) {
      spawn(exe, browserArgs(), { stdio: 'ignore', windowsHide: true }).unref();
    } else {
      openDefaultBrowser();
    }
    return;
  }

  startServer();
  if (!(await waitReady())) {
    if (serverExited && await probe(PROBE_URL, 1000)) {
      // Another launcher started at the same moment and owns the server: just open a window.
      log('another launcher owns the server; opening window only');
      if (exe) spawn(exe, browserArgs(), { stdio: 'ignore', windowsHide: true }).unref();
      else openDefaultBrowser();
      return;
    }
    log('server did not become ready (exited or 60s timeout)');
    await shutdown(1);
    return;
  }
  log('server ready');

  if (!exe) {
    log('no Edge/Chrome found; opening default browser, server stays running');
    openDefaultBrowser();
    return;
  }

  try { fs.mkdirSync(PROFILE_DIR, { recursive: true }); } catch (_) { /* browser creates it anyway */ }

  spawn(exe, browserArgs(), { stdio: 'ignore', windowsHide: true }).unref();
  log('browser started; watching profile lockfile');
  // Edge keeps LOCK_FILE while any window of this profile is open, even after a process handoff.
  const appearBy = Date.now() + 20000;
  while (!fs.existsSync(LOCK_FILE) && Date.now() < appearBy) await sleep(500);
  if (!fs.existsSync(LOCK_FILE)) {
    log('browser window never appeared (20s); stopping server');
    await shutdown(1);
    return;
  }
  let missing = 0;
  while (missing < 3) {
    await sleep(1000);
    missing = fs.existsSync(LOCK_FILE) ? 0 : missing + 1;
  }
  log('browser window closed; stopping server');
  await shutdown(0);
}

process.on('SIGINT', () => { shutdown(0); });
process.on('SIGTERM', () => { shutdown(0); });
process.on('exit', () => {
  if (server && !serverExited) {
    spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  }
});

main().catch((e) => {
  log(`launcher error: ${e && e.message}`);
  shutdown(1);
});
