// Workflow engine steps under the selected account (account-exec.cjs).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {spawnSync} = require('node:child_process');
const {redact, prepare, parseArgs} = require('../template/framework/scripts/account-exec.cjs');

const SCRIPT = path.join(__dirname, '../template/framework/scripts/account-exec.cjs');
const TOKEN = 'sk-ant-oat01-TOPSECRET-token-value';
const OPENAI = 'sk-proj-TOPSECRET-openai-value';
const WATCHED = ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CODEX_HOME', 'OPENAI_API_KEY'];

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-account-exec-'));

/** A project with an optional accounts.yaml, a fake `sops` on PATH and a fake engine command. */
function fixture(yaml, {sopsFails = false} = {}) {
  const root = tmp(), data = path.join(root, '.data'), artifacts = path.join(root, 'artifacts'), bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  if (yaml) { fs.mkdirSync(path.join(root, 'project')); fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), yaml); }
  fs.writeFileSync(path.join(root, 'secrets.enc.yaml'), 'TEAM_TOKEN: ENC[x]\nOPENAI_KEY: ENC[y]\nsops: {}\n');
  // Fake sops: prints FAKE_SOPS_<NAME>; on failure it echoes the value to stderr like a noisy tool would.
  fs.writeFileSync(path.join(bin, 'sops'), `#!/usr/bin/env node
const name = /\\["(.+)"\\]/.exec(process.argv[4])[1], value = process.env['FAKE_SOPS_' + name] || '';
if (process.env.FAKE_SOPS_FAIL) { process.stderr.write('sops: cannot decrypt ' + value + '\\n'); process.exit(1); }
process.stdout.write(value);
`, {mode: 0o755});
  // Fake engine: prints the names of the credential variables it got (never values), the
  // directories (not secret), optionally echoes a variable to stderr, then exits with a code.
  const engine = path.join(bin, 'engine.cjs');
  fs.writeFileSync(engine, `const e = process.env, watched = ${JSON.stringify(WATCHED)};
console.log(JSON.stringify({names: watched.filter(n => n in e), all: Object.keys(e).sort(), CLAUDE_CONFIG_DIR: e.CLAUDE_CONFIG_DIR || null, CODEX_HOME: e.CODEX_HOME || null, argv: process.argv.slice(2)}));
if (e.ECHO) process.stderr.write('engine failed: ' + e[e.ECHO] + '\\nsecond line ' + e[e.ECHO]);
process.exit(Number(e.EXIT || 0));
`);
  const env = {
    PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: process.env.HOME, FYSO_ROOT: root, FYSO_DATA: data,
    DAG_RUN_ARTIFACTS_DIR: artifacts, FAKE_SOPS_TEAM_TOKEN: TOKEN, FAKE_SOPS_OPENAI_KEY: OPENAI,
    ANTHROPIC_API_KEY: 'inherited-key', OPENAI_API_KEY: 'inherited-openai',
    ...(sopsFails ? {FAKE_SOPS_FAIL: '1'} : {}),
  };
  const run = (engineName, extraEnv = {}, args = []) => {
    const r = spawnSync(process.execPath, [SCRIPT, engineName, '--step', 'agent_x', '--', process.execPath, engine, ...args],
      {env: {...env, ...extraEnv}, encoding: 'utf8'});
    let out = null;
    try { out = JSON.parse(r.stdout.split('\n')[0]); } catch { /* none */ }
    return {...r, out};
  };
  const artifact = () => JSON.parse(fs.readFileSync(path.join(artifacts, 'accounts', 'agent_x.json'), 'utf8'));
  return {root, data, artifacts, env, run, artifact, engine};
}

const LOGIN = `version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: codex-default, engine: codex, kind: subscription, priority: 50, credential: login}
  - {id: claude-main, engine: claude, kind: subscription, priority: 10, credential: login}
`;
const TOKEN_YAML = `version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: codex-default, engine: codex, kind: subscription, priority: 50, credential: login}
  - {id: claude-team, engine: claude, kind: subscription, priority: 10, credential: {secret: TEAM_TOKEN}}
`;
const CODEX_API = `version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: codex-default, engine: codex, kind: subscription, priority: 50, credential: login}
  - {id: codex-api, engine: codex, kind: api, priority: 10, cap: {monthlyUsd: 50}, credential: {secret: OPENAI_KEY}}
`;

test('a claude login account sets CLAUDE_CONFIG_DIR to its directory and records the account', () => {
  const fx = fixture(LOGIN);
  const r = fx.run('claude');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.out.CLAUDE_CONFIG_DIR, path.join(fx.data, 'accounts', 'claude-main'));
  assert.ok(!r.out.names.includes('ANTHROPIC_API_KEY'), 'an inherited key must not override the account');
  assert.deepEqual(fx.artifact(), {v: 1, step: 'agent_x', account: 'claude-main', engine: 'claude'});
});

test('a claude token account gets CLAUDE_CODE_OAUTH_TOKEN; the value never reaches stdout, stderr or the artifact', () => {
  const fx = fixture(TOKEN_YAML);
  const r = fx.run('claude');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.out.names.includes('CLAUDE_CODE_OAUTH_TOKEN'));
  assert.ok(r.out.names.includes('CLAUDE_CONFIG_DIR'));
  assert.ok(!r.out.names.includes('ANTHROPIC_API_KEY'));
  const art = fs.readFileSync(path.join(fx.artifacts, 'accounts', 'agent_x.json'), 'utf8');
  for (const text of [r.stdout, r.stderr, art]) assert.ok(!text.includes(TOKEN));
  assert.deepEqual(fx.artifact(), {v: 1, step: 'agent_x', account: 'claude-team', engine: 'claude'});
});

test('a CLI failure that echoes the credential is redacted and its exit code propagates', () => {
  const fx = fixture(TOKEN_YAML);
  const r = fx.run('claude', {ECHO: 'CLAUDE_CODE_OAUTH_TOKEN', EXIT: '3'});
  assert.equal(r.status, 3);
  assert.ok(!r.stderr.includes(TOKEN) && !r.stdout.includes(TOKEN));
  assert.match(r.stderr, /engine failed: \[redacted\]\nsecond line \[redacted\]/);
});

test('a codex api account writes auth.json 0600 under the account and sets CODEX_HOME', () => {
  const fx = fixture(CODEX_API);
  const r = fx.run('codex');
  assert.equal(r.status, 0, r.stderr);
  const dir = path.join(fx.data, 'accounts', 'codex-api');
  assert.equal(r.out.CODEX_HOME, dir);
  assert.ok(!r.out.names.includes('OPENAI_API_KEY'), 'an inherited OpenAI key must not override the account');
  const auth = path.join(dir, 'auth.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(auth).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(auth, 'utf8')).OPENAI_API_KEY, OPENAI);
  assert.ok(!r.stdout.includes(OPENAI) && !r.stderr.includes(OPENAI));
  assert.deepEqual(fx.artifact(), {v: 1, step: 'agent_x', account: 'codex-api', engine: 'codex'});
});

test('without accounts.yaml the command runs with the inherited environment and no artifact', () => {
  const fx = fixture(null);
  const r = fx.run('claude', {EXIT: '5'});
  assert.equal(r.status, 5);
  assert.equal(r.stderr, '');
  const direct = spawnSync(process.execPath, [fx.engine], {env: {...fx.env, EXIT: '5'}, encoding: 'utf8'});
  assert.deepEqual(r.out.all, JSON.parse(direct.stdout.split('\n')[0]).all);
  assert.deepEqual(r.out.names, ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
  assert.equal(fs.existsSync(fx.artifacts), false);
  assert.equal(fs.existsSync(path.join(fx.data, 'accounts')), false);
});

test('the default account keeps the inherited login and is recorded', () => {
  const fx = fixture('version: 1\naccounts: []\n');
  const r = fx.run('claude');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.out.names, ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY']);
  assert.deepEqual(fx.artifact(), {v: 1, step: 'agent_x', account: 'claude-default', engine: 'claude'});
});

test('the cached state moves selection past an account over its cap', () => {
  const fx = fixture(`version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: codex-default, engine: codex, kind: subscription, priority: 50, credential: login}
  - {id: claude-main, engine: claude, kind: subscription, priority: 10, credential: login}
  - {id: claude-two, engine: claude, kind: subscription, priority: 20, credential: login}
`);
  fs.mkdirSync(path.join(fx.data, 'accounts'), {recursive: true});
  fs.writeFileSync(path.join(fx.data, 'accounts', 'state.json'), JSON.stringify({checkedAt: '2026-01-01T00:00:00Z',
    usage: {'claude-main': {fiveHour: {usedPercent: 100, resetsAt: null}, signedIn: true, held: true}}}));
  const r = fx.run('claude');
  assert.equal(r.out.CLAUDE_CONFIG_DIR, path.join(fx.data, 'accounts', 'claude-two'));
});

test('a sops failure that would echo the value fails the step without printing it', () => {
  const fx = fixture(TOKEN_YAML, {sopsFails: true});
  const r = fx.run('claude');
  assert.equal(r.status, 1);
  assert.ok(!r.stderr.includes(TOKEN) && !r.stdout.includes(TOKEN));
  assert.match(r.stderr, /claude-team/);
});

test('redact removes every credential value it was given, including from a sops error', () => {
  const err = `Command failed: sops decrypt\nError: failed to decrypt "${TOKEN}" (twice: ${TOKEN})`;
  assert.equal(redact(err, [TOKEN]), 'Command failed: sops decrypt\nError: failed to decrypt "[redacted]" (twice: [redacted])');
  assert.equal(redact('a.b*c and x', ['a.b*c', '', null]), '[redacted] and x');
  assert.equal(redact('nothing', []), 'nothing');
});

test('an error thrown with the value inside is redacted before it is printed', () => {
  const root = tmp(), data = path.join(root, '.data');
  fs.mkdirSync(path.join(root, 'project'));
  fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), TOKEN_YAML);
  const secrets = {names: () => ['TEAM_TOKEN'], get: () => TOKEN};
  const p = prepare({engine: 'claude', root, dataDir: data, env: {}, secrets, platform: 'linux'});
  assert.deepEqual(p.values, [TOKEN]);
  assert.ok(!redact(`spawn failed: ${TOKEN}`, p.values).includes(TOKEN));
});

test('on Windows a secret account falls back to the inherited login with a note', () => {
  const root = tmp(), data = path.join(root, '.data');
  fs.mkdirSync(path.join(root, 'project'));
  fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), TOKEN_YAML);
  const secrets = {names: () => ['TEAM_TOKEN'], get: () => TOKEN};
  const env = {ANTHROPIC_API_KEY: 'x'};
  const p = prepare({engine: 'claude', root, dataDir: data, env, secrets, platform: 'win32'});
  assert.deepEqual(p.env, env);
  assert.equal(p.account, 'claude-default');
  assert.ok(p.notes.some(n => /Windows/.test(n)));
  assert.equal(fs.existsSync(path.join(data, 'accounts', 'claude-team')), false);
});

test('arguments: engine, step and command; an empty --flag value is dropped as harness.run does', () => {
  assert.deepEqual(parseArgs(['claude', '--step', 'agent_claude', '--', 'claude', '-p', 'do it', '--model', '', '--max-turns', '40']),
    {engine: 'claude', step: 'agent_claude', command: ['claude', '-p', 'do it', '--max-turns', '40']});
  assert.deepEqual(parseArgs(['codex', '--', 'codex', 'exec', 'x', '--model', 'gpt']).command, ['codex', 'exec', 'x', '--model', 'gpt']);
  assert.throws(() => parseArgs(['gemini', '--', 'x']), /claude or codex/);
  assert.throws(() => parseArgs(['claude', '--step', '../x', '--', 'x']), /step/);
  assert.throws(() => parseArgs(['claude']), /command/);
});

test('a selected secret missing from the secrets file is skipped: the step runs on the next account', () => {
  const root = tmp(), data = path.join(root, '.data');
  fs.mkdirSync(path.join(root, 'project'));
  fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), TOKEN_YAML);
  const secrets = {names: () => ['OTHER'], get: () => undefined};
  const p = prepare({engine: 'claude', root, dataDir: data, env: {}, secrets, platform: 'linux'});
  assert.equal(p.account, 'claude-default');
  assert.ok(p.notes.some(n => /claude-team/.test(n) && /TEAM_TOKEN/.test(n)), p.notes.join('\n'));
});

test('only an empty --model is dropped; other empty values are passed through', () => {
  assert.deepEqual(parseArgs(['claude', '--', 'claude', '--append-system-prompt', '', '--model', '', '-p', 'x']).command,
    ['claude', '--append-system-prompt', '', '-p', 'x']);
});

test('the account artifact records the --model the step runs, so workflow spend can be priced', () => {
  const fx = fixture(LOGIN);
  const r = fx.run('claude', {}, ['--model', 'claude-sonnet-5']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(fx.artifact(), {v: 1, step: 'agent_x', account: 'claude-main', engine: 'claude', model: 'claude-sonnet-5'});
});
