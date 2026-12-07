// HTTP tests for src/server.js. Uses a temporary public/ folder with fake stub files,
// so the tests do not depend on the frontend files.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer, DEFAULT_PUBLIC_DIR } from '../src/server.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ENTRY = path.resolve(TEST_DIR, '..', 'src', 'server.js');

const STUB_FILES = {
  'index.html': '<!doctype html><html lang="ar" dir="rtl"><title>stub</title></html>',
  'styles.css': 'body { margin: 0; }',
  'app.js': '// stub app',
  'validate.js': '// stub validate',
};

const EXPECTED_TYPES = {
  '/': 'text/html; charset=utf-8',
  '/styles.css': 'text/css; charset=utf-8',
  '/app.js': 'text/javascript; charset=utf-8',
  '/validate.js': 'text/javascript; charset=utf-8',
  '/api/health': 'application/json; charset=utf-8',
};

let server;
let baseUrl;
let publicDir;
let tmpRoot;
const logLines = [];

function listen(srv) {
  return new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function close(srv) {
  return new Promise((resolve) => srv.close(() => resolve()));
}

function assertSecurityHeaders(headers) {
  const csp = headers.get('content-security-policy');
  assert.ok(csp, 'CSP header missing');
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /default-src 'self'/);
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  assert.equal(headers.get('referrer-policy'), 'no-referrer');
  assert.equal(headers.get('cache-control'), 'no-cache');
}

// Sends raw bytes over TCP and returns everything the server sent before it closed.
function rawExchange(payload) {
  const { port } = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const socket = net.connect(Number(port), '127.0.0.1');
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      data += chunk;
    });
    socket.on('end', () => resolve(data));
    socket.on('close', () => resolve(data));
    socket.on('error', reject);
    socket.write(payload);
  });
}

before(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'p005-public-'));
  publicDir = path.join(tmpRoot, 'public');
  await fs.mkdir(publicDir);
  for (const [name, content] of Object.entries(STUB_FILES)) {
    await fs.writeFile(path.join(publicDir, name), content, 'utf8');
  }
  server = createServer({ publicDir, log: (line) => logLines.push(line) });
  baseUrl = await listen(server);
});

after(async () => {
  if (server) {
    await close(server);
  }
  if (tmpRoot) {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

describe('static routes (API-1 to API-4)', () => {
  for (const route of ['/', '/styles.css', '/app.js', '/validate.js']) {
    it(`GET ${route} returns 200 with the right content type and security headers`, async () => {
      const res = await fetch(baseUrl + route);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type'), EXPECTED_TYPES[route]);
      assertSecurityHeaders(res.headers);
      const body = await res.text();
      const file = route === '/' ? 'index.html' : route.slice(1);
      assert.equal(body, STUB_FILES[file]);
    });
  }

  it('ignores the query string on GET /', async () => {
    const res = await fetch(`${baseUrl}/?name=test&phone=0`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), STUB_FILES['index.html']);
  });

  it('HEAD / has the same status and headers as GET, with no body', async () => {
    const get = await fetch(baseUrl + '/');
    await get.text();
    const head = await fetch(baseUrl + '/', { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), get.headers.get('content-type'));
    assert.equal(head.headers.get('content-length'), get.headers.get('content-length'));
    assertSecurityHeaders(head.headers);
    assert.equal(await head.text(), '');
  });
});

describe('health (API-5)', () => {
  it('GET /api/health returns 200 with status ok and mode test', async () => {
    const res = await fetch(baseUrl + '/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), EXPECTED_TYPES['/api/health']);
    assert.deepEqual(await res.json(), { status: 'ok', mode: 'test' });
    assertSecurityHeaders(res.headers);
  });

  it('HEAD /api/health returns 200 with no body', async () => {
    const res = await fetch(baseUrl + '/api/health', { method: 'HEAD' });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '');
  });
});

describe('not found (404 not_found)', () => {
  for (const route of ['/missing', '/styles.css/', '/api/health/extra', '/..%2Fsecret']) {
    it(`GET ${route} returns 404 with the JSON error shape`, async () => {
      const res = await fetch(baseUrl + route);
      assert.equal(res.status, 404);
      assert.equal(res.headers.get('content-type'), EXPECTED_TYPES['/api/health']);
      assert.deepEqual(await res.json(), { error: { code: 'not_found', message: 'Not found' } });
      assertSecurityHeaders(res.headers);
    });
  }

  it('HEAD on an unknown path returns 404 with no body', async () => {
    const res = await fetch(baseUrl + '/missing', { method: 'HEAD' });
    assert.equal(res.status, 404);
    assert.equal(await res.text(), '');
  });
});

describe('method guard (405 method_not_allowed)', () => {
  const cases = [
    ['POST', '/'],
    ['POST', '/styles.css'],
    ['POST', '/some/other/path'],
    ['PUT', '/app.js'],
    ['DELETE', '/api/health'],
    ['PATCH', '/validate.js'],
    ['OPTIONS', '/'],
  ];

  for (const [method, route] of cases) {
    it(`${method} ${route} returns 405 with Allow and the JSON error shape`, async () => {
      const res = await fetch(baseUrl + route, {
        method,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: method === 'OPTIONS' ? undefined : 'name=test',
      });
      assert.equal(res.status, 405);
      assert.equal(res.headers.get('allow'), 'GET, HEAD');
      assert.deepEqual(await res.json(), {
        error: { code: 'method_not_allowed', message: 'Method not allowed' },
      });
      assertSecurityHeaders(res.headers);
    });
  }
});

describe('malformed requests', () => {
  it('a request line the parser rejects gets a 400 with the JSON error shape', async () => {
    const reply = await rawExchange('G@T / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
    assert.match(reply, /^HTTP\/1\.1 400 Bad Request/);
    assert.match(reply, /content-security-policy: default-src 'self'/i);
    assert.match(reply, /"code":"bad_request"/);
  });
});

describe('logging', () => {
  it('logs path without the query string', async () => {
    logLines.length = 0;
    const res = await fetch(`${baseUrl}/?secret=value123`);
    await res.text();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(logLines.length > 0, 'expected a log line');
    const last = logLines.at(-1);
    assert.equal(last.method, 'GET');
    assert.equal(last.path, '/');
    assert.equal(last.status, 200);
    assert.equal(JSON.stringify(logLines).includes('value123'), false);
  });
});

describe('internal error (500 internal_error)', () => {
  it('returns 500 with no stack trace when an allowlisted file is missing', async () => {
    const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'p005-empty-'));
    const srv = createServer({ publicDir: emptyDir, log: () => {} });
    const url = await listen(srv);
    try {
      const res = await fetch(url + '/');
      assert.equal(res.status, 500);
      const text = await res.text();
      assert.deepEqual(JSON.parse(text), {
        error: { code: 'internal_error', message: 'Internal server error' },
      });
      assert.equal(text.includes('at '), false, 'body must not contain a stack trace');
      assert.equal(text.includes(emptyDir), false, 'body must not contain file paths');
      assertSecurityHeaders(res.headers);
    } finally {
      await close(srv);
      await fs.rm(emptyDir, { recursive: true, force: true });
    }
  });
});

describe('real public/ folder (NFR-4)', () => {
  let realExists = false;
  before(async () => {
    try {
      await fs.access(path.join(DEFAULT_PUBLIC_DIR, 'index.html'));
      realExists = true;
    } catch {
      realExists = false;
    }
  });

  it('public/ has no external URLs and no inline handlers or style attributes', async (t) => {
    if (!realExists) {
      t.skip('workspace/public/index.html not present yet (frontend deliverable)');
      return;
    }
    const names = ['index.html', 'styles.css', 'app.js', 'validate.js'];
    for (const name of names) {
      const text = await fs.readFile(path.join(DEFAULT_PUBLIC_DIR, name), 'utf8');
      assert.equal(/https?:\/\//i.test(text), false, `${name} contains an external URL`);
    }
    const html = await fs.readFile(path.join(DEFAULT_PUBLIC_DIR, 'index.html'), 'utf8');
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'inline event handler found');
    assert.equal(/\sstyle\s*=/i.test(html), false, 'inline style attribute found');
  });
});

describe('startup (process level)', () => {
  it('exits with code 1 and a short message when PORT is invalid', async () => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: { ...process.env, PORT: 'abc' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const code = await new Promise((resolve) => child.on('exit', resolve));
    assert.equal(code, 1);
    assert.match(stderr, /PORT must be an integer from 1 to 65535/);
    assert.equal(stderr.includes('abc'), false, 'the invalid value must not be echoed');
  });

  it('starts, answers /api/health, and stops on SIGTERM', async () => {
    const probe = net.createServer();
    const port = await new Promise((resolve) => {
      probe.listen(0, '127.0.0.1', () => resolve(probe.address().port));
    });
    await close(probe);

    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      let ok = false;
      for (let attempt = 0; attempt < 50 && !ok; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        try {
          const res = await fetch(`http://127.0.0.1:${port}/api/health`);
          ok = res.status === 200 && (await res.json()).status === 'ok';
        } catch {
          ok = false;
        }
      }
      assert.equal(ok, true, 'server did not answer /api/health');
    } finally {
      const exited = new Promise((resolve) => child.on('exit', resolve));
      child.kill('SIGTERM');
      await exited;
    }
  });
});
