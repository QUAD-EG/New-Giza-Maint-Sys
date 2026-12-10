'use strict';

// Packages a clean Linux cloud deployment archive into %TEMP%\maint-cloud-bundle.tar.gz
// without writing anything into the project root (preserves check-stray-dirs.js contract)
// and without stopping any running local server on port 3000/3001.
//
// Usage:
//   cmd /c ".\node-runtime\node.exe" src\pack-cloud.js
//   cmd /c ".\node-runtime\node.exe" src\pack-cloud.js --with-db

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('./sqlite');

const PROJECT_DIR = path.resolve(__dirname, '..');
const args = process.argv.slice(2);
const withDb = args.includes('--with-db');

const outIdx = args.indexOf('--out');
const defaultOut = path.join(process.env.TEMP || os.tmpdir(), 'maint-cloud-bundle.tar.gz');
const outFile = path.resolve(outIdx >= 0 && args[outIdx + 1] ? args[outIdx + 1] : defaultOut);

// Guard: never allow output inside the project root directory.
const relToRoot = path.relative(PROJECT_DIR, outFile);
if (!relToRoot.startsWith('..') && !path.isAbsolute(relToRoot)) {
  console.error('[ERROR] Output archive must be outside the project root (e.g. %TEMP%).');
  process.exit(1);
}

const ITEMS = [
  'package.json',
  'package-lock.json',
  '.env.example',
  'logo.png',
  'seed-demo.js',
  'README.md',
  'public',
  'src',
];

const stageBase = fs.mkdtempSync(path.join(os.tmpdir(), 'maint-cloud-stage-'));
const stageApp = path.join(stageBase, 'maint-system');
fs.mkdirSync(stageApp, { recursive: true });

try {
  for (const item of ITEMS) {
    const srcPath = path.join(PROJECT_DIR, item);
    if (!fs.existsSync(srcPath)) continue;
    const dstPath = path.join(stageApp, item);
    fs.cpSync(srcPath, dstPath, { recursive: true });
  }

  // Normalize shell scripts in src/ to LF so Linux bash never fails on CRLF.
  const srcStage = path.join(stageApp, 'src');
  if (fs.existsSync(srcStage)) {
    for (const name of fs.readdirSync(srcStage)) {
      if (name.endsWith('.sh')) {
        const shFile = path.join(srcStage, name);
        const content = fs.readFileSync(shFile, 'utf8').replace(/\r\n/g, '\n');
        fs.writeFileSync(shFile, content, 'utf8');
      }
    }
  }

  // Optional WAL-safe live snapshot of data/maintenance.db via SQLite VACUUM INTO.
  const liveDbPath = path.join(PROJECT_DIR, 'data', 'maintenance.db');
  if (withDb) {
    if (!fs.existsSync(liveDbPath)) {
      console.warn('[WARN] --with-db requested, but data/maintenance.db does not exist yet. Skipping DB.');
    } else {
      const stageData = path.join(stageApp, 'data');
      fs.mkdirSync(stageData, { recursive: true });
      const snapPath = path.join(stageData, 'maintenance.db');
      const liveDb = new Database(liveDbPath);
      try {
        liveDb.exec("VACUUM INTO '" + snapPath.replace(/'/g, "''") + "'");
      } finally {
        liveDb.close();
      }
      console.log('[OK] Included WAL-consistent snapshot of data/maintenance.db');
    }
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  if (fs.existsSync(outFile)) fs.unlinkSync(outFile);

  const tarExe = fs.existsSync('C:\\Windows\\System32\\tar.exe') ? 'C:\\Windows\\System32\\tar.exe' : 'tar';
  const r = spawnSync(tarExe, ['-czf', outFile, '-C', stageBase, 'maint-system'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(String(r.stderr || '').trim() || ('tar exited with code ' + r.status));

  const sizeKb = Math.round(fs.statSync(outFile).size / 1024);
  console.log('[OK] Cloud bundle ready (' + sizeKb + ' KB): ' + outFile);
  if (!withDb) {
    console.log('[TIP] Pass --with-db if you want to migrate your existing branches, equipment QR codes, and tickets.');
  }
} finally {
  fs.rmSync(stageBase, { recursive: true, force: true });
}
