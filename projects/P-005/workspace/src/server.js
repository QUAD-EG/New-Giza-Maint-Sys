// HTTP server for the internal test page. Stdlib only (node:http).
// Serves the allowlisted public files, GET /api/health, and a JSON error shape.
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ConfigError, loadConfig } from './config.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PUBLIC_DIR = path.resolve(HERE, '..', 'public');

const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';

// Sent on every response, including errors and the raw 400 path.
export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
    "connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
});

// Allowlist of static routes (arch.json API-1 to API-4). Anything else is 404 or 405.
const STATIC_ROUTES = new Map([
  ['/', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', contentType: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', contentType: 'text/javascript; charset=utf-8' }],
  ['/validate.js', { file: 'validate.js', contentType: 'text/javascript; charset=utf-8' }],
]);

const HEALTH_PATH = '/api/health'; // API-5
const ALLOWED_METHODS = new Set(['GET', 'HEAD']);

const ERROR_BODIES = Object.freeze({
  400: { code: 'bad_request', message: 'Bad request' },
  404: { code: 'not_found', message: 'Not found' },
  405: { code: 'method_not_allowed', message: 'Method not allowed' },
  500: { code: 'internal_error', message: 'Internal server error' },
});

function errorJson(status) {
  return JSON.stringify({ error: ERROR_BODIES[status] });
}

// Writes a response. HEAD gets the same status and headers (including Content-Length) with no body.
function send(req, res, status, contentType, body, extraHeaders = {}) {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': buffer.length,
    ...extraHeaders,
  });
  res.end(req.method === 'HEAD' ? undefined : buffer);
}

function sendError(req, res, status, extraHeaders = {}) {
  send(req, res, status, JSON_CONTENT_TYPE, errorJson(status), extraHeaders);
}

function defaultLog({ method, path: requestPath, status, ms }) {
  // Method, path, status and time only. Query strings and bodies are never logged.
  console.log(`${new Date().toISOString()} ${method} ${requestPath} ${status} ${ms}ms`);
}

function createRequestHandler({ publicDir, log }) {
  const files = new Map();
  for (const [route, { file, contentType }] of STATIC_ROUTES) {
    files.set(route, { filePath: path.join(publicDir, file), contentType });
  }

  return async function handleRequest(req, res) {
    const startedAt = process.hrtime.bigint();
    let logPath = '-';
    res.on('finish', () => {
      log({
        method: req.method,
        path: logPath,
        status: res.statusCode,
        ms: Number((process.hrtime.bigint() - startedAt) / 1000000n),
      });
    });

    try {
      if (!ALLOWED_METHODS.has(req.method)) {
        sendError(req, res, 405, { Allow: 'GET, HEAD' });
        return;
      }

      let pathname;
      try {
        pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      } catch {
        sendError(req, res, 400);
        return;
      }
      logPath = pathname;

      if (pathname === HEALTH_PATH) {
        send(req, res, 200, JSON_CONTENT_TYPE, JSON.stringify({ status: 'ok', mode: 'test' }));
        return;
      }

      const route = files.get(pathname);
      if (!route) {
        sendError(req, res, 404);
        return;
      }

      const body = await fs.readFile(route.filePath);
      send(req, res, 200, route.contentType, body);
    } catch (err) {
      // Log the error code only: no stack trace and no request values.
      process.stderr.write(`internal_error: ${err?.code ?? 'unknown'}\n`);
      if (!res.headersSent) {
        sendError(req, res, 500);
      } else {
        res.destroy();
      }
    }
  };
}

// Malformed requests are rejected by the HTTP parser before the handler runs.
// Answer them with the same JSON error shape instead of the Node default text.
function handleClientError(err, socket) {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const body = errorJson(400);
  const headerLines = [
    'HTTP/1.1 400 Bad Request',
    `Content-Type: ${JSON_CONTENT_TYPE}`,
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    ...Object.entries(SECURITY_HEADERS).map(([name, value]) => `${name}: ${value}`),
  ];
  socket.end(`${headerLines.join('\r\n')}\r\n\r\n${body}`);
}

export function createServer({ publicDir = DEFAULT_PUBLIC_DIR, log = defaultLog } = {}) {
  const server = http.createServer(createRequestHandler({ publicDir, log }));
  server.on('clientError', handleClientError);
  return server;
}

async function main() {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`Startup error: ${err.message}\n`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }

  const server = createServer();
  server.on('error', (err) => {
    process.stderr.write(`Startup error: listen failed (${err.code ?? 'unknown'})\n`);
    process.exitCode = 1;
  });

  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  server.listen(config.port, config.host, () => {
    const hostForUrl = config.host.includes(':') ? `[${config.host}]` : config.host;
    console.log(`Listening on http://${hostForUrl}:${config.port}/ (mode: test)`);
  });
}

// Start only when run directly (npm start), not when imported by tests.
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(`Startup error: unexpected failure (${err?.code ?? 'unknown'})\n`);
    process.exitCode = 1;
  });
}
