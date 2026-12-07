// CC-1 validate_booking tests (P-005, arch.json NFR-5).
// public/validate.js is a classic browser script, so it is loaded into a vm context.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const VALIDATE_PATH = fileURLToPath(new URL('../public/validate.js', import.meta.url));
const FIXTURE_PATH = fileURLToPath(new URL('./fixtures/booking.json', import.meta.url));

// validate.js sets BookingValidation on the global object of the context
// (globalThis, because the context has no window).
function loadValidator() {
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(VALIDATE_PATH, 'utf8'), sandbox, { filename: VALIDATE_PATH });
  assert.ok(sandbox.BookingValidation, 'validate.js must set BookingValidation');
  return sandbox.BookingValidation;
}

const api = loadValidator();
const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));
const TODAY = fixture.today;
const fixtureCases = fixture.cases;
const validCases = fixtureCases.filter((c) => c.expect.ok === true);
const invalidCases = fixtureCases.filter((c) => c.expect.ok === false);

// Objects built inside the vm context use another realm's prototypes.
// A JSON round trip gives plain objects so deepStrictEqual compares data only.
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function validate(input) {
  return plain(api.validate_booking(input));
}

const BASE = { name: 'Test User', phone: '01000000000', preferredDate: '2026-12-08', today: TODAY };

function withInput(overrides) {
  return { ...BASE, ...overrides };
}

function fixtureInput(c) {
  return { ...c.input, today: TODAY };
}

const ALLOWED_CODES = {
  name: ['required', 'length', 'chars'],
  phone: ['required', 'format'],
  preferredDate: ['required', 'invalid', 'past'],
};

describe('booking fixture (test/fixtures/booking.json)', () => {
  test('is marked as fake test data and has cases', () => {
    assert.equal(fixture.test_data, true);
    assert.ok(fixtureCases.length > 0);
  });

  test('every case is marked test_data and has a unique id', () => {
    const ids = new Set(fixtureCases.map((c) => c.id));
    assert.equal(ids.size, fixtureCases.length);
    for (const c of fixtureCases) {
      assert.equal(c.test_data, true, c.id);
    }
  });

  test('expected error keys and codes are CC-1 codes', () => {
    for (const c of invalidCases) {
      for (const [field, code] of Object.entries(c.expect.errors)) {
        assert.ok(ALLOWED_CODES[field], `${c.id}: unknown field ${field}`);
        assert.ok(ALLOWED_CODES[field].includes(code), `${c.id}: ${field}=${code}`);
      }
    }
  });

  test('every CC-1 error code is covered by at least one invalid case', () => {
    const seen = new Set();
    for (const c of invalidCases) {
      for (const [field, code] of Object.entries(c.expect.errors)) {
        seen.add(`${field}.${code}`);
      }
    }
    for (const [field, codes] of Object.entries(ALLOWED_CODES)) {
      for (const code of codes) {
        assert.ok(seen.has(`${field}.${code}`), `missing fixture case for ${field}.${code}`);
      }
    }
  });
});

describe('CC-1 validate_booking: invalid fixtures (NFR-5)', () => {
  test('every invalid fixture returns ok false', () => {
    assert.ok(invalidCases.length > 0);
    for (const c of invalidCases) {
      assert.equal(validate(fixtureInput(c)).ok, false, c.id);
    }
  });

  for (const c of invalidCases) {
    test(`${c.id}: errors and null values`, () => {
      const result = validate(fixtureInput(c));
      assert.equal(result.ok, false);
      assert.equal(result.values, null);
      assert.deepEqual(result.errors, c.expect.errors);
    });
  }
});

describe('CC-1 validate_booking: valid fixtures', () => {
  for (const c of validCases) {
    test(`${c.id}: ok true with normalised values`, () => {
      const input = fixtureInput(c);
      const result = validate(input);
      assert.equal(result.ok, true);
      assert.deepEqual(result.errors, {});
      assert.deepEqual(Object.keys(result.values).sort(), ['name', 'phone', 'preferredDate']);
      for (const [key, value] of Object.entries(c.expect.values)) {
        assert.equal(result.values[key], value, `${c.id}: values.${key}`);
      }
      // Phone value: only checked here as the same digits and plus sign.
      // The exact form is open (see todo test below, arch AA-4 vs design spec).
      assert.equal(
        result.values.phone.replace(/[ -]/g, ''),
        input.phone.replace(/[ -]/g, ''),
      );
    });
  }
});

describe('CC-1 validate_booking: name length boundaries', () => {
  test('2 and 100 code points are accepted', () => {
    assert.equal(validate(withInput({ name: 'A'.repeat(2) })).ok, true);
    assert.equal(validate(withInput({ name: 'A'.repeat(100) })).ok, true);
  });

  test('1 and 101 code points are rejected with length', () => {
    assert.deepEqual(validate(withInput({ name: 'A' })).errors, { name: 'length' });
    assert.deepEqual(validate(withInput({ name: 'A'.repeat(101) })).errors, { name: 'length' });
  });

  test('length is counted after trim and whitespace collapse', () => {
    assert.equal(validate(withInput({ name: `  ${'A'.repeat(100)}  ` })).ok, true);
  });
});

describe('CC-1 validate_booking: output shape and guards', () => {
  test('ok false returns null values and only the failing keys', () => {
    assert.deepEqual(validate(withInput({ phone: 'abc' })), {
      ok: false,
      values: null,
      errors: { phone: 'format' },
    });
  });

  test('invalid today (not YYYY-MM-DD) throws a TypeError', () => {
    assert.throws(
      () => api.validate_booking(withInput({ today: '2026-12-7' })),
      (err) => err.name === 'TypeError',
    );
  });

  test('phone value in result follows arch AA-4 (open decision F-3)', { todo: 'F-3: architecture to decide as entered or separators removed' }, () => {
    const result = validate(withInput({ phone: '+20 100-000 0000' }));
    assert.equal(result.values.phone, '+201000000000');
  });
});
