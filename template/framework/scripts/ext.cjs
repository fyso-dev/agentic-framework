// Extension lifecycle in Node, so native Windows (no Bash) runs the same code as Linux and macOS:
// the ext:* tasks, the panel's install, update and removal (fyso-ext-install, fyso-ext-remove), the
// desktop app's install and saving an extension's secrets (`configured`). ext.sh hands over here.
// Lifecycle stays with Copier (D31).
//
//   node framework/scripts/ext.cjs add <id|src> [-- copier args]
//   node framework/scripts/ext.cjs update [<id>] [-- copier args]
//   node framework/scripts/ext.cjs apply <add|update|remove|recover> <id> [-- -d key=value ...]   prints JSON
//                                  (no arguments: MODE and ID from the environment, as Dagu passes them)
//                                  add exits 3 on an incomplete install (files in place, not
//                                  committed); `apply add` again resumes it
//   node framework/scripts/ext.cjs configured <id>                                               prints JSON
//   node framework/scripts/ext.cjs follow <ref>       every catalog follows <ref> (§8), one commit
//   node framework/scripts/ext.cjs remove <id> | list | search [text] | refresh | activate
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const windows = process.platform === 'win32';
const ID = /^[a-z][a-z0-9-]{1,30}$/;
class Failure extends Error {}
/** An install whose files are in place but not committed: `apply add` again resumes it (exit 3). */
class Incomplete extends Failure {}
const fail = message => { throw new Failure(message); };
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Run a program to its end. `out`: where its standard output goes ('inherit', or 2 for stderr,
 * as ext.sh's `>&2`); `quiet` discards both. Returns its exit code; `check` fails on non-zero.
 */
function run(command, args, {out = 'inherit', quiet = false, check = true, env = process.env, capture = false, cwd} = {}) {
  const stdio = capture ? ['ignore', 'pipe', 'inherit'] : quiet ? 'ignore' : ['ignore', out, 'inherit'];
  const result = spawnSync(command, args, {stdio, env, cwd, encoding: 'utf8', windowsHide: true});
  if (result.error) fail(`${command}: ${result.error.message}`);
  if (check && result.status !== 0) fail(`${command} ${args.slice(0, 3).join(' ')} failed (exit ${result.status ?? 1})`);
  return capture ? result.stdout : result.status;
}
const node = (args, options) => run(process.execPath, args, options);
const git = (args, options) => run('git', args, options);

const INDEX_LOCKED = /Unable to create '[^']*index\.lock': File exists/;
const LOCK_ATTEMPTS = 10;
class IndexLocked extends Failure {}

/**
 * A Git write (add, commit) that waits out another Git process holding the index: only Git's
 * "index.lock: File exists" failure is retried, at most LOCK_ATTEMPTS times within
 * FYSO_EXT_GIT_LOCK_WAIT_MS (15 s). The lock belongs to that other process: it is never touched.
 */
function gitWrite(args) {
  const budget = Number(process.env.FYSO_EXT_GIT_LOCK_WAIT_MS) || 15_000;
  const end = Date.now() + budget;
  for (let attempt = 1, delay = 200; ; attempt++, delay = Math.min(delay * 2, 2000)) {
    const result = spawnSync('git', args, {stdio: ['ignore', 2, 'pipe'], encoding: 'utf8', windowsHide: true});
    if (result.error) fail(`git: ${result.error.message}`);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.status === 0) return;
    if (!INDEX_LOCKED.test(result.stderr || '')) fail(`git ${args.slice(0, 3).join(' ')} failed (exit ${result.status ?? 1})`);
    if (attempt >= LOCK_ATTEMPTS || Date.now() + delay > end) {
      throw new IndexLocked(`another Git process holds the project's index (.git/index.lock) after ${attempt} attempts`);
    }
    sleep(delay);
  }
}

/** An extension is installed once its answers file is in HEAD (the desktop app asks the same). */
const committed = id => run('git', ['cat-file', '-e', `HEAD:.copier-answers.ext-${id}.yml`], {quiet: true, check: false}) === 0;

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
  const {glob, waitingOverride} = require('./extensions.cjs');
  const loads = args[0] === 'up' || (args[0] === 'project' && args[1] === 'update');
  // Processes of extensions waiting for a required secret load disabled (extensions.cjs).
  const configs = loads ? ['process-compose.yaml', ...glob('project/apps/*/process.yaml'), ...glob('extensions/*/process.yaml'),
    waitingOverride(path.join(process.env.FYSO_DATA || '.data', 'process-compose.waiting.json'))].flatMap(file => ['-f', file]) : [];
  return run('process-compose', [...configs, ...args, '--unix-socket', pcSocket()], options);
}
function stackRunning() {
  if (windows) {
    const state = path.join(process.env.FYSO_DATA || '.data', 'windows-supervisor');
    return fs.existsSync(path.join(state, 'port'));
  }
  try { if (!fs.statSync(pcSocket()).isSocket()) return false; } catch { return false; }
  return pc(['process', 'list'], {quiet: true, check: false}) === 0;
}

/** The running Windows supervisor's client (pc-windows.ps1's state): `pcw(args)` runs process-compose against it. */
function windowsSupervisor(env = process.env) {
  const state = path.join(env.FYSO_DATA || '.data', 'windows-supervisor');
  let exe;
  try { exe = require('./which.cjs').which('process-compose', env); } catch { fail('process-compose is not on PATH'); }
  const client = ['--address', '127.0.0.1', '--port', fs.readFileSync(path.join(state, 'port'), 'utf8').trim(), '--token-file', path.join(state, 'token')];
  return {state, pcw: (args, options) => run(exe, [...client, ...args], options)};
}

/** Wait (at most `timeoutMs`) until one-shot `name` has completed: true when it exited with 0. */
function completed(pcw, name, {timeoutMs = 120_000} = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    let state = null;
    try { state = JSON.parse(pcw(['process', 'list', '-o', 'json'], {capture: true, check: false}) || '[]').find(item => item.name === name); } catch { /* not answering yet */ }
    if (state && state.status === 'Completed') return state.exit_code === 0;
    if (Date.now() >= end) return false;
    sleep(500);
  }
}

/**
 * Native Windows loads an extension change into the running supervisor as Linux and macOS do
 * (`project update`, then the login and the gateway): windows-stack.cjs renders the stack again
 * with the project's fresh environment, keeping the core services exactly as they run, so Dagu,
 * which may be running the panel action that asked for this, is never restarted. The gateway's
 * configuration step runs again before Caddy restarts.
 */
function reloadWindows({login = true, restart = []} = {}) {
  const {state, pcw} = windowsSupervisor();
  run('mise', ['exec', '--', 'node', 'framework/scripts/windows-stack.cjs', 'reload'], {out: 2});
  pcw(['project', 'update', '-f', path.join(state, 'stack.yaml')], {out: 2});
  if (login && !process.env.FYSO_AUTH_UPSTREAM) {
    run('mise', ['exec', '--', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', 'framework/scripts/prepare-web-auth.ps1'], {out: 2});
    pcw(['process', 'restart', 'web-auth'], {out: 2});
  }
  for (const name of restart) pcw(['process', 'restart', name], {out: 2});
  pcw(['process', 'restart', 'prepare-caddy'], {out: 2});
  if (!completed(pcw, 'prepare-caddy')) fail('the gateway configuration did not complete; see the prepare-caddy log');
  pcw(['process', 'restart', 'caddy'], {out: 2});
}

/**
 * Load tools, processes and routes before a hook can contact its own service: reload the running
 * supervisor and restart the login and the gateway (natively on Windows: reloadWindows), then run
 * the hooks; a failed one is reported, never fatal.
 */
function extensionProcesses(id) {
  const file = `extensions/${id}/process.yaml`;
  return fs.existsSync(file) ? Object.keys(require('./extensions.cjs').read(file)?.processes || {}) : [];
}

function activate(restart = []) {
  installTools();
  if (!stackRunning()) return;
  if (windows) reloadWindows({restart});
  else {
    pc(['project', 'update'], {out: 2});
    for (const name of restart) pc(['process', 'restart', name], {out: 2});
    // The login authority reads app access at startup (D58); sessions survive the restart.
    pc(['process', 'restart', 'web-auth'], {out: 2});
    pc(['process', 'restart', 'caddy'], {out: 2});
  }
  // A hook syncs with an outside service (Fyso Biz) and may need the person to sign in again: that
  // is asked for separately, and never fails an install or update that is already applied.
  if (run('mise', ['exec', '--', 'node', 'framework/scripts/connect-extensions.cjs'], {out: 2, check: false}) !== 0) {
    console.error("warning: an extension's connection step failed (see above). The change is applied; it runs again on the next start.");
  }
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

const bundledSource = source => typeof source === 'string' &&
  /^(?:\.\/)?framework\/extensions\/[a-z][a-z0-9-]{1,30}$/.test(source);
const readVersion = file => require('./extensions.cjs').read(file)._commit || '';
const shortHead = () => git(['rev-parse', '--short', 'HEAD'], {capture: true}).trim();

/** Run `fn` with the process in `dir` (slots() reads relative paths). */
function inside(dir, fn) {
  const previous = process.cwd();
  process.chdir(dir);
  try { return fn(); } finally { process.chdir(previous); }
}

/**
 * Discard uncommitted changes to these paths: staged ones unstaged, tracked files back to HEAD,
 * untracked ones removed (ignored ones stay). Never lost: everything is kept first, before the
 * index or a file is touched, in .data/extension-edits/<id>/<time>/ (staged and unstaged patches,
 * and every untracked file).
 */
function discard(id, paths) {
  const staged = git(['diff', '--cached', '--binary', '--', ...paths], {capture: true});
  const unstaged = git(['diff', '--binary', '--', ...paths], {capture: true});
  const untracked = git(['ls-files', '-z', '--others', '--exclude-standard', '--', ...paths], {capture: true}).split('\0').filter(Boolean);
  if (staged || unstaged || untracked.length) {
    const keep = path.join('.data', 'extension-edits', id, new Date().toISOString().replace(/[:.]/g, '-'));
    fs.mkdirSync(keep, {recursive: true});
    if (staged) fs.writeFileSync(path.join(keep, 'staged.patch'), staged);
    if (unstaged) fs.writeFileSync(path.join(keep, 'unstaged.patch'), unstaged);
    for (const name of untracked) {
      fs.mkdirSync(path.dirname(path.join(keep, 'untracked', name)), {recursive: true});
      fs.cpSync(name, path.join(keep, 'untracked', name), {verbatimSymlinks: true});
    }
    console.error(`${id}: local edits to its files discarded; kept in ${keep.split(path.sep).join('/')}`);
  }
  git(['reset', '-q', '--', ...paths], {out: 2});
  // Untracked first (a folder where a file of its own goes), then its files as HEAD has them.
  git(['clean', '-fdq', '--', ...paths], {out: 2});
  // NUL-separated: a name with accents or quotes is listed as it is, not quoted.
  const tracked = git(['ls-tree', '-r', '-z', '--name-only', 'HEAD', '--', ...paths], {capture: true}).split('\0').filter(Boolean);
  if (tracked.length) git(['checkout', '-q', 'HEAD', '--', ...tracked], {out: 2});
}

/** `mise run ext:update [<id>] [-- copier args]`: every installed extension, or one. */
function update(argv) {
  const {glob} = require('./extensions.cjs');
  let files = glob('.copier-answers.ext-*.yml');
  const args = [...argv];
  if (args.length && !args[0].startsWith('-')) {
    files = [`.copier-answers.ext-${args.shift()}.yml`];
    if (!fs.existsSync(files[0])) fail(`extension not installed: ${files[0]}`);
  }
  if (args[0] === '--') args.shift();
  if (!args.length && !process.env.EXT_APPLY) {
    for (const file of files) apply(['update', file.slice('.copier-answers.ext-'.length, -4)]);
    return;
  }
  for (const [i, file] of files.entries()) {
    const mode = bundledSource(require('./extensions.cjs').read(file)._src_path) ? 'recopy' : 'update';
    copier([mode, '--trust', '--answers-file', file, ...args]);
    if (i < files.length - 1 && git(['status', '--porcelain'], {capture: true}).trim()) {
      refresh();
      fail(`updated ${file.slice('.copier-answers.ext-'.length, -4)}; commit the changes, then run 'mise run ext:update' again for the rest`);
    }
  }
  refresh();
  if (!process.env.EXT_APPLY) activate(files.flatMap(file => extensionProcesses(file.slice('.copier-answers.ext-'.length, -4))));
}

/**
 * `mise run ext:remove <id>`: the extension's slots go; a running supervisor drops its processes
 * and the gateway its routes (and a login with its providers reloads). No connection hook runs.
 */
function remove(argv) {
  const [id] = argv;
  const login = ID.test(id || '') && fs.existsSync(`extensions/${id}/tinyauth.providers.yaml`);
  node(['framework/scripts/ext-lifecycle.cjs', 'remove', ...argv]);
  refresh();
  if (!stackRunning()) return;
  if (windows) reloadWindows({login});
  else {
    pc(['project', 'update'], {out: 2});
    if (login) pc(['process', 'restart', 'web-auth'], {out: 2});
    pc(['process', 'restart', 'caddy'], {out: 2});
  }
  node(['framework/scripts/project-mcp.cjs'], {out: 2, check: false});
}

/**
 * The panel's install, update, removal and recovery (fyso-ext-install, fyso-ext-remove) and the
 * desktop app's install: one commit for the change, then load it. Prints JSON.
 */
function apply(argv, env = process.env) {
  let [mode = env.MODE, id = env.ID, ...rest] = argv;
  if (mode === 'add') return applyAdd(id, rest);
  if (!['update', 'remove', 'recover'].includes(mode) || !ID.test(id || '') || rest.length) {
    fail('Usage: ext.cjs apply <add|update|remove|recover> <id> [-- -d key=value ...]');
  }
  const answers = `.copier-answers.ext-${id}.yml`;
  if (!fs.existsSync(answers)) fail(`${id} is not installed`);
  const from = readVersion(answers);
  if (mode === 'recover') {
    refresh({out: 2});
    activate(extensionProcesses(id));
    console.log(JSON.stringify({id, mode, version: from || null, commit: shortHead()}));
    return;
  }
  if (mode === 'remove') {
    const owned = slots(id);
    node(['framework/scripts/ext-lifecycle.cjs', 'remove', id], {out: 2});
    refresh({out: 2});
    const tracked = owned.filter(file => git(['ls-files', '--', file], {capture: true}).trim());
    if (tracked.length) {
      git(['add', '-A', '--', ...tracked], {out: 2});
      if (git(['diff', '--cached', '--quiet', '--', ...tracked], {check: false}) !== 0) {
        git(['commit', '-q', '-m', `ext: remove ${id} ${from}`, '--', ...tracked], {out: 2});
      }
    }
    activate();
    console.log(JSON.stringify({id, mode, version: from || null, commit: shortHead()}));
    return;
  }
  // update: Copier works in a worktree of HEAD, so a failed update leaves the project untouched;
  // the result reaches the project as one fast-forward commit.
  const {read, setSource} = require('./extensions.cjs');
  // Its long form: Windows' TEMP may name it in 8.3 form (RUNNER~1), which Copier then fails to
  // relate to the same folder as Git reports it.
  const wt = fs.realpathSync.native(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'fyso-ext-update.')));
  fs.rmSync(wt, {recursive: true});
  git(['worktree', 'add', '-q', '--detach', wt, 'HEAD'], {out: 2});
  let changed = false, version = '';
  try {
    const pin = 'framework-pin.json';
    if (fs.existsSync(path.join(wt, pin))) {
      const {version, sha256} = JSON.parse(fs.readFileSync(path.join(wt, pin), 'utf8'));
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(version) || !/^[a-f0-9]{64}$/.test(sha256)) {
        fail('Invalid committed framework pin.');
      }
      const cache = path.resolve('.data', 'framework-archives', sha256, `fyso-framework-${version}.tar.gz`);
      const env = {...process.env};
      delete env.FYSO_FRAMEWORK_ARCHIVE;
      if (fs.existsSync(cache)) env.FYSO_FRAMEWORK_ARCHIVE = cache;
      run('uv', ['run', '--no-project', '--python', '3.12.7', 'bootstrap/framework.py', 'install'], {out: 2, cwd: wt, env});
    }
    const src = read(answers)._src_path;
    // A source inside the project (`.data/src/…`) is relative to it: absolute for Copier in the worktree.
    const local = typeof src === 'string' && !path.isAbsolute(src) && fs.existsSync(src) && fs.statSync(src).isDirectory();
    if (local) {
      setSource(path.join(wt, answers), path.resolve(bundledSource(src) ? wt : '.', src));
      git(['-C', wt, 'commit', '-q', '-m', 'tmp: absolute extension source', '--', answers], {out: 2});
    }
    let ref = '';
    const resolved = spawnSync(process.execPath, ['framework/scripts/marketplace.cjs', 'resolve', id], {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true});
    const line = resolved.status === 0 ? resolved.stdout.replace(/\r?\n$/, '') : '';
    // The catalog's pinned release, only when the extension came from that catalog source.
    if (line.includes('\t') && line.slice(0, line.indexOf('\t')) === src) ref = line.slice(line.indexOf('\t') + 1);
    // The extension's own files are the downloaded version's, file for file: local edits to them are
    // discarded, never merged (a merge could stop on a conflict, or commit its markers). Its answers
    // stay, so Copier renders the new version from scratch with the person's choices.
    // As committed: a file deleted in the checkout (a staged workflow deletion) is still one of its own.
    const committedSlots = inside(wt, () => slots(id));
    const own = committedSlots.filter(slot => slot !== answers);
    for (const slot of own) fs.rmSync(path.join(wt, slot), {recursive: true, force: true});
    copier(['recopy', '--trust', '--defaults', '--answers-file', answers, ...(ref ? ['--vcs-ref', ref] : [])], {out: 2, cwd: wt});
    version = readVersion(path.join(wt, answers));
    if (local) {
      setSource(path.join(wt, answers), src);
      git(['-C', wt, 'reset', '-q', '--soft', 'HEAD~1'], {out: 2});
    }
    git(['-C', wt, 'add', '-A'], {out: 2});
    if (git(['-C', wt, 'diff', '--cached', '--quiet'], {check: false}) !== 0) {
      git(['-C', wt, 'commit', '-q', '-m', `ext: update ${id} ${version}`], {out: 2});
      changed = true;
    }
    const head = git(['-C', wt, 'rev-parse', 'HEAD'], {capture: true}).trim();
    // Uncommitted edits to those files in the project are discarded too, so the update always lands.
    // Even when the version is unchanged: the checkout's copy must still be the downloaded one.
    discard(id, [...new Set([...committedSlots, ...slots(id)])]);
    // The project may have committed meanwhile (a scheduled snapshot): then the update's one commit
    // is applied on top of it, which fails only where the extension's own files changed locally.
    if (git(['merge', '-q', '--ff-only', head], {out: 2, check: false}) !== 0 && changed &&
      git(['cherry-pick', head], {out: 2, check: false}) !== 0) {
      git(['cherry-pick', '--abort'], {quiet: true, check: false});
      fail(`the project committed changes to ${id}'s files during the update; run it again`);
    }
  } finally {
    run('git', ['worktree', 'remove', '--force', wt], {quiet: true, check: false});
  }
  refresh({out: 2});
  activate(changed ? extensionProcesses(id) : []);
  console.log(JSON.stringify({id, mode, version: version || null, from: from || null, changed, commit: changed ? shortHead() : null}));
}

/** Install from the panel or the desktop app: `apply add <id> [-- -d key=value ...]`. */
function applyAdd(id, rest) {
  if (!ID.test(id || '')) fail('Usage: ext.cjs apply add <id> [-- -d key=value ...]');
  if (rest[0] === '--') rest = rest.slice(1);
  // A local caller (the desktop app) may pass Copier answers: only `-d key=value` pairs.
  const data = [];
  for (let i = 0; i < rest.length; i += 2) {
    if (rest[i] !== '-d' || !/^[a-z][a-z0-9_]{0,63}=[^\p{Cc}]{0,200}$/u.test(rest[i + 1] || '')) fail('apply passes only -d key=value answers to add');
    data.push('-d', rest[i + 1]);
  }
  const answers = `.copier-answers.ext-${id}.yml`;
  if (committed(id)) fail(`${id} is already installed`);
  if (fs.existsSync(answers)) {
    // An earlier install rendered the extension but never committed it: render it again at the
    // version it recorded (its answers kept), then commit and activate as a first install would.
    console.error(`${id}: resuming an incomplete install`);
    copier(['recopy', '--trust', '--defaults', '--overwrite', '--vcs-ref', ':current:', '--answers-file', answers, ...data], {out: 2});
    refresh({out: 2});
  } else add([id, '--', '--defaults', ...data], {apply: true, out: 2});
  const version = readVersion(answers);
  const existing = slots(id).filter(file => fs.existsSync(file));
  try {
    gitWrite(['add', '--', ...existing]);
    // `commit -- <paths>` commits only the extension's slots; anything else staged stays staged.
    if (git(['diff', '--cached', '--quiet', '--', ...existing], {check: false}) !== 0) {
      gitWrite(['commit', '-q', '-m', `ext: add ${id} ${version}`, '--', ...existing]);
    }
  } catch (error) {
    if (!(error instanceof IndexLocked)) throw error;
    throw new Incomplete(`incomplete install of ${id}: its files are in place but not committed, because ${error.message}; run the install again when that process ends to resume it`);
  }
  activate();
  console.log(JSON.stringify({id, mode: 'add', version: version || null, from: null, changed: true, commit: shortHead()}));
}

/**
 * After an extension's secrets were saved (extension-secrets.cjs): reload what reads them when the
 * stack runs (its processes and login providers, then its connection hook), regenerate panel data
 * and run its check. Prints `{missing, check}`; the check's output is never returned.
 */
function configured([id] = []) {
  const ext = require('./extensions.cjs');
  if (!ID.test(id || '') || !fs.existsSync(`extensions/${id}`)) fail('Usage: ext.cjs configured <id>');
  if (stackRunning()) {
    const login = fs.existsSync(`extensions/${id}/tinyauth.providers.yaml`);
    // Native Windows renders secrets into its supervisor's configuration: render it again.
    if (windows) reloadWindows({login});
    else {
      if (login) pc(['process', 'restart', 'web-auth'], {out: 2});
      // A process still waiting for a secret stays disabled; restarting one starts it.
      if (fs.existsSync(`extensions/${id}/process.yaml`) && !ext.missing(id).length) {
        for (const name of Object.keys(ext.read(`extensions/${id}/process.yaml`)?.processes || {})) pc(['process', 'restart', name], {out: 2, check: false});
      }
    }
    if (fs.existsSync(`extensions/${id}/connect.cjs`) || fs.existsSync(`extensions/${id}/connect.sh`)) {
      run('mise', ['exec', '--', 'node', 'framework/scripts/connect-extensions.cjs'], {out: 2, check: false});
    }
  }
  node(['framework/scripts/panel-data.cjs', 'config'], {out: 2});
  console.log(JSON.stringify({missing: ext.missing(id), check: ext.doctor(id)}));
}

/**
 * `ext.cjs follow <ref>`: every catalog of project/marketplaces.yaml follows the branch or tag
 * `ref`, so `ext:add`, `ext:update` and the panel install and update each extension at that ref of
 * its repo when it has one (marketplace.cjs). One commit of that file only. A desktop app built for
 * a channel (D114, canary) runs it when it creates an environment.
 */
function follow([ref] = []) {
  const {followText, validRef} = require('./marketplace.cjs');
  if (!validRef(ref)) fail('Usage: ext.cjs follow <branch or tag>');
  const file = 'project/marketplaces.yaml';
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, followText(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, ref));
  git(['add', '--', file], {out: 2});
  if (git(['diff', '--cached', '--quiet', '--', file], {check: false}) !== 0) {
    git(['commit', '-q', '-m', `ext: follow ${ref}`, '--', file], {out: 2});
  }
}

const OUTDATED_CONNECTOR = "the connector service is running an older version of the framework; restart connector-setup (mise exec -- framework/scripts/pc.sh process restart connector-setup) or run 'mise run down && mise run up'";

async function applyThroughConnector([mode = process.env.MODE, id = process.env.ID, ...rest]) {
  if (rest.length) fail('Options for extension installation require a terminal');
  const port = process.env.FYSO_HTTP_PORT;
  if (!/^\d{1,5}$/.test(port || '')) fail('Missing project connector socket');
  const auth = 'Basic ' + Buffer.from(`${process.env.FYSO_ADMIN_USER}:${process.env.FYSO_ADMIN_PASSWORD}`).toString('base64');
  return new Promise((resolve,reject)=>{
    const request = require('node:http').request({
      socketPath: `/tmp/fyso-connectors-${port}.sock`, path:'/internal/extension-apply', method:'POST',
      headers:{Authorization:auth,'Content-Type':'application/json'},
    },async response=>{
      try {
        let body='';
        for await (const chunk of response) body+=chunk;
        const result=JSON.parse(body);
        // A connector service started before this endpoint existed answers every unknown path with 404.
        if(response.statusCode===404&&result.error==='notFound')fail(OUTDATED_CONNECTOR);
        if(response.statusCode!==200)fail(result.error || 'Extension operation failed');
        console.log(JSON.stringify(result));
        resolve();
      } catch(error) { reject(error); }
    });
    request.on('error',error=>reject(new Failure(`Extension service unavailable (${error.code || 'connection error'})`)));
    request.end(JSON.stringify({mode,id}));
  });
}

module.exports = {add, apply, update, remove, configured, refresh, activate, slots, follow};
if (require.main === module) void (async()=>{
  try {
    const [operation, ...argv] = process.argv.slice(2);
    if (operation === 'add') add(argv);
    else if (operation === 'update') update(argv);
    else if (operation === 'apply') {
      if (process.env.FYSO_CONFINED) await applyThroughConnector(argv);
      else apply(argv);
    }
    else if (operation === 'configured') configured(argv);
    else if (operation === 'remove') remove(argv);
    else if (operation === 'follow') follow(argv);
    else if (operation === 'list') node(['framework/scripts/ext-lifecycle.cjs', 'list']);
    else if (operation === 'search') node(['framework/scripts/marketplace.cjs', 'search', ...argv]);
    else if (operation === 'refresh') refresh();
    else if (operation === 'activate') activate();
    else fail('Usage: ext.cjs <add|update|apply|configured|follow|remove|list|search|refresh|activate>');
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = error instanceof Incomplete ? 3 : 1;
  }
})();
