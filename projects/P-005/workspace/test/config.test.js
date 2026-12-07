// Unit tests for src/config.js (PORT and HOST validation).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConfigError, loadConfig, parseHost, parsePort } from '../src/config.js';

describe('PORT', () => {
  it('defaults to 3000 when unset', () => {
    assert.equal(parsePort(undefined), 3000);
  });

  for (const value of ['1', '80', '8080', '65535']) {
    it(`accepts ${value}`, () => {
      assert.equal(parsePort(value), Number(value));
    });
  }

  for (const value of ['0', '65536', '99999', '-1', '3000.5', 'abc', '', ' 3000', '3000 ', '0x1F', '1e3', '123456']) {
    it(`rejects ${JSON.stringify(value)}`, () => {
      assert.throws(() => parsePort(value), ConfigError);
    });
  }
});

describe('HOST', () => {
  it('defaults to 127.0.0.1 when unset', () => {
    assert.equal(parseHost(undefined), '127.0.0.1');
  });

  for (const value of ['127.0.0.1', '0.0.0.0', '::1', 'localhost', 'my-host.example']) {
    it(`accepts ${value}`, () => {
      assert.equal(parseHost(value), value);
    });
  }

  for (const value of ['', 'bad host', '-bad', 'bad-.host', 'a..b', 'http://127.0.0.1', 'a'.repeat(64)]) {
    it(`rejects ${JSON.stringify(value)}`, () => {
      assert.throws(() => parseHost(value), ConfigError);
    });
  }
});

describe('loadConfig', () => {
  it('returns defaults for an empty environment', () => {
    assert.deepEqual(loadConfig({}), { port: 3000, host: '127.0.0.1' });
  });

  it('reads PORT and HOST from the environment object', () => {
    assert.deepEqual(loadConfig({ PORT: '4100', HOST: 'localhost' }), { port: 4100, host: 'localhost' });
  });

  it('error messages do not echo the invalid value', () => {
    assert.throws(() => loadConfig({ PORT: 'secret-value' }), (err) => {
      assert.ok(err instanceof ConfigError);
      assert.equal(err.message.includes('secret-value'), false);
      return true;
    });
  });
});
