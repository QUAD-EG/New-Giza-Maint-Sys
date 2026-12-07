// Environment configuration for the test server.
// Only non-secret values: PORT and HOST (arch.json env_vars).
import net from 'node:net';

export const DEFAULT_PORT = 3000;
export const DEFAULT_HOST = '127.0.0.1';

const PORT_PATTERN = /^[0-9]{1,5}$/;
const HOST_LABEL_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const HOST_MAX_LENGTH = 253;

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

// Integer 1 to 65535. Undefined means "use default". Anything else is an error.
export function parsePort(raw) {
  if (raw === undefined) {
    return DEFAULT_PORT;
  }
  if (typeof raw !== 'string' || !PORT_PATTERN.test(raw)) {
    throw new ConfigError('PORT must be an integer from 1 to 65535.');
  }
  const port = Number(raw);
  if (port < 1 || port > 65535) {
    throw new ConfigError('PORT must be an integer from 1 to 65535.');
  }
  return port;
}

// IP address (v4 or v6) or hostname made of dot-separated labels. Undefined means default.
export function parseHost(raw) {
  if (raw === undefined) {
    return DEFAULT_HOST;
  }
  const invalid = new ConfigError('HOST must be an IP address or a hostname.');
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > HOST_MAX_LENGTH) {
    throw invalid;
  }
  if (net.isIP(raw) !== 0) {
    return raw;
  }
  const labels = raw.split('.');
  if (!labels.every((label) => HOST_LABEL_PATTERN.test(label))) {
    throw invalid;
  }
  return raw;
}

// Reads PORT and HOST from an environment object. Throws ConfigError on invalid input.
export function loadConfig(env = process.env) {
  return {
    port: parsePort(env.PORT),
    host: parseHost(env.HOST),
  };
}
