// Reads configuration from environment variables only. Fails fast on missing required ones.
export function loadConfig(env = process.env) {
  const secret = env.SESSION_SECRET || '';
  if (secret.length < 32) {
    throw new Error('SESSION_SECRET is required and must be at least 32 characters');
  }
  return {
    port: Number(env.PORT || 3000),
    dbPath: env.DB_PATH || 'data/app.db',
    sessionSecret: secret,
    cookieSecure: env.COOKIE_SECURE === '1',
    hostOrigin: env.HOST_ORIGIN || '',
    tz: env.TZ_NAME || 'Africa/Cairo',
    backupDir: env.BACKUP_DIR || 'backups',
    trustProxy: env.TRUST_PROXY === '1',
  };
}
