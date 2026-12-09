'use strict';
// Read-only guard: run at the START and END of every task.
// Usage (one documented line): cmd /c node "D:\ss\maint system final\check-stray-dirs.js"
// Checks the project root for unexpected entries and for empty/Arabic-named directories.
// Every unexpected name is STRAY whether it is a directory OR a plain file, even a
// 0-byte one (e.g. "console.log(p" created by an accidental ">" redirection).
const fs = require('fs');
const path = require('path');

const ROOT = 'D:\\ss\\maint system final';

// The root must contain these 19 entries (7 directories + 12 files); .wwebjs_cache is optional.
// .wwebjs_cache is a runtime cache created by whatsapp-web.js/Puppeteer whenever a
// live server (3000/3001) starts the bot; it is not a stray from a shell command.
const EXPECTED_ROOT = new Set([
  '.wwebjs_cache', 'node-runtime', 'node_modules', 'public', 'tests', 'src', 'data',
  '.env', '.env.example', '.gitignore', 'AGENTS.md', 'check-stray-dirs.js',
  'logo.png', 'package-lock.json', 'package.json', 'README.md', 'seed-demo.js',
  'start-demo.vbs', 'start.vbs',
]);

// These existing directories are allowed to be empty.
const ALLOWED_EMPTY = new Set([
  'node-runtime', 'node_modules', 'public', 'tests', 'src', 'data',
]);

const ARABIC = /[\u0600-\u06FF]/;
const problems = [];
const seen = new Set();

for (const name of fs.readdirSync(ROOT)) {
  seen.add(name);
  const full = path.join(ROOT, name);
  let st;
  try { st = fs.lstatSync(full); } catch (e) { continue; }

  const isDir = st.isDirectory() && !st.isSymbolicLink();
  let entries = [];
  if (isDir) {
    try { entries = fs.readdirSync(full); } catch (e) { entries = ['<unreadable>']; }
  }

  const unexpected = !EXPECTED_ROOT.has(name);
  const empty = isDir && entries.length === 0;
  const arabic = ARABIC.test(name);

  if (unexpected || arabic || (empty && !ALLOWED_EMPTY.has(name))) {
    problems.push({ name, unexpected, empty, arabic, entries: entries.length });
  }
}

const missing = [...EXPECTED_ROOT].filter((name) => !seen.has(name) && name !== '.wwebjs_cache');
console.log('ROOT inventory: ' + seen.size + '/' + EXPECTED_ROOT.size + ' expected entries.');
if (missing.length > 0) {
  console.log('NOTE - missing expected entries: ' + missing.map((n) => JSON.stringify(n)).join(', '));
}

if (problems.length === 0 && missing.length === 0) {
  console.log('CLEAN: no unexpected, empty or Arabic-named entries in project root.');
  process.exit(0);
}
if (problems.length > 0) {
  console.log('STRAY DIRECTORIES / ENTRIES FOUND (' + problems.length + '):');
  for (const p of problems) {
    console.log('  ' + JSON.stringify(p.name) +
      ' | unexpected=' + p.unexpected + ' | empty=' + p.empty + ' | arabic=' + p.arabic);
  }
}
console.log('Review with AGENTS.md section 1 before deleting anything.');
process.exit(1);
