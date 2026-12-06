import test from 'node:test';
import assert from 'node:assert/strict';
import { SURAHS, TOTAL_AYAT, absIndex } from '../../server/quran.js';
import * as v from '../../server/validate.js';
import { todayIn, isValidDate, addDays, monthBounds, windowDays, isValidMonth } from '../../server/time.js';
import { hashSecret, verifySecret, generateCode, packPassword, checkPassword } from '../../server/auth.js';
import { loadConfig } from '../../server/config.js';

test('quran: 114 surahs, 6236 ayat', () => {
  assert.equal(SURAHS.length, 114);
  assert.equal(TOTAL_AYAT, 6236);
  assert.equal(SURAHS[1].ayat, 286);
  assert.equal(absIndex(114, 6), 6236);
});

test('mobile normalization', () => {
  assert.equal(v.normalizeMobile('+20 100 123 4567'), '01001234567');
  assert.equal(v.normalizeMobile('0020 111-123-4567'), '01111234567');
  assert.equal(v.normalizeMobile('1012345678'), '01012345678');
  assert.equal(v.normalizeMobile('٠١٠١٢٣٤٥٦٧٨'), '01012345678');
  assert.equal(v.normalizeMobile('01312345678'), null);
  assert.equal(v.normalizeMobile('123'), null);
  assert.equal(v.normalizeMobile(5), null);
});

test('entry validation', () => {
  const good = { kind: 'new', start_surah: 2, start_ayah: 1, end_surah: 2, end_ayah: 5, rating: 'good' };
  assert.equal(v.entry(good, 0).ayah_count, 5);
  assert.equal(v.entry({ ...good, end_surah: 3, end_ayah: 2 }, 0).ayah_count, 286 - 1 + 1 + 2);
  assert.throws(() => v.entry({ ...good, start_ayah: 6 }, 0), (e) => e.field === 'entries[0].start_ayah');
  assert.throws(() => v.entry({ ...good, end_ayah: 8, end_surah: 1 }, 1), (e) => e.field === 'entries[1].end_ayah' && e.message.includes('8'));
  const { rating, ...noRating } = good;
  assert.throws(() => v.entry(noRating, 0), (e) => e.field === 'entries[0].rating');
  assert.throws(() => v.entry({ ...good, extra: 1 }, 0), (e) => e.field === 'extra');
  assert.throws(() => v.entry({ ...good, kind: 'x' }, 0), (e) => e.field === 'entries[0].kind');
});

test('time helpers (Cairo)', () => {
  assert.equal(todayIn(new Date('2026-12-06T22:30:00Z')), '2026-12-07'); // UTC+2 in winter
  assert.equal(todayIn(new Date('2026-12-06T21:30:00Z')), '2026-12-06');
  assert.ok(isValidDate('2024-02-29')); assert.ok(!isValidDate('2026-02-29')); assert.ok(!isValidDate('2026-2-1'));
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
  assert.deepEqual(monthBounds('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(windowDays('2026-12-30'), { from: '2026-12-01', to: '2026-12-30' });
  assert.ok(isValidMonth('2026-12')); assert.ok(!isValidMonth('2026-13'));
});

test('hashing and codes', () => {
  const { hash, salt } = hashSecret('secret');
  assert.ok(verifySecret('secret', hash, salt));
  assert.ok(!verifySecret('secreT', hash, salt));
  const p = packPassword('password-12345');
  assert.ok(checkPassword('password-12345', p) && !checkPassword('nope', p));
  const c = generateCode();
  assert.match(c, /^[A-HJ-NP-Za-km-z2-9]{10}$/);
  assert.notEqual(c, generateCode());
});

test('config fails fast without SESSION_SECRET', () => {
  assert.throws(() => loadConfig({}), /SESSION_SECRET/);
  assert.equal(loadConfig({ SESSION_SECRET: 'x'.repeat(32) }).tz, 'Africa/Cairo');
});
