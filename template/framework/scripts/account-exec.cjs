// Run one workflow step's engine command (claude / codex) under the account the pool selects.
//
//   node account-exec.cjs <claude|codex> [--step <id>] -- <command> [args…]
//
// Selection uses project/accounts.yaml and the cached usage state (${FYSO_DATA}/accounts/state.json,
// written by the sync and the watcher; a missing file means usage unknown). No OpenMausBot call.
// The account's environment comes from account-env.cjs (CLAUDE_CONFIG_DIR | CLAUDE_CODE_OAUTH_TOKEN |
// ANTHROPIC_API_KEY | CODEX_HOME with an API-key auth.json). The command gets the inherited stdio and
// this process exits with its code. With a secret account, the command's stdout and stderr pass
// through redact() line by line, so a credential echoed by the CLI never reaches Dagu's logs.
// `${DAG_RUN_ARTIFACTS_DIR}/accounts/<step>.json` records {"v":1,"step","account","engine","model"?}
// (`model`: the command's `--model` value, so monitoring and API caps can price the step).
//
// `--model ""` in the command (MODEL left empty) is dropped, as harness.run drops empty keys; any
// other empty value is passed through.
// Without project/accounts.yaml the command runs with the inherited environment and nothing is written.
// Windows: secret accounts are not supported for workflow steps yet; the step runs on the current login.
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {spawn} = require('node:child_process');

const ENGINES = ['claude', 'codex'];
const STEP = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
// Variables that would override the account's credential when inherited.
const CONFLICTS = {
  claude: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
  codex: ['OPENAI_API_KEY'],
};

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `text` with every non-empty value of `values` replaced by `[redacted]`. */
function redact(text, values = []) {
  let out = String(text);
  const list = [...new Set(values.filter(v => typeof v === 'string' && v))].sort((a, b) => b.length - a.length);
  for (const v of list) out = out.replace(new RegExp(escape(v), 'g'), '[redacted]');
  return out;
}

/** {engine, step, command}; throws on a usage error. */
function parseArgs(argv, env = {}) {
  const [engine, ...rest] = argv;
  if (!ENGINES.includes(engine)) throw new Error('the engine must be claude or codex');
  let step = env.DAG_RUN_STEP_NAME || engine, i = 0;
  for (; i < rest.length && rest[i] !== '--'; i += 2) {
    if (rest[i] !== '--step') throw new Error(`unknown option ${rest[i]}`);
    if (rest[i + 1] === undefined) throw new Error('--step needs a value');
    step = rest[i + 1];
  }
  if (!STEP.test(step) || step.includes('..')) throw new Error('the step id must be letters, digits, ".", "_" or "-"');
  const raw = rest.slice(i + 1), command = [];
  for (let j = 0; j < raw.length; j++) {
    if (raw[j] === '--model' && raw[j + 1] === '') { j++; continue; }
    command.push(raw[j]);
  }
  if (!command.length) throw new Error('no command after --');
  return {engine, step, command};
}

/** The usage state the sync wrote, or unknown usage. Never calls OpenMausBot. */
function cachedState(dataDir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'state.json'), 'utf8'));
    if (s && typeof s.usage === 'object' && s.usage) return {usage: s.usage};
  } catch { /* missing or invalid */ }
  return {usage: {}};
}

/** Credential values of a secret account, for redaction only (a Biz secret's JSON and its credential). */
function secretValues(account, secrets) {
  const out = [];
  try {
    const raw = secrets.get(account.credential.name);
    if (typeof raw === 'string' && raw) {
      out.push(raw, raw.trim());
      try { const c = JSON.parse(raw).credential; if (typeof c === 'string' && c) out.push(c, c.trim()); } catch { /* not JSON */ }
    }
  } catch { /* materialize reports it */ }
  return [...new Set(out.filter(Boolean))];
}

/**
 * The environment to run `engine` with.
 *
 * @param {{engine: 'claude'|'codex', root: string, dataDir: string, env: object,
 *   secrets: {get(name: string): string|undefined, names(): string[]}, platform?: string}} o
 * @returns {{env: object, account: string|null, values: string[], notes: string[]}}
 *   `account` is null when the project has no pool (then `env` is the given object, untouched);
 *   `values` are the credential values to redact; `notes` are safe to print.
 * @throws {Error} when the selected account's secret cannot be read (message names no value).
 */
function prepare({engine, root, dataDir, env, secrets, platform = process.platform}) {
  if (!fs.existsSync(path.join(root, 'project', 'accounts.yaml'))) return {env, account: null, values: [], notes: []};
  const {load, pick} = require('./accounts.cjs');
  const {materialize, isDefault} = require('./account-env.cjs');
  const {accounts, errors} = load({root, secrets});
  const notes = errors.map(e => `accounts: ${e}`);
  const account = pick(accounts, engine, cachedState(dataDir));
  if (!account || isDefault(account)) return {env, account: account ? account.id : null, values: [], notes};
  if (account.credential.type === 'secret' && platform === 'win32') {
    notes.push(`accounts: ${account.id} uses a secret, which workflow steps on Windows do not support yet; running on the current ${engine} login`);
    return {env, account: `${engine}-default`, values: [], notes};
  }
  const values = account.credential.type === 'secret' ? secretValues(account, secrets) : [];
  const m = materialize(account, {dataDir, secrets});
  const out = {...env};
  for (const name of CONFLICTS[engine]) delete out[name];
  Object.assign(out, m.env);
  return {env: out, account: account.id, values, notes};
}

function writeArtifact(dir, step, account, engine, model) {
  const target = path.join(dir, 'accounts');
  fs.mkdirSync(target, {recursive: true});
  fs.writeFileSync(path.join(target, `${step}.json`), JSON.stringify({v: 1, step, account, engine, ...(model ? {model} : {})}) + '\n');
}

/** The value of `--model` in a command, or null. */
function modelOf(command) {
  const i = command.indexOf('--model');
  return i >= 0 && typeof command[i + 1] === 'string' && command[i + 1] ? command[i + 1] : null;
}

/** Copy `src` to `dst` a line at a time with every value redacted (a value never spans a line). */
function redactLines(src, dst, values) {
  let pending = '';
  src.setEncoding('utf8');
  src.on('data', chunk => {
    pending += chunk;
    const end = pending.lastIndexOf('\n');
    if (end < 0) return;
    dst.write(redact(pending.slice(0, end + 1), values));
    pending = pending.slice(end + 1);
  });
  src.on('end', () => { if (pending) dst.write(redact(pending, values)); });
}

function main(argv, env = process.env) {
  let values = [];
  const fail = (message, code = 1) => { console.error(`account-exec: ${redact(message, values)}`); process.exitCode = code; };
  let args;
  try { args = parseArgs(argv, env); }
  catch (e) { return fail(`${e.message}\nusage: account-exec.cjs <claude|codex> [--step <id>] -- <command> [args…]`, 2); }
  const root = env.FYSO_ROOT || path.resolve(__dirname, '..', '..');
  const dataDir = env.FYSO_DATA || path.join(root, '.data');
  let p;
  try {
    const {sopsSecrets} = require('./accounts-sync.cjs');
    p = prepare({engine: args.engine, root, dataDir, env, secrets: sopsSecrets(root, env)});
  } catch (e) { return fail(e.message); }
  values = p.values;
  for (const n of p.notes) console.error(redact(n, values));
  if (p.account && env.DAG_RUN_ARTIFACTS_DIR) {
    try { writeArtifact(env.DAG_RUN_ARTIFACTS_DIR, args.step, p.account, args.engine, modelOf(args.command)); }
    catch (e) { console.error(`account-exec: could not record the account: ${redact(e.message, values)}`); }
  }
  const piped = values.length > 0;
  const child = spawn(args.command[0], args.command.slice(1), {env: p.env, stdio: piped ? ['inherit', 'pipe', 'pipe'] : 'inherit'});
  if (piped) { redactLines(child.stdout, process.stdout, values); redactLines(child.stderr, process.stderr, values); }
  const forward = signal => { try { child.kill(signal); } catch { /* gone */ } };
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, forward);
  let failed = false;
  child.on('error', e => { failed = true; fail(e.message, e.code === 'ENOENT' ? 127 : 1); });
  child.on('close', (code, signal) => {
    if (failed) return;
    if (code !== null) process.exitCode = code;
    else if (signal) process.exitCode = 128 + (os.constants.signals[signal] || 0);
  });
}

if (require.main === module) main(process.argv.slice(2));

module.exports = {redact, parseArgs, prepare, main};
