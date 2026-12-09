const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), path = require('path');
// Claude CLI >= 2.1.340 rejects Write(path) deny rules at startup ("only Edit(path) rules are matched"); use Edit(...) only.
test('server never passes Write(<path>) deny rules to the claude CLI', () => {
  const s = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf-8');
  assert.ok(!/Write\(\*\*/.test(s));
  assert.ok(/Edit\(\*\*\/pricing-internal\.json\)/.test(s));
});
