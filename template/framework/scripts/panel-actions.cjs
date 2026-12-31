// The panel's setup check and bot plan and apply (the Setup and Bots screens, an extension's
// managed teams) in Node, so native Windows, which has no Bash, runs the same code as Linux and
// macOS; panel-actions.sh hands over. Native CLIs and APIs do the work; stdout is the JSON
// workflow output.
//
//   node framework/scripts/panel-actions.cjs check|plan|apply     (TEAM_B64, TEAM_BASE_B64, REMOVAL_REVISION)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {ombRun} = require('./omb-cli.cjs');

class Failure extends Error {}
const fail = message => { throw new Failure(message); };

/** Run to the end: `out` a file to write its stdout to, or 1/2 to pass it on; fails on non-zero unless `check` is false. */
function run(command, args, {out = 2, check = true, failure} = {}) {
  const file = typeof out === 'string' ? fs.openSync(out, 'w', 0o600) : out;
  try {
    const result = spawnSync(command, args, {stdio: ['ignore', file, 'inherit'], windowsHide: true});
    if (result.error) fail(`${path.basename(command)}: ${result.error.message}`);
    if (check && result.status !== 0) fail(failure || `${path.basename(command)} ${args.slice(0, 2).join(' ')} failed (exit ${result.status ?? 1})`);
    return result.status;
  } finally {
    if (typeof out === 'string') fs.closeSync(file);
  }
}
const node = (args, options) => run(process.execPath, args, options);
/** The CLI on this project's port; its answer goes to the `out` file (or stdout/stderr) as run() does. */
function omb(args, {out = 2, check = true} = {}) {
  const result = ombRun([...args, '--port', process.env.FYSO_OMB_PORT]);
  if (result.stderr) process.stderr.write(result.stderr.endsWith('\n') ? result.stderr : `${result.stderr}\n`);
  if (typeof out === 'string') fs.writeFileSync(out, result.stdout, {mode: 0o600});
  else (out === 1 ? process.stdout : process.stderr).write(result.stdout);
  if (check && result.status !== 0) fail(`openmausbot ${args.slice(0, 2).join(' ')} failed (exit ${result.status})`);
  return result.status;
}
const same = (a, b) => fs.readFileSync(a).equals(fs.readFileSync(b));

/** Exit 0 of a CLI's own sign-in check; false when it is not installed. A shell finds Windows' .cmd shims. */
function signedIn(command) {
  const result = spawnSync(command, {stdio: 'ignore', shell: true, windowsHide: true, timeout: 60_000});
  return !result.error && result.status === 0;
}

/**
 * The Setup screen's checks (fyso-setup-check): engine sign-ins, Dagu, the bot plan, and each
 * extension's setup step: pending while a required secret is empty, then its check's verdict.
 */
async function check(tmp, team, env) {
  const piReady = signedIn('pi auth check --provider openai-codex --no-refresh');
  const engines = {
    FYSO_CLAUDE_OK: signedIn('claude auth status'),
    FYSO_CODEX_OK: signedIn('codex login status'),
    FYSO_PI_INSTALLED: piReady || signedIn('pi --version'),
    FYSO_PI_OK: piReady,
    FYSO_DAGU_OK: await require('./health-windows.cjs').check('dagu', env).then(() => true, () => false),
  };
  omb(['models', '--json'], {out: path.join(tmp, 'models.json')});
  omb(['team', 'apply', team, '--dry-run', '--json'], {out: path.join(tmp, 'plan.json'), check: false});
  const ext = require('./extensions.cjs');
  const rows = ext.glob('extensions/*/setup.yaml').map(file => file.split('/')[1]).map(id => {
    // Read fresh from the project's mise configuration: a secret may have been saved since this run's start.
    const missing = spawnSync('mise', ['exec', '--', 'node', '-e', 'console.log(require("./framework/scripts/extensions.cjs").missing(process.argv[1]).join(","))', id],
      {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true}).stdout?.trim();
    return `${id}\t${missing ? 'pending' : ext.doctor(id) === 'failed' ? 'failed' : 'done'}\n`;
  });
  fs.writeFileSync(path.join(tmp, 'ext-setup.tsv'), rows.join(''), {mode: 0o600});
  const result = spawnSync(process.execPath, ['framework/scripts/panel-data.cjs', 'check', path.join(tmp, 'models.json'), path.join(tmp, 'plan.json'), path.join(tmp, 'ext-setup.tsv')],
    {stdio: ['ignore', 'inherit', 'inherit'], env: {...env, ...Object.fromEntries(Object.entries(engines).map(([name, ok]) => [name, String(ok)]))}, windowsHide: true});
  if (result.error || result.status !== 0) fail('panel-data.cjs check failed');
}

async function panelActions(op, env = process.env) {
  for (const name of ['FYSO_ROOT', 'FYSO_DATA', 'FYSO_OMB_PORT']) {
    if (!env[name]) fail(`${name} is not set. Run this through mise (mise run …), and run 'mise run setup' once.`);
  }
  if (!['check', 'plan', 'apply'].includes(op)) fail('usage: panel-actions.cjs <check|plan|apply>');
  const declared = 'project/bots/team.yaml';
  // A private temporary folder keeps previews away from versioned configuration.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-panel.'));
  let lock = null;
  try {
    const team = path.join(tmp, 'team.yaml');
    if (env.TEAM_B64) fs.writeFileSync(team, Buffer.from(env.TEAM_B64, 'base64'));
    else fs.copyFileSync(declared, team);
    const bots = path.join(env.FYSO_ROOT, 'project', 'bots');
    node(['framework/scripts/render-team.cjs', team, bots], {out: path.join(tmp, 'rendered.yaml')});
    if (op === 'check') return await check(tmp, path.join(tmp, 'rendered.yaml'), env);
    const current = path.join(tmp, 'current.yaml');
    const review = (mode, out) => {
      // Bots an extension manages (managed-bots.cjs) must stay exactly as recorded.
      node(['framework/scripts/managed-bots.cjs', 'check', team], {failure: 'the change touches a managed bot; change it at its source'});
      fs.copyFileSync(declared, current);
      if (env.TEAM_BASE_B64) {
        const base = path.join(tmp, 'draft-base.yaml');
        fs.writeFileSync(base, Buffer.from(env.TEAM_BASE_B64, 'base64'));
        if (!same(base, current)) fail('team declaration changed; review the saved draft before applying');
      }
      node(['framework/scripts/render-team.cjs', current, bots], {out: path.join(tmp, 'current.json')});
      omb(['team', 'apply', path.join(tmp, 'rendered.yaml'), '--dry-run', '--json'], {out: path.join(tmp, 'plan.json')});
      node(['framework/scripts/panel-bot-removal.cjs', mode, path.join(tmp, 'current.json'), path.join(tmp, 'rendered.yaml'),
        path.join(tmp, 'plan.json'), path.join(tmp, 'removals.json'), team], {out});
    };
    if (op === 'plan') return review('plan', 1);
    // Share Bot Architect's lock so both surfaces cannot change this team at once.
    fs.mkdirSync(path.join(env.FYSO_DATA, 'bot-architect'), {recursive: true});
    try { fs.mkdirSync(path.join(env.FYSO_DATA, 'bot-architect', '.lock')); } catch { fail('another bot change is in progress'); }
    lock = path.join(env.FYSO_DATA, 'bot-architect', '.lock');
    review('apply', 2);
    fs.cpSync('project/bots', path.join(tmp, 'bots'), {recursive: true});
    fs.copyFileSync(team, path.join(tmp, 'bots', 'team.yaml'));
    run('gitleaks', ['dir', path.join(tmp, 'bots'), '--no-banner', '--redact']);
    const unchanged = () => same(current, declared) || fail('team declaration changed; open a fresh preview');
    unchanged();
    // OMB writes its error as the last JSON object on stdout, after any warning lines. It
    // applies section by section, so a failure can leave part of the change applied: the
    // next preview shows what is still pending.
    const applyFile = path.join(tmp, 'apply.json');
    if (omb(['team', 'apply', path.join(tmp, 'rendered.yaml'), '--json'], {out: applyFile, check: false}) !== 0) {
      let detail = 'no details';
      try {
        const text = fs.readFileSync(applyFile, 'utf8').trim(), at = text.lastIndexOf('\n{');
        detail = String(JSON.parse(at < 0 ? text : text.slice(at + 1)).error || 'no details').slice(0, 300);
      } catch { /* no details */ }
      fail(`OpenMausBot did not apply the change; open a fresh preview: ${detail}`);
    }
    unchanged();
    node(['framework/scripts/bot-appearance.cjs', 'team', team]);
    node(['framework/scripts/panel-bot-removal.cjs', 'delete', path.join(tmp, 'removals.json')]);
    unchanged();
    fs.copyFileSync(team, declared);
    run('git', ['add', '--', declared]);
    if (run('git', ['diff', '--cached', '--quiet', '--', declared], {check: false}) !== 0) {
      run('git', ['commit', '-q', '-m', 'bots: update from panel', '--', declared]);
    }
    node(['framework/scripts/bot-versioning.cjs'], {out: 1});
    const applied = JSON.parse(fs.readFileSync(applyFile, 'utf8'));
    const removed = JSON.parse(fs.readFileSync(path.join(tmp, 'removals.json'), 'utf8')).length;
    const commit = spawnSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8', windowsHide: true}).stdout.trim();
    // Extensions' bots.cjs hooks (D123), once the lock is free.
    fs.rmdirSync(lock);
    lock = null;
    const warnings = fs.globSync('extensions/*/bots.cjs').length ? require('./connect-extensions.cjs').botHooks() : [];
    console.log(JSON.stringify({created: applied.created, changed: applied.changed, deleted: applied.deleted + removed, commit, ...(warnings.length && {warnings})}));
  } finally {
    if (lock) fs.rmdirSync(lock);
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

module.exports = {panelActions};
if (require.main === module) {
  panelActions(process.argv[2]).catch(error => {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  });
}
