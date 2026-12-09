'use strict';
// PreToolUse hook for employee runs (claude -p). Reads the tool call JSON on stdin and enforces directory
// boundaries technically: Write/Edit only inside QUAD_GUARD_WRITE dirs, Read/Glob/Grep only inside QUAD_GUARD_READ
// dirs, never a path listed in QUAD_GUARD_DENY. Dirs are absolute, separated by "|". Exit 2 = block (stderr goes to the agent).
// Fails closed: unreadable input or missing configuration blocks the call.
const fs = require('fs');
const path = require('path');

const split = (v) => String(v || '').split('|').map((x) => x.trim()).filter(Boolean);
function real(p) { // realpath of the nearest existing ancestor + the rest, so symlinks and not-yet-created files are handled
  let cur = path.resolve(p); const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch { /* go up */ }
    const up = path.dirname(cur); if (up === cur) return path.resolve(p);
    rest.push(path.basename(cur)); cur = up;
  }
}
const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
const inside = (child, dir) => { const c = norm(child), d = norm(dir); return c === d || c.startsWith(d.endsWith(path.sep) ? d : d + path.sep); };

// The secret price files: only runs started with QUAD_GUARD_ALLOW_SECRET=1 (finance, the manager chat) may touch them.
const SECRET_NAME = /pricing[-_. ]?internal|owner[-_. ]?margin/i;
// Bash for code employees: cwd is the project folder, so any way out of it (.., absolute, ~, variables, backticks) or any
// mention of a secret file is refused. Read/Grep/Glob tools do the inspection (they pass through the checks below).
function checkBash(cmd, env) {
  if (typeof cmd !== 'string' || !cmd || cmd.includes('\0')) return 'bad command';
  if (env.QUAD_GUARD_ALLOW_SECRET === '1') return null;
  cmd = cmd.replace(/\/dev\/null/g, 'NUL_');
  if (SECRET_NAME.test(cmd) || /(^|[\s/\\'"=])company[\\/]/i.test(cmd)) return 'secret price files are off limits for this employee';
  if (/(^|[\s;&|<>('"=:])\.\.([\\/\s;&|<>)'"]|$)/.test(cmd)) return 'shell commands must stay inside the project folder (no ..)';
  if (/(^|[\s;&|<>('"=])(\/|\\|~|[A-Za-z]:[\\/])/.test(cmd)) return 'shell commands must use relative paths inside the project folder';
  if (/[`$]/.test(cmd) || /%[A-Za-z_]+%/.test(cmd)) return 'variables and command substitution are not allowed in shell commands';
  return null;
}

// returns null when allowed, else a reason string
function check(call, env = process.env) {
  const tool = call && call.tool_name; const inp = (call && call.tool_input) || {};
  const cwd = (call && call.cwd) || process.cwd();
  if (tool === 'Bash') return checkBash(inp.command, env);
  const reads = split(env.QUAD_GUARD_READ).map(real), writes = split(env.QUAD_GUARD_WRITE).map(real), deny = split(env.QUAD_GUARD_DENY).map(real);
  if (!reads.length && !writes.length) return 'guard not configured';
  let target = null, mode;
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit') { target = inp.file_path; mode = 'write'; }
  else if (tool === 'Read') { target = inp.file_path; mode = 'read'; }
  else if (tool === 'Glob' || tool === 'Grep') { target = inp.path || cwd; mode = 'read'; }
  else return null; // other tools are governed by --allowedTools / --disallowedTools
  if (typeof target !== 'string' || !target || target.includes('\0')) return 'bad path';
  if (tool === 'Glob' && typeof inp.pattern === 'string' && (/(^|[\\/])\.\.([\\/]|$)/.test(inp.pattern) || /^([\\/~]|[A-Za-z]:)/.test(inp.pattern))) return 'glob pattern must be relative and stay inside the folder';
  const full = real(path.isAbsolute(target) ? target : path.resolve(cwd, target));
  if (env.QUAD_GUARD_ALLOW_SECRET !== '1' && SECRET_NAME.test(full)) return `${path.basename(full)} is off limits for this employee`;
  if (deny.some((d) => inside(full, d))) return `${path.basename(full)} is off limits for this employee`;
  // a search over a folder that contains a denied file would print its contents (Grep/Glob with any pattern)
  if (tool === 'Glob' || tool === 'Grep') if (deny.some((d) => inside(d, full) && /pricing-internal|owner-margin/i.test(path.basename(d)))) return `${path.basename(full)} contains files that are off limits; search a narrower folder`;
  const roots = mode === 'write' ? writes : reads.concat(writes);
  if (!roots.some((r) => inside(full, r))) return `${mode} outside this employee's allowed folders`;
  return null;
}

if (require.main === module) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => { raw += c; });
  process.stdin.on('end', () => {
    let why;
    try { why = check(JSON.parse(raw)); } catch { why = 'guard could not read the tool call'; }
    if (why) { process.stderr.write('BLOCKED by company guard: ' + why + '\n'); process.exit(2); }
    process.exit(0);
  });
}
module.exports = { check, real, inside };
