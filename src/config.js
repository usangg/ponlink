import fs from 'node:fs';

/**
 * Load a .env file without pulling in a dependency. Existing environment
 * variables win, so Docker/systemd settings are never overwritten.
 */
export function loadEnv(file = '.env') {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (!key || process.env[key] !== undefined) continue;
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

export function readConfig(env = process.env) {
  const demo = env.DEMO === '1' || env.DEMO === 'true';
  const auth =
    env.PONLINK_PASSWORD && env.PONLINK_PASSWORD.length > 0
      ? { username: env.PONLINK_USER || 'admin', password: env.PONLINK_PASSWORD }
      : null;
  return {
    demo,
    host: env.HOST || '0.0.0.0',
    port: Number(env.PORT) || 8080,
    dataDir: env.DATA_DIR || './data',
    historyPoints: Math.max(20, Math.min(600, Number(env.HISTORY_POINTS) || 120)),
    auth,
  };
}
