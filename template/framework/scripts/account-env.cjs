// What an account needs to run its engine: a private directory under ${FYSO_DATA}/accounts/<id>/,
// the credential file the engine reads and, given the real CLI, a wrapper executable that runs
// it with this account. Used by accounts-sync (OpenMausBot instances) and by workflow steps.
// Values are written only to 0600 files in 0700 directories and never appear in errors.
'use strict';
const fs = require('node:fs'), path = require('node:path');

const SECRET_MARK = '.fyso-secret';   // a directory whose files hold a secret: removed whole on withdrawal

function accountDir(dataDir, id) { return path.join(dataDir, 'accounts', id); }

/** The engine's current login (`<engine>-default`, implicit or declared as a login): it runs as today. */
function isDefault(account) {
  return account.origin === 'default' || (account.id === `${account.engine}-default` && account.credential.type === 'login');
}

function privateDir(dir) {
  fs.mkdirSync(dir, {recursive: true, mode: 0o700});
  fs.chmodSync(dir, 0o700);
}

/** Write only when the content differs; always leave the file with `mode`. */
function writePrivate(file, content, mode = 0o600) {
  let same = false;
  try { same = fs.readFileSync(file, 'utf8') === content; } catch { /* missing */ }
  if (!same) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, content, {mode});
    fs.renameSync(tmp, file);
  }
  fs.chmodSync(file, mode);
}

/** The secret string of an account: a Biz account's secret is JSON holding `credential`. */
function secretValue(account, secrets) {
  const name = account.credential.name;
  let raw;
  try { raw = secrets && secrets.get(name); } catch { raw = undefined; }
  if (typeof raw !== 'string' || !raw) throw new Error(`account ${account.id}: secret ${name} could not be read`);
  if (account.origin !== 'biz') return raw.trim();
  try {
    const value = JSON.parse(raw).credential;
    if (typeof value === 'string' && value) return value.trim();
  } catch { /* fall through */ }
  throw new Error(`account ${account.id}: secret ${name} has no credential`);
}

const q = s => `'${String(s).replaceAll("'", `'\\''`)}'`;

function wrapper(account, dir, cli, credentialVar) {
  const lines = ['#!/bin/sh', `# Account ${account.id}: written by framework/scripts/account-env.cjs on every sync; do not edit.`];
  if (account.engine === 'claude') {
    lines.push(`CLAUDE_CONFIG_DIR=${q(dir)}; export CLAUDE_CONFIG_DIR`);
    lines.push('unset CLAUDE_CODE_OAUTH_TOKEN ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN');
    if (credentialVar) lines.push(`${credentialVar}=$(cat ${q(path.join(dir, 'credential'))}) || exit 1; export ${credentialVar}`);
  } else {
    lines.push(`CODEX_HOME=${q(dir)}; export CODEX_HOME`, 'unset OPENAI_API_KEY');
  }
  lines.push(`exec ${q(cli)} "$@"`, '');
  return lines.join('\n');
}

/**
 * Prepare an account to run its engine.
 *
 * @param {import('./accounts.cjs').Account} account
 * @param {{dataDir: string, secrets?: {get(name: string): string|undefined}, cli?: string}} o
 *   `cli` is the real engine executable; without it no wrapper is written.
 * @returns {{dir: string|null, bin?: string, env: Object<string, string>}}
 *   `env` maps variable names to values for running the engine as this account (it may hold
 *   the secret: never log it). A default account uses the engine's current login: `{dir: null, env: {}}`.
 * @throws {Error} naming the account and secret (never the value) when a secret cannot be read.
 */
function materialize(account, {dataDir, secrets, cli} = {}) {
  if (isDefault(account)) return {dir: null, env: {}};
  const dir = accountDir(dataDir, account.id), secret = account.credential.type === 'secret';
  const value = secret ? secretValue(account, secrets) : null;
  privateDir(path.join(dataDir, 'accounts'));
  privateDir(dir);
  if (secret) writePrivate(path.join(dir, SECRET_MARK), '');
  else if (fs.existsSync(path.join(dir, SECRET_MARK))) {
    // Was a secret account: its credential, API-key auth.json and wrapper must not outlive the switch.
    for (const f of ['credential', 'auth.json', 'bin', SECRET_MARK]) fs.rmSync(path.join(dir, f), {recursive: true, force: true});
  }
  const env = {};
  let credentialVar = null;
  if (account.engine === 'claude') {
    env.CLAUDE_CONFIG_DIR = dir;
    if (secret) {
      credentialVar = account.kind === 'api' ? 'ANTHROPIC_API_KEY' : 'CLAUDE_CODE_OAUTH_TOKEN';
      writePrivate(path.join(dir, 'credential'), value);
      env[credentialVar] = value;
    }
  } else {
    env.CODEX_HOME = dir;
    // The format `codex login --with-api-key` writes.
    if (secret) writePrivate(path.join(dir, 'auth.json'), JSON.stringify({auth_mode: 'apikey', OPENAI_API_KEY: value}, null, 2) + '\n');
  }
  const out = {dir, env};
  if (cli) {
    privateDir(path.join(dir, 'bin'));
    out.bin = path.join(dir, 'bin', account.engine);
    writePrivate(out.bin, wrapper(account, dir, cli, credentialVar), 0o700);
  }
  return out;
}

/** Remove what materialize wrote for a withdrawn account: a secret account's directory goes whole;
 * a login directory (a person's sign-in) is kept. Returns true when something was removed. */
function forget(dataDir, id) {
  const dir = accountDir(dataDir, id);
  if (!fs.existsSync(path.join(dir, SECRET_MARK))) return false;
  fs.rmSync(dir, {recursive: true, force: true});
  return true;
}

/** Ids of the accounts that have a secret directory on disk. */
function secretAccounts(dataDir) {
  let ids = [];
  try { ids = fs.readdirSync(path.join(dataDir, 'accounts')); } catch { /* no pool yet */ }
  return ids.filter(id => fs.existsSync(path.join(accountDir(dataDir, id), SECRET_MARK)));
}

/** The engine executable on PATH (not resolved through links, so a mise shim stays a shim), or null. */
function findCli(command, env = process.env) {
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, command);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* not here */ }
  }
  return null;
}

module.exports = {materialize, forget, secretAccounts, accountDir, findCli, isDefault};
