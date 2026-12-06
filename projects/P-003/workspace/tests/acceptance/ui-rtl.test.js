// Acceptance (markup level only): US-8 AC-8.1 / FR-12 Arabic RTL and phone viewport meta, served by the real app.
// Layout, horizontal scroll and 320 px behaviour need a browser and are NOT covered here (see qa/report.json, UNVERIFIED).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startApp } from '../helpers.js';

test('US-8 AC-8.1 / FR-12: entry page is Arabic RTL with a device-width viewport; app.css is served', async () => {
  const app = await startApp();
  try {
    const c = app.client();
    const html = await c.get('/');
    assert.equal(html.status, 200);
    assert.match(html.text, /<html[^>]*\blang="ar"/);
    assert.match(html.text, /<html[^>]*\bdir="rtl"/);
    assert.match(html.text, /<meta name="viewport" content="width=device-width, initial-scale=1"/);
    const css = await c.get('/css/app.css');
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type'), /text\/css/);
  } finally { await app.close(); }
});

test('US-8 AC-8.1: every staff view script is served (login, teacher, director, guardian views)', async () => {
  const app = await startApp();
  try {
    const c = app.client();
    for (const f of ['/js/app.js', '/js/api.js', '/js/ui.js', '/js/views/login.js', '/js/views/teacher.js', '/js/views/director.js', '/js/views/guardian.js']) {
      assert.equal((await c.get(f)).status, 200, f);
    }
  } finally { await app.close(); }
});
