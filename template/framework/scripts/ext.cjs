// Extension installs in Node, so native Windows (no Bash) runs the same code as Linux and macOS:
// `add` (mise run ext:add), the panel's and the desktop app's `apply add`, and the two steps every
// change ends with, `refresh` and `activate`. ext.sh keeps update, remove, recover and configured,
// and calls these for the shared steps. Lifecycle stays with Copier (D31).
//
//   node framework/scripts/ext.cjs add <id|src> [-- copier args]
//   node framework/scripts/ext.cjs apply add <id> [-- -d key=value ...]     prints JSON
//   node framework/scripts/ext.cjs refresh | activate
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const windows = process.platform === 'win32';
const ID = /^[a-z][a-z0-9-]{1,30}$/;
class Failure extends Error {}
const fail = message => { throw new Failure(message); };

/**
 * Run a program to its end. `out`: where its standard output goes ('inherit', or 2 for stderr,
 * as ext.sh's `>&2`); `quiet` discards both. Returns its exit code; `check` fails on non-zero.
 */
function run(command, args, {out = 'inherit', quiet = false, check = true, env = process.env, capture = false} = {}) {
  const stdio = capture ? ['ignore', 'pipe', 'inherit'] : quiet ? 'ignore' : ['ignore', out, 'inherit'];
  const result = spawnSync(command, args, {stdio, env, encoding: 'utf8', windowsHide: true});
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (check && result.status !== 0) fail(`${command} ${args.slice(0, 3).join(' ')} failed (exit ${result.status ?? 1})`);
  return capture ? result.stdout : result.status;
}
const node = (args, options) => run(process.execPath, args, options);
const git = (args, options) => run('git', args, options);

/** Copier through the GitHub credential helper, as every framework Copier call (absolute: see ext.sh). */
function copier(args, options) {
  return node([path.resolve(__dirname, 'github-auth.cjs'), '--', 'uvx', '--python', '3.12.7', '--from', 'copier==9.19.1', 'copier', ...args], options);
}

/** Trust the extensions' mise files and regenerate what reads them (MCP config, panel data). */
function refresh(options = {}) {
  const {glob} = require('./extensions.cjs');
  for (const file of glob('.config/mise/conf.d/ext-*.toml')) run('mise', ['trust', file], options);
  // Re-enter mise so newly installed extension variables reach panel generation.
  run('mise', ['exec', '--', 'node', 'framework/scripts/mcp-config.cjs'], options);
  run('mise', ['exec', '--', 'node', 'framework/scripts/panel-data.cjs', 'config'], options);
}

/** Install pinned tools only when one is missing (lib.sh's install_tools). */
function installTools() {
  if (run('mise', ['install', '--dry-run-code'], {quiet: true, check: false}) === 0) return;
  run('mise', ['install'], {out: 2, env: {...process.env, MISE_YES: '1'}});
}

/** lib.sh's PC_SOCKET and `pc`: the Linux and macOS supervisor, over its Unix socket. */
function pcSocket(env = process.env) {
  return `/tmp/fyso-${env.FYSO_PROJECT || 'unknown'}-${env.FYSO_HTTP_PORT || 0}.sock`;
}
function pc(args, options) {
  const {glob} = require('./extensions.cjs');
  const configs = ['process-compose.yaml', ...glob('project/apps/*/process.yaml'), ...glob('extensions/*/process.yaml')].flatMap(file => ['-f', file]);
  const loads = args[0] === 'up' || (args[0] === 'project' && args[1] === 'update');
  return run('process-compose', [...(loads ? configs : []), ...args, '--unix-socket', pcSocket()], options);
}
function stackRunning() {
  if (windows) {
    const state = path.join(process.env.FYSO_DATA || '.data', 'windows-supervisor');
    return fs.existsSync(path.join(state, 'port'));
  }
  try { if (!fs.statSync(pcSocket()).isSocket()) return false; } catch { return false; }
  return pc(['process', 'list'], {quiet: true, check: false}) === 0;
}

/** Wait (at most a minute) until nothing listens on these loopback ports any more. */
function waitForPorts(ports, {timeoutMs = 60_000} = {}) {
  const listening = port => spawnSync(process.execPath, ['-e', `require('net').connect(${Number(port)},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`], {windowsHide: true}).status === 0;
  const end = Date.now() + timeoutMs;
  const wanted = ports.filter(port => /^\d+$/.test(String(port || '')));
  while (Date.now() < end && wanted.some(listening)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  // The last process may still release its files a moment after its listener.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2000);
}

/**
 * Load tools, processes and routes before a hook can contact its own service. Linux and macOS
 * reload the running supervisor and restart the login and the gateway, then run the hooks. Native
 * Windows renders its supervisor configuration at start, so a running project restarts
 * (`mise run down`, then `up` without its own hook run); then the hooks, failing on a failed one
 * as on Linux and macOS.
 */
function activate() {
  installTools();
  if (!stackRunning()) return;
  if (windows) {
    run('mise', ['run', '--raw', 'down'], {out: 2});
    // `down` returns before every service has exited: an OpenMausBot still closing holds its data
    // folder's lease, and a new one started at once exits (seen on the Windows runner).
    waitForPorts([process.env.FYSO_HTTP_PORT, process.env.FYSO_OMB_PORT, process.env.FYSO_OMB_WEBHOOK_PORT, process.env.FYSO_DAGU_PORT]);
    run('mise', ['run', '--raw', 'up'], {out: 2, env: {...process.env, FYSO_UP_SKIP_HOOKS: '1'}});
    run('mise', ['exec', '--', 'node', 'framework/scripts/connect-extensions.cjs'], {out: 2});
    return;
  }
  pc(['project', 'update'], {out: 2});
  // The login authority reads app access at startup (D58); sessions survive the restart.
  pc(['process', 'restart', 'web-auth'], {out: 2});
  pc(['process', 'restart', 'caddy'], {out: 2});
  run('mise', ['exec', '--', 'node', 'framework/scripts/connect-extensions.cjs'], {out: 2});
}

/** `ext:add <id|src> [-- copier args]`. A bare id comes from project/marketplaces.yaml's catalogs, pinned to its latest tag (D31). */
function add(argv, {apply = Boolean(process.env.EXT_APPLY), out = 'inherit'} = {}) {
  if (!argv.length) fail('Usage: mise run ext:add <id|src> [-- copier args]');
  let [src, ...args] = argv;
  if (args[0] === '--') args.shift();
  if (ID.test(src) && !fs.existsSync(src)) {
    const line = node(['framework/scripts/marketplace.cjs', 'resolve', src], {capture: true}).replace(/\r?\n$/, '');
    const tab = line.indexOf('\t');
    const ref = tab < 0 ? line : line.slice(tab + 1);
    src = tab < 0 ? line : line.slice(0, tab);
    if (!args.includes('--vcs-ref') && ref) args.push('--vcs-ref', ref);
  }
  // Copier saves the source in the answers file, which check-paths scans before every
  // snapshot: keep machine-specific paths out of it.
  if (src.startsWith('~/')) src = path.join(process.env.HOME || process.env.USERPROFILE || '', src.slice(2));
  if (path.isAbsolute(src)) {
    const inside = path.relative(process.cwd(), src);
    if (inside && !inside.startsWith('..') && !path.isAbsolute(inside)) src = inside.split(path.sep).join('/');
    else {
      const message = `${src} is a path of this machine; it would be saved in .copier-answers.ext-*.yml and fail check-paths (snapshots). Publish the extension to git (gh:org/repo).`;
      if (apply) fail(message);
      console.error(`warning: ${message}`);
    }
  }
  // First free port of the extension block, for templates that ask `extension_port`.
  if (!args.some(arg => arg.includes('extension_port='))) {
    const used = new Set(Object.entries(process.env).filter(([name]) => /^FYSO_EXT_[A-Z0-9_]*_PORT$/.test(name)).map(([, value]) => value));
    const base = Number(process.env.FYSO_HTTP_PORT);
    for (let port = base + 10; port <= base + 19; port++) {
      if (!used.has(String(port))) { args.push('-d', `extension_port=${port}`); break; }
    }
  }
  copier(['copy', '--trust', src, '.', ...args], {out});
  refresh({out});
  if (!apply) activate();
}

/** The slots an extension owns (docs/extensions-contract.md §2): commits name only these. */
function slots(id) {
  return [`.copier-answers.ext-${id}.yml`, `.config/mise/conf.d/ext-${id}.toml`, `extensions/${id}`, ...require('./extensions.cjs').workflows(id)];
}

/** Panel or desktop install (fyso-ext-install): one commit for the change, then load it. Prints JSON. */
function applyAdd(argv) {
  const [mode, id, ...rest] = argv;
  if (mode !== 'add' || !ID.test(id || '')) fail('Usage: ext.cjs apply add <id> [-- -d key=value ...]');
  if (rest[0] === '--') rest.shift();
  // A local caller (the desktop app) may pass Copier answers: only `-d key=value` pairs.
  const data = [];
  for (let i = 0; i < rest.length; i += 2) {
    if (rest[i] !== '-d' || !/^[a-z][a-z0-9_]{0,63}=[^\p{Cc}]{0,200}$/u.test(rest[i + 1] || '')) fail('apply passes only -d key=value answers to add');
    data.push('-d', rest[i + 1]);
  }
  const answers = `.copier-answers.ext-${id}.yml`;
  if (fs.existsSync(answers)) fail(`${id} is already installed`);
  add([id, '--', '--defaults', ...data], {apply: true, out: 2});
  const version = require('./extensions.cjs').read(answers)._commit || '';
  const existing = slots(id).filter(file => fs.existsSync(file));
  git(['add', '--', ...existing], {out: 2});
  if (git(['diff', '--cached', '--quiet', '--', ...existing], {check: false}) !== 0) {
    git(['commit', '-q', '-m', `ext: add ${id} ${version}`, '--', ...existing], {out: 2});
  }
  activate();
  const commit = git(['rev-parse', '--short', 'HEAD'], {capture: true}).trim();
  console.log(JSON.stringify({id, mode: 'add', version: version || null, from: null, changed: true, commit}));
}

module.exports = {add, applyAdd, refresh, activate, slots, waitForPorts};
if (require.main === module) {
  try {
    const [operation, ...argv] = process.argv.slice(2);
    if (operation === 'add') add(argv);
    else if (operation === 'apply') applyAdd(argv);
    else if (operation === 'refresh') refresh();
    else if (operation === 'activate') activate();
    else fail('Usage: ext.cjs <add|apply add|refresh|activate>');
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
