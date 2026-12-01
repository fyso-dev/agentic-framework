const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {releaseStaleOmbLease} = require('../template/framework/scripts/windows-stack.cjs');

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
