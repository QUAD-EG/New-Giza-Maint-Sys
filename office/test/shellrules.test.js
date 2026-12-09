'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { SAFE, BAD, SAFE_SH, BAD_SH } = require('../shellrules.js');

test('node and java toolchain are allowed', () => {
  for (const c of ['node', 'java', 'javac', 'jar', 'mvn', 'gradle', './mvnw', './gradlew']) assert.ok(SAFE_SH.includes(`Bash(${c}:*)`), c);
});
test('dangerous commands stay denied and never allowed', () => {
  for (const c of ['powershell', 'curl', 'git push', 'sudo', 'node -e', 'mvn deploy', 'gradle publish', 'jshell']) { assert.ok(BAD_SH.includes(`Bash(${c}:*)`), c); assert.ok(!SAFE.includes(c), c); }
  assert.ok(!SAFE.some((c) => /powershell|pwsh|curl|wget|ssh/.test(c)));
  assert.ok(BAD.length > 20);
});
test('server.js uses the shared rules', () => {
  const s = require('fs').readFileSync(require('path').join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(s, /require\('\.\/shellrules\.js'\)/);
});
