// Snapshot steps, run by the `fyso-snapshot` workflow and Bot Architect (PLAN §6), in Node so
// native Windows runs them; snapshot.sh hands over.
//   snapshot.cjs bots     export the running bots    -> state/bots/team.yaml
//   snapshot.cjs memory   copy each bot's memory     -> state/memory/<bot name>/
//   snapshot.cjs commit   scan with gitleaks, commit (and push if a remote exists)
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {ombExec} = require('./omb-cli.cjs');
const {redactStagedMemoryLogs} = require('./redact-memory-logs.cjs');

const PATHS = ['state', 'project/workflows', 'project/wiki'];
class Failure extends Error {}
const run = (command, args, {capture = false, check = true, out = 'inherit'} = {}) => {
  const result = spawnSync(command, args, {encoding: 'utf8', windowsHide: true, stdio: ['ignore', capture ? 'pipe' : out, 'inherit']});
  if (result.error) throw new Failure(`${command}: ${result.error.message}`);
  if (check && result.status !== 0) throw new Failure(`${path.basename(command)} ${args[0] ?? ''} failed (exit ${result.status ?? 1})`);
  return capture ? result.stdout : result.status;
};
const node = (args, options) => run(process.execPath, args, options);

function saveMemory(env) {
  for (const bot of JSON.parse(ombExec(['bots', '--json', '--port', env.FYSO_OMB_PORT])).bots) {
    const src = path.join(env.FYSO_DATA, 'omb', 'workspaces', bot.id), dst = path.join('state', 'memory', bot.name);
    if (!fs.existsSync(src) || !fs.statSync(src).isDirectory()) continue;
    fs.mkdirSync(dst, {recursive: true});
    if (fs.existsSync(path.join(src, 'MEMORY.md'))) fs.copyFileSync(path.join(src, 'MEMORY.md'), path.join(dst, 'MEMORY.md'));
    if (fs.existsSync(path.join(src, 'memory'))) {
      // rsync -a --delete: the copy matches the bot's memory folder exactly.
      fs.rmSync(path.join(dst, 'memory'), {recursive: true, force: true});
      fs.cpSync(path.join(src, 'memory'), path.join(dst, 'memory'), {recursive: true, preserveTimestamps: true});
    }
    console.log(`memory saved: ${bot.name}`);
  }

  // Scan the copied memory before path normalization can conceal a credential label.
  run('gitleaks', ['dir', '--no-banner', '--redact', 'state/memory'], {out: 2});
  node(['framework/scripts/portable-state.cjs', 'state/memory', '--residual']);
}

function commitSnapshot(env) {
  const noChanges = () => run('git', ['diff', '--cached', '--quiet', '--', ...PATHS], {check: false}) === 0;
  const finishUnchanged = () => {
    node(['framework/scripts/bot-versioning.cjs']);
    console.log('no changes');
  };
  const gitleaksPasses = () => run('gitleaks', ['git', '--staged', '--no-banner', '--redact', '.'], {check: false, out: 2}) === 0;
  const reject = () => {
    run('git', ['reset', '-q', '--', ...PATHS]);
    throw new Failure('snapshot checks failed; nothing was committed (see the log above)');
  };
  run('git', ['add', '-A', '--', ...PATHS]);
  if (noChanges()) return finishUnchanged();
  // Scan the index as staged first: redaction below can swallow the label that makes a
  // generic credential recognizable (`<path>/api_key=<value>`) while leaving its value.
  if (!gitleaksPasses()) return reject();
  // A bot's memory log mirrors its own chat verbatim, so a machine-specific path quoted
  // there as prose (an error message, a relayed shell command) is not a leak the way the
  // same text in source would be. Redact it here, after staging and before the gate below,
  // since the `memory` step above just re-synced these files from live bot memory and would
  // undo a fix made any other way on the very next run.
  for (const file of redactStagedMemoryLogs(env)) console.log(`redacted machine-specific path in ${file}`);
  // Redaction can bring a re-synced log back to exactly what HEAD has.
  if (noChanges()) return finishUnchanged();
  if (!gitleaksPasses() || node(['framework/scripts/check-paths.cjs', ...PATHS], {check: false, out: 2}) !== 0) return reject();
  run('git', ['commit', '-q', '-m', `snapshot: ${new Date().toISOString().slice(0, 16)}Z`, '--', ...PATHS]);
  if (run('git', ['remote'], {capture: true}).trim() && run('git', ['push', '-q'], {check: false}) !== 0) {
    console.error('warning: push failed; the commit stays local');
  }
  node(['framework/scripts/bot-versioning.cjs']);
  console.log(`committed ${run('git', ['rev-parse', '--short', 'HEAD'], {capture: true}).trim()}`);
}

function snapshot(step, env = process.env) {
  for (const name of ['FYSO_ROOT', 'FYSO_DATA', 'FYSO_OMB_PORT']) {
    if (!env[name]) throw new Failure(`${name} is not set. Run this through mise (mise run …), and run 'mise run setup' once.`);
  }
  if (step === 'bots') {
    node(['framework/scripts/export-bots.cjs']);
    console.log('bots exported');
  } else if (step === 'memory') {
    saveMemory(env);
  } else if (step === 'commit') {
    commitSnapshot(env);
  } else throw new Failure('usage: snapshot.cjs <bots|memory|commit>');
}

module.exports = {snapshot};
if (require.main === module) {
  try { snapshot(process.argv[2]); } catch (error) { console.error(`error: ${error.message}`); process.exitCode = 1; }
}
