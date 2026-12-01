// Extensions on native Windows (no Bash, no Unix sockets for Node): how the Windows stack runs an
// extension's processes, which connection hook runs where, and the gateway's two transports.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {extensionProcess} = require('../template/framework/scripts/windows-stack.cjs');
const {hooks, launcher} = require('../template/framework/scripts/connect-extensions.cjs');

const health = {host: '127.0.0.1', port: 51234, path: '/health'};

test('an extension process runs through the launcher\'s Node entry, its probe on its private API', () => {
  const spec = {
    command: 'framework/scripts/run-ext.sh biz -- node extensions/biz/gateway.cjs',
    readiness_probe: {exec: {command: 'framework/scripts/run-ext.sh biz -- bash -c \'curl -fsS x\''}, timeout_seconds: 10},
    availability: {restart: 'always', backoff_seconds: 3},
    environment: ['IGNORED=1'],
  };
  assert.deepEqual(extensionProcess('biz', 'ext-biz-login', spec, 'C:/node/node.exe', health), {
    entrypoint: ['C:/node/node.exe', 'framework/scripts/extensions.cjs', 'run', 'biz', '--', 'C:/node/node.exe', 'extensions/biz/gateway.cjs'],
    availability: {restart: 'always', backoff_seconds: 3},
    readiness_probe: {http_get: {...health, status_code: 204}, initial_delay_seconds: 2, period_seconds: 3, timeout_seconds: 10, failure_threshold: 40},
  });
  const plain = extensionProcess('biz', 'ext-biz-publication', {command: 'framework/scripts/run-ext.sh biz -- node extensions/biz/publication.cjs connect'}, 'node.exe', health);
  assert.deepEqual(plain.entrypoint.slice(5), ['node.exe', 'extensions/biz/publication.cjs', 'connect']);
  assert.equal(plain.readiness_probe, undefined);
  for (const command of ['bash extensions/biz/run.sh', 'framework/scripts/run-ext.sh other -- node x.cjs', 'framework/scripts/run-ext.sh biz -- python3 x.py', 'framework/scripts/run-ext.sh biz -- node']) {
    assert.throws(() => extensionProcess('biz', 'p', {command}, 'node.exe', health), /native Windows runs a process only as/);
  }
});

test('a Node connection hook runs everywhere; a Bash one is skipped only on native Windows', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-hooks-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const [id, files] of Object.entries({both: ['connect.cjs', 'connect.sh'], node: ['connect.cjs'], bash: ['connect.sh']})) {
    fs.mkdirSync(path.join(root, 'extensions', id), {recursive: true});
    for (const file of files) fs.writeFileSync(path.join(root, 'extensions', id, file), '');
  }
  const cwd = process.cwd();
  process.chdir(root);
  try {
    assert.deepEqual(hooks({root, windows: false}), [['bash', 'bash', 'extensions/bash/connect.sh'], ['both', 'node', 'extensions/both/connect.cjs'], ['node', 'node', 'extensions/node/connect.cjs']]);
    assert.deepEqual(hooks({root, windows: true})[0], ['bash', null, 'extensions/bash/connect.sh']);
  } finally {
    process.chdir(cwd);
  }
  assert.deepEqual(launcher('biz', 'node', 'extensions/biz/connect.cjs', false), ['framework/scripts/run-ext.sh', ['biz', '--', 'node', 'extensions/biz/connect.cjs']]);
  assert.deepEqual(launcher('biz', 'node', 'extensions/biz/connect.cjs', true), ['mise', ['exec', '--', 'node', 'framework/scripts/extensions.cjs', 'run', 'biz', '--', 'node', 'extensions/biz/connect.cjs']]);
});

const caddy = spawnSync('caddy', ['version'], {encoding: 'utf8'});
test('the gateway reaches an extension over its socket, or over loopback with its token where FYSO_EXT_NETWORK=tcp', {skip: caddy.status !== 0 && 'caddy is not on PATH'}, t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-caddy-'));
  t.after(() => fs.rmSync(data, {recursive: true, force: true}));
  fs.mkdirSync(path.join(data, 'caddy'));
  fs.writeFileSync(path.join(data, 'caddy', 'extensions.map'), 'biz 127.0.0.1:51234 secret-token\n');
  const root = path.join(__dirname, '..', 'template');
  const adapt = network => {
    const result = spawnSync('caddy', ['adapt', '--config', 'Caddyfile', '--adapter', 'caddyfile'], {cwd: root, encoding: 'utf8', env: {
      ...process.env, FYSO_EXT_NETWORK: network, FYSO_ROOT: root, FYSO_DATA: data, FYSO_HTTP_PORT: '8400', FYSO_WEB_DOMAIN: 'x-8400.localhost',
      FYSO_CADDY_ADMIN_PORT: '8408', FYSO_AUTH_UPSTREAM: '127.0.0.1:8409', FYSO_DAGU_PORT: '8401', FYSO_OMB_PORT: '8404',
      FYSO_PANEL_ROOT: path.join(root, 'framework', 'panel-placeholder'), FYSO_MCP_SOCKET: '/tmp/m.sock', FYSO_CONNECTOR_SETUP_SOCKET: '/tmp/c.sock'}});
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const unix = adapt('unix');
  for (const id of ['extensionApi', 'extensionOAuthCallback', 'extensionSignIn']) assert.ok(unix.includes(`"dial":"unix//tmp/fyso-ext-{http.regexp.${id}.1}-8400.sock"`), id);
  assert.ok(!unix.includes('X-Fyso-Ext-Token'));
  const tcp = adapt('tcp');
  assert.ok(!tcp.includes('unix//tmp/fyso-ext-'));
  assert.equal(tcp.split('"dial":"{fyso_ext_dial}"').length - 1, 3);
  assert.ok(tcp.includes('"outputs":["127.0.0.1:51234","secret-token"]'));
  assert.ok(tcp.includes('"X-Fyso-Ext-Token":["{fyso_ext_token}"]'));
});

test('an extension change reloads the running Windows supervisor and never restarts its core services', () => {
  const {reloaded} = require('../template/framework/scripts/windows-stack.cjs');
  const running = {
    'web-auth': {entrypoint: ['tinyauth.exe'], environment: ['A=1']},
    dagu: {entrypoint: ['dagu.exe', 'start-all'], environment: ['HOME=x']},
    omb: {entrypoint: ['node.exe', 'cli.js']},
    'connector-setup': {entrypoint: ['node.exe', 'composio-setup.cjs']},
    'mcp-remote': {entrypoint: ['node.exe', 'fyso-mcp.cjs'], environment: ['FYSO_MCP_PROXY_TOKEN=kept']},
    'ext-old-api': {entrypoint: ['node.exe', 'old.cjs']},
    'prepare-caddy': {entrypoint: ['powershell.exe'], environment: ['FYSO_EXT_OLD_PORT=1']},
    caddy: {entrypoint: ['caddy.exe']},
  };
  // Rendered from a Dagu step's environment, which differs (no HOME): the running Dagu must stay as it runs.
  const fresh = {
    'web-auth': {entrypoint: ['tinyauth.exe'], environment: ['A=2']},
    dagu: {entrypoint: ['dagu.exe', 'start-all'], environment: []},
    omb: {entrypoint: ['node.exe', 'cli.js', 'changed']},
    'connector-setup': {entrypoint: ['node.exe']},
    'mcp-remote': {entrypoint: ['node.exe'], environment: ['FYSO_MCP_PROXY_TOKEN=kept']},
    'ext-new-api': {entrypoint: ['node.exe', 'new.cjs']},
    'prepare-caddy': {entrypoint: ['powershell.exe'], environment: ['FYSO_EXT_NEW_PORT=2']},
    caddy: {entrypoint: ['caddy.exe']},
  };
  const stack = reloaded(running, fresh);
  assert.deepEqual(Object.keys(stack), ['web-auth', 'dagu', 'omb', 'connector-setup', 'mcp-remote', 'ext-new-api', 'prepare-caddy', 'caddy']);
  for (const name of ['web-auth', 'dagu', 'omb', 'connector-setup', 'mcp-remote']) assert.equal(stack[name], running[name], name);
  assert.equal(stack['ext-new-api'], fresh['ext-new-api'], 'a new extension process starts; a removed one is gone');
  assert.equal(stack['prepare-caddy'], fresh['prepare-caddy'], 'the gateway is configured for the new set');
  // A project run without web login keeps it absent.
  const {'web-auth': _, ...upstream} = running;
  assert.ok(!('web-auth' in reloaded(upstream, fresh)) || reloaded(upstream, fresh)['web-auth'] === undefined);
});

test('the Windows supervisor starts from a detached keeper that holds it attached with a hidden console', () => {
  const text = require('node:fs').readFileSync(require.resolve('../template/framework/scripts/start-windows-supervisor.cjs'), 'utf8');
  const spawns = [...text.matchAll(/spawn\(([^;]+?)\{([^}]*)\}\)/gs)].map(m => m[2]);
  assert.equal(spawns.length, 2);
  const [supervisor, keeper] = spawns;
  // libuv: detached is DETACHED_PROCESS (no console for the supervisor's programs); attached with every
  // stdio ignored and windowsHide is CREATE_NO_WINDOW, a console they share that is never shown.
  assert.doesNotMatch(supervisor, /detached/);
  assert.match(supervisor, /stdio: 'ignore', windowsHide: true/);
  assert.match(keeper, /detached: true, stdio: 'ignore', windowsHide: true/);
});

test('the OpenMausBot CLI\'s shutdown abort on Windows is read by its answer, never elsewhere', () => {
  const {abortedAfterAnswer} = require('../template/framework/scripts/omb-cli.cjs');
  const stderr = 'Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), file src\\win\\async.c, line 76\r\n';
  const run = (stdout, extra = {}) => ({status: 3, stdout, stderr, ...extra});
  assert.equal(abortedAfterAnswer(run('{"bots":[]}'), 'win32'), true);
  assert.equal(abortedAfterAnswer(run('warning\n{"created":1}'), 'win32'), true);
  assert.equal(abortedAfterAnswer(run('{"error":"unknown model"}'), 'win32'), false, 'an answer that names an error stays a failure');
  assert.equal(abortedAfterAnswer(run('{"ok":false}'), 'win32'), false);
  assert.equal(abortedAfterAnswer(run('{"bots":[]}', {stderr: 'Error: boom'}), 'win32'), false, 'any other failure stays a failure');
  assert.equal(abortedAfterAnswer(run('{"bots":[]}'), 'linux'), false, 'only on Windows');
  assert.equal(abortedAfterAnswer(run('{"bots":[]}', {status: 0}), 'win32'), false);
});
