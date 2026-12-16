const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const yaml = require('yaml');
const {releaseStaleOmbLease, writeStack} = require('../template/framework/scripts/windows-stack.cjs');

test('a Windows start removes the OpenMausBot leases a stopped server left and logs them', t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-windows-stack-'));
  t.after(() => fs.rmSync(data, {recursive: true, force: true}));
  const lease = path.join(data, 'omb', 'openmausbot-server.lease');
  const child = path.join(data, 'omb', '.openmausbot-server-child', 'openmausbot-server.lease');
  fs.mkdirSync(path.dirname(child), {recursive: true});
  fs.writeFileSync(lease, JSON.stringify({version: 1, pid: 876}));
  fs.writeFileSync(child, 'not json');

  assert.equal(releaseStaleOmbLease(data, pid => pid === 876), 2);
  assert.equal(fs.existsSync(lease), false);
  assert.equal(fs.existsSync(child), false);
  const log = fs.readFileSync(path.join(data, 'logs', 'omb-lease.log'), 'utf8');
  assert.match(log, /removed omb[\\/]openmausbot-server\.lease \(pid 876, a live process now holds that pid\)/);
  assert.match(log, /\(pid null, no such process\)/);
});

test('a Windows start without leftover leases changes nothing', t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-windows-stack-'));
  t.after(() => fs.rmSync(data, {recursive: true, force: true}));
  assert.equal(releaseStaleOmbLease(data), 0);
  assert.equal(fs.existsSync(path.join(data, 'logs')), false);
});

/** Render the Windows stack as `up` does, with `mise.exe where` and the yaml lookup stubbed (this runs off Windows too). */
async function renderStack(t, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-windows-render-'));
  const cwd = process.cwd(), pathValue = process.env.PATH;
  t.after(() => {
    process.chdir(cwd);
    process.env.PATH = pathValue;
    fs.rmSync(dir, {recursive: true, force: true});
  });
  const shim = path.join(dir, 'bin');
  fs.mkdirSync(shim);
  fs.writeFileSync(path.join(shim, 'mise.exe'), `#!/bin/sh\necho ${dir}/tool\n`, {mode: 0o755});
  process.env.PATH = shim + path.delimiter + pathValue;
  require.cache[require.resolve('../template/framework/scripts/which.cjs')] = {
    id: 'which', filename: 'which', loaded: true, exports: {...require('../template/framework/scripts/which.cjs'), yaml: () => yaml},
  };
  const data = path.join(dir, 'data'), root = path.join(dir, 'project');
  fs.mkdirSync(path.join(data, 'windows-supervisor'), {recursive: true});
  fs.mkdirSync(root);
  process.chdir(root);
  const ports = ['HTTP', 'DAGU', 'DAGU_SCHEDULER', 'DAGU_WORKER_HEALTH', 'OMB', 'OMB_WEBHOOK', 'DAGU_COORDINATOR',
    'DAGU_COORDINATOR_HEALTH', 'CADDY_ADMIN', 'AUTH'];
  const env = {FYSO_ROOT: root, FYSO_DATA: data, FYSO_ADMIN_USER: 'admin', FYSO_ADMIN_PASSWORD: 'secret', ...extra,
    ...Object.fromEntries(ports.map((name, index) => [`FYSO_${name}_PORT`, String(38000 + index)]))};
  await writeStack(env);
  return yaml.parse(fs.readFileSync(path.join(data, 'windows-supervisor', 'stack.yaml'), 'utf8')).processes;
}

test('every core service and the gateway of the Windows stack restarts as it does on Linux and macOS', async t => {
  const unix = yaml.parse(fs.readFileSync(path.join(__dirname, '..', 'template', 'process-compose.yaml'), 'utf8')).processes;
  const windows = await renderStack(t);
  const core = ['web-auth', 'dagu', 'omb', 'connector-setup', 'mcp-remote', 'caddy'];
  for (const name of core) {
    assert.ok(unix[name].availability, `${name} has a restart policy in template/process-compose.yaml`);
    assert.deepEqual(windows[name].availability, unix[name].availability, `${name} on Windows`);
  }
  // OpenMausBot crashed once right after start on a Windows runner and was never retried, so the gateway never came up.
  assert.equal(windows.omb.availability.restart, 'always');
  // One-shot steps must not restart: prepare-caddy runs to completion and caddy waits on that.
  assert.equal(windows['prepare-caddy'].availability, undefined);
});

test('Windows hands an exported telemetry opt-out to the scheduled launcher', async t => {
  const {runScheduled} = require('../template/framework/scripts/run-telemetry.cjs');
  const stack = await renderStack(t, {FYSO_TELEMETRY: 'off'});
  const dagu = Object.fromEntries(stack.dagu.environment.map(line => line.split(/=(.*)/s).slice(0, 2)));
  assert.equal(dagu.FYSO_TELEMETRY, 'off');
  assert.ok(dagu.DAGU_ENV_PASSTHROUGH_PREFIXES.split(',').includes('FYSO_'), 'Dagu passes it on to steps');
  assert.equal(runScheduled(dagu, () => assert.fail('mise must not be read'), () => assert.fail('the sender must not start')), 0);
});

test('Windows routes the optional Composio credential only to OMB', async t => {
  const stack = await renderStack(t, {FYSO_COMPOSIO_API_KEY:'fixture-app-key', COMPOSIO_API_KEY:'ambient'});
  assert.equal(JSON.stringify(stack).includes('ambient'), false);
  assert.deepEqual(Object.keys(stack).filter(id => stack[id].environment?.includes('COMPOSIO_API_KEY=fixture-app-key')), ['omb']);
});

test('Windows agent keeps the isolated profile and locates user-installed engines', async t => {
  const stack = await renderStack(t, {
    USERPROFILE: 'C:\\Users\\Test User', APPDATA: 'D:\\Roaming', LOCALAPPDATA: 'D:\\Local',
    OMB_EXTRA_PATH: 'D:\\Custom CLI', Path: 'C:\\Tools',
  });
  const vars = Object.fromEntries(stack.omb.environment.map(line => line.split('=')));
  assert.match(vars.USERPROFILE, /omb-profile$/);
  assert.equal(vars.APPDATA, vars.USERPROFILE);
  assert.equal(vars.LOCALAPPDATA, vars.USERPROFILE);
  assert.ok(vars.OMB_EXTRA_PATH, 'expected the native agent search path');
  const dirs = vars.OMB_EXTRA_PATH.split(';');
  assert.equal(dirs[0], 'D:\\Custom CLI');
  assert.ok(dirs.includes('C:\\Users\\Test User\\.local\\bin'));
  assert.ok(dirs.includes('D:\\Roaming\\npm'));
  assert.ok(dirs.includes('D:\\Local\\Microsoft\\WinGet\\Links'));
  assert.ok(!stack.caddy.environment.some(line => line.startsWith('OMB_EXTRA_PATH=')));
});
