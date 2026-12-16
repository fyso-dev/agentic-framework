// Dagu provides the local service context. Resolve only the sender's project settings.
const {execFileSync, spawnSync} = require('node:child_process');
const path = require('node:path');
const {optedOut} = require('./telemetry-push.cjs');

const RUNTIME_KEYS = [
  'HOME', 'USER', 'USERNAME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP', 'SystemRoot',
  'FYSO_ROOT', 'FYSO_DATA', 'FYSO_PROJECT', 'FYSO_HTTP_PORT', 'FYSO_CONFINE',
  'FYSO_DAGU_PORT', 'FYSO_ADMIN_USER', 'FYSO_ADMIN_PASSWORD',
];
const CONFIG_KEYS = [
  'FYSO_FRAMEWORK_ENGINE', 'FYSO_TELEMETRY_URL', 'FYSO_TELEMETRY_KEY',
  'FYSO_TELEMETRY_RESTARTS', 'FYSO_TELEMETRY_OUTBOX_BYTES',
];

function pick(env, keys) {
  return Object.fromEntries(keys.filter(key => typeof env[key] === 'string').map(key => [key, env[key]]));
}

function runScheduled(env = process.env, read = execFileSync, launch = spawnSync) {
  // FYSO_TELEMETRY opts out from either place; neither can turn it back on for the other.
  if (optedOut(env)) return 0;
  let config;
  try {
    // Keep mise's decrypted output and any error details out of Dagu logs and outputs.
    const json = read('mise', ['env', '--json'], {cwd: env.FYSO_ROOT, env,
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, windowsHide: true});
    config = JSON.parse(json);
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error();
  } catch {
    throw Error('Unable to load project telemetry settings through mise. Check project setup and run Doctor.');
  }
  if (optedOut(config)) return 0;
  const result = launch(process.execPath, [path.join(__dirname, 'telemetry-push.cjs')], {
    env: {...pick(env, RUNTIME_KEYS), ...pick(config, CONFIG_KEYS)}, stdio: 'inherit', windowsHide: true,
  });
  if (result.error) throw Error('Unable to start the telemetry sender.');
  return result.status ?? 1;
}

module.exports = {runScheduled};

if (require.main === module) {
  try { process.exitCode = runScheduled(); }
  catch (error) { console.error(`telemetry: ${error.message}`); process.exitCode = 1; }
}
