// D109: the panel's "Que lo arregle <engine>" glue (framework/scripts/setup-fix.cjs). Its rules are
// a port of installer/desktop/src/create/fix.ts and report.ts; these checks mirror the desktop's.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const script = path.join(__dirname, '../template/framework/scripts/setup-fix.cjs');
const fix = require(script);

const facts = {home: '/srv/ana', user: 'ana', secrets: ['s3cret-token-value']};

test('redaction: home becomes ~, the user name and tokens are removed', () => {
  assert.equal(fix.redact('log at /srv/ana/proj/.data/logs/omb.log', facts), 'log at ~/proj/.data/logs/omb.log');
  assert.equal(fix.redact('owner ana, host ana-mac, banana stays', facts), 'owner [user], host [user]-mac, banana stays');
  assert.equal(fix.redact('D:\\people\\ana\\p and D:/people/ana/p', {home: 'D:\\people\\ana', user: 'ana', secrets: []}), '~\\p and ~/p');
  const cases = [
    [`token sk-ant-oat01-${'a'.repeat(60)}`, 'token [redacted]'],
    [`gh ghp_${'A1'.repeat(18)} here`, 'gh [redacted] here'],
    ['Authorization: Bearer abc.DEF-123_456', 'Authorization: Bearer [redacted]'],
    [`AGE-SECRET-KEY-1${'QWERTY1234'.repeat(6)}`, '[redacted]'],
    [`KEY=${'0123456789abcdef'.repeat(3)}`, 'KEY=[redacted]'],
    ['the value s3cret-token-value leaked', 'the value [redacted] leaked'],
  ];
  for (const [input, expected] of cases) assert.equal(fix.redact(input, facts), expected, input);
  for (const text of ['phase: workflow', 'port=8600', 'version: 2026.12.2', 'log: /srv/cache/abcdefghijklmnopqrstuvwxyz0123456789/x.log']) {
    assert.equal(fix.redact(text, {home: '/nowhere', user: 'nobody-here', secrets: []}), text);
  }
});

test('secret values come from the environment by name', () => {
  const values = fix.secretValues({PATH: '/usr/bin', FYSO_ADMIN_PASSWORD: 'pass-123456', FYSO_DAGU_AUTH: 'Basic abcdefgh', GH_TOKEN: 'ghtok-12345', SHORT_TOKEN: 'x'});
  assert.deepEqual(values.sort(), ['Basic abcdefgh', 'ghtok-12345', 'pass-123456']);
});

test('engine commands match the desktop copy: no publishing tools, workspace-only sandbox', () => {
  const claude = fix.engineCommand('claude', 'claude', '/p', '/p/.data/setup-fix/r1', 'go');
  assert.deepEqual(claude.args.slice(0, 7), ['-p', 'go', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits']);
  assert.deepEqual(claude.args.slice(7, 9), ['--add-dir', '/p/.data/setup-fix/r1']);
  assert.equal(claude.args[claude.args.indexOf('--disallowedTools') + 1], 'Bash(gh:*),Bash(curl:*),Bash(wget:*),WebFetch,WebSearch');
  assert.doesNotMatch(fix.CLAUDE_ALLOWED_TOOLS, /gh|curl|Web/);
  const codex = fix.engineCommand('codex', 'codex', '/p', '/p', 'go');
  assert.deepEqual(codex.args, ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check', '-C', '/p', 'go']);
  assert.deepEqual(fix.engineCommand('pi', 'pi', '/p', '/p', 'go').args, ['-p', '--mode', 'json', '--no-session', 'go']);
  assert.throws(() => fix.engineCommand('other', 'x', '/p', '/p', 'go'));
  assert.deepEqual(fix.spawnable('C:\\n\\codex.cmd', ['a "b"'], 'win32').args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(fix.spawnable('/bin/codex', ['a'], 'linux').verbatim, false);
});

test('the context states the step and the ownership rules', () => {
  const text = fix.fixContext({step: 'dagu', title: 'Dagu', detail: 'down', check: '{"ok":false}', logs: [{path: '.data/logs/dagu.log', tail: 'boom'}],
    os: 'linux x64', source: 'gh:x', ref: 'abc', engine: 'claude', folder: '/p', runDir: '/p/.data/setup-fix/r', report: '/p/.data/setup-fix/r/report.md'});
  assert.match(text, /Step: dagu — Dagu/);
  assert.match(text, /boom/);
  assert.match(text, /`framework\/` is template-owned/);
  assert.match(text, /no `gh`/);
  assert.doesNotMatch(text, /\{\{\w+\}\}/);
  assert.ok(fix.STEP.test('ext:langfuse') && !fix.STEP.test('../etc') && !fix.STEP.test('ext:A'));
});

test('stream lines become short readable lines', () => {
  assert.deepEqual(fix.formatLine('claude', JSON.stringify({type: 'assistant', message: {content: [{type: 'text', text: 'Looking'}, {type: 'tool_use', name: 'Bash', input: {command: 'mise run doctor'}}]}})), ['Looking', '→ Bash: mise run doctor']);
  assert.deepEqual(fix.formatLine('codex', JSON.stringify({type: 'item.started', item: {type: 'command_execution', command: 'ls'}})), ['→ shell: ls']);
  assert.deepEqual(fix.formatLine('pi', JSON.stringify({type: 'tool_execution_start', toolName: 'read', args: {path: 'a'}})), ['→ read: a']);
  assert.equal(fix.formatLine('claude', 'not json'), null);
});

test('publishing retries without the label and reports gh failures', () => {
  const calls = [];
  const exec = (cmd, args) => {
    calls.push(args);
    return args.includes('--label') ? {code: 1, stdout: '', stderr: "could not add label: 'setup' not found"} : {code: 0, stdout: 'https://github.com/fyso-dev/agentic-framework/issues/7\n', stderr: ''};
  };
  assert.deepEqual(fix.publishIssue(exec, 'gh', 'T', '/b.md'), {kind: 'published', url: 'https://github.com/fyso-dev/agentic-framework/issues/7'});
  assert.equal(calls.length, 2);
  assert.deepEqual(fix.publishIssue(() => ({code: 1, stdout: '', stderr: 'HTTP 401'}), 'gh', 'T', '/b.md'), {kind: 'failed', message: 'HTTP 401'});
  assert.deepEqual(fix.ghStatus(() => ({code: 1}), '/gh'), {publishable: false, reason: 'unauthenticated'});
  assert.deepEqual(fix.ghStatus(() => ({code: 0}), null), {publishable: false, reason: 'no-gh'});
  const long = fix.newIssueUrl('T', 'x'.repeat(10000));
  assert.ok(long.truncated && long.url.length <= fix.MAX_ISSUE_URL);
});

test('run writes the context, streams the engine and report prints the redacted report', {skip: process.platform === 'win32'}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-setup-fix-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(root, '.data', 'logs'), {recursive: true});
  fs.writeFileSync(path.join(root, '.data', 'logs', 'dagu.log'), 'dagu: listen failed\n');
  // A fake `claude`: one stream record, then the report the context asks for.
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"Reading the logs"}]}}'
echo 'stderr noise' >&2
dir=$(dirname "$(grep -o '[^ ]*context.md' <<EOF2
$2
EOF2
)")
printf '# Dagu port taken\\n\\n## Summary\\nToken sk-ant-${'a'.repeat(30)} in ${os.homedir()}/x\\n' > "$dir/report.md"
`, {mode: 0o755});
  const env = {...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FYSO_ROOT: root, FYSO_DATA: path.join(root, '.data'), DAG_RUN_ID: 'r1',
    STEP: 'dagu', ENGINE: 'claude', CONTEXT_B64: Buffer.from(JSON.stringify({title: 'Dagu', detail: 'down', check: '{}'})).toString('base64')};
  const run = spawnSync(process.execPath, [script, 'run'], {env, encoding: 'utf8', cwd: root});
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout.trim(), 'Reading the logs');
  const dir = path.join(root, '.data', 'setup-fix', 'r1');
  assert.match(fs.readFileSync(path.join(dir, 'context.md'), 'utf8'), /dagu: listen failed/);
  assert.match(fs.readFileSync(path.join(dir, 'agent.log'), 'utf8'), /stderr noise/);
  const out = spawnSync(process.execPath, [script, 'report'], {env: {...env, PATH: bin}, encoding: 'utf8', cwd: root});
  assert.equal(out.status, 0, out.stderr);
  const report = JSON.parse(out.stdout);
  assert.equal(report.report.title, 'Dagu port taken');
  assert.match(report.report.body, /Token \[redacted\] in ~\/x/);
  assert.equal(report.publishable, false);
  assert.equal(report.reason, 'no-gh');
  assert.match(report.url, /^https:\/\/github\.com\/fyso-dev\/agentic-framework\/issues\/new\?/);
  const none = spawnSync(process.execPath, [script, 'report'], {env: {...env, DAG_RUN_ID: 'r2'}, encoding: 'utf8', cwd: root});
  assert.deepEqual(JSON.parse(none.stdout), {report: null});
  const bad = spawnSync(process.execPath, [script, 'run'], {env: {...env, STEP: '../x'}, encoding: 'utf8', cwd: root});
  assert.notEqual(bad.status, 0);
});
