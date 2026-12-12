const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {reconcile, nativeArgs} = require('../template/framework/scripts/project-mcp.cjs');

const environmentId = 'generated-project-001';
const serversRoute = '/api/mcp/servers';
const bizRoute = `${serversRoute}/fyso-biz`;
const core = require('../template/framework/mcp.json');
const biz = (script = 'extensions/biz/mcp proxy.cjs') => ({
  type: 'stdio', command: 'framework/scripts/run-ext.sh', args: ['biz', '--', 'node', script],
});
const native = (name, extra) => ({
  name, command: 'node', args: ['other.cjs'], enabled: true, envKeys: [], apps: true, scope: 'team', ...extra,
});

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'Fyso Project ')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const put = (file, value) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const data = path.join(root, '.data');
  const mise = path.join(root, 'Runtime Tools', process.platform === 'win32' ? 'mise.exe' : 'mise');
  const env = {
    FYSO_ROOT: root, FYSO_DATA: data, FYSO_OMB_PORT: '37504',
    OPENMAUSBOT_URL: 'http://127.0.0.1:8799', BOT_BIZ_TOKEN: 'synthetic-secret',
  };
  put('framework/mcp.json', core);
  put('framework/scripts/fyso-mcp.cjs', '');
  put('framework/scripts/extensions.cjs', '');
  put('extensions/biz/mcp proxy.cjs', '');
  put('extensions/biz/mcp.json', {mcpServers: {'fyso-biz': biz()}});
  put('.data/omb/environment-id', environmentId);
  put('.mcp.json', {mcpServers: {...core.mcpServers, 'fyso-biz': biz()}});

  const servers = new Map(), writes = [];
  const list = (status = 200) => Response.json({servers: [...servers.values()]}, {status});
  const api = async (address, options) => {
    const url = new URL(address);
    assert.equal(url.origin, 'http://127.0.0.1:37504');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers?.Authorization, undefined);
    if (url.pathname === '/.well-known/openmausbot/environment') {
      return Response.json({environmentId});
    }
    const {method} = options;
    if (method === 'GET') {
      assert.equal(url.pathname, serversRoute);
      return list();
    }
    const body = options.body ? JSON.parse(options.body) : undefined;
    writes.push({method, route: url.pathname, body});
    if (body) assert.equal(options.headers['Content-Type'], 'application/json');
    if (method === 'POST') {
      assert.equal(url.pathname, serversRoute);
      assert.deepEqual(Object.keys(body).sort(), ['args', 'command', 'env', 'name']);
      if (servers.has(body.name)) return Response.json({error: 'Already exists'}, {status: 409});
      // The pinned mutation parser saves a new server disabled even if enabled:true was supplied.
      const {name, command, args, env} = body;
      servers.set(name, native(name, {command, args, envKeys: Object.keys(env).sort(), enabled: false}));
      return list(201);
    }
    const name = url.pathname.slice(serversRoute.length + 1);
    if (!servers.has(name)) return Response.json({error: 'Missing'}, {status: 404});
    if (method === 'PATCH') {
      assert.deepEqual(body, {enabled: true});
      servers.get(name).enabled = true;
    } else {
      assert.equal(method, 'DELETE');
      servers.delete(name);
    }
    return list();
  };
  const options = {root, env, request: api, find: () => mise};
  return {root, put, mise, servers, writes, options};
}

test('registers Fyso and the Biz-style extension with native absolute paths containing spaces', async t => {
  const {root, mise, servers, writes, options} = fixture(t);
  const claudeConfig = path.join(root, '.mcp.json');
  const original = fs.readFileSync(claudeConfig, 'utf8');
  assert.deepEqual(await reconcile(options), {added: 2, removed: 0});
  assert.deepEqual(writes.map(({method, route}) => [method, route]), [
    ['POST', serversRoute], ['PATCH', `${serversRoute}/fyso`],
    ['POST', serversRoute], ['PATCH', bizRoute],
  ]);
  const prefix = ['-C', root, 'exec', '--', 'node'];
  assert.deepEqual(servers.get('fyso').args, [...prefix, path.join(root, 'framework/scripts/fyso-mcp.cjs'), '--no-dagu']);
  assert.deepEqual(servers.get('fyso-biz').args, [
    ...prefix, path.join(root, 'framework/scripts/extensions.cjs'),
    'run', 'biz', '--', 'node', path.join(root, 'extensions/biz/mcp proxy.cjs'),
  ]);
  for (const {body} of writes.filter(write => write.method === 'POST')) {
    assert.equal(body.command, mise);
    assert.ok(path.isAbsolute(body.command));
    assert.deepEqual(Object.values(body.env), ['1']);
  }
  assert.equal(JSON.stringify(writes).includes('synthetic-secret'), false);
  assert.deepEqual(await reconcile(options), {added: 0, removed: 0});
  assert.equal(writes.length, 4);
  assert.equal(fs.readFileSync(claudeConfig, 'utf8'), original);
});

test('retry only a failed project-owned launch, never disabled or custom entries', async t => {
  const {servers, writes, options} = fixture(t);
  await reconcile(options);
  writes.length = 0;
  const biz = servers.get('fyso-biz');
  biz.offFor = ['bot-one'];
  servers.get('fyso').offFor = ['bot-two'];
  servers.get('fyso').enabled = false;
  await reconcile(options);
  assert.deepEqual(writes, [{method: 'PATCH', route: bizRoute, body: {enabled:true}}]);
  writes.length = 0;
  biz.envKeys = [];
  await reconcile(options);
  assert.deepEqual(writes, []);
});

test('keeps native Windows paths with spaces as single arguments', () => {
  const root = 'C:\\Fyso Projects\\Biz Workspace';
  assert.deepEqual(nativeArgs(root, {id: 'biz', script: 'extensions/biz/mcp proxy.cjs'}, path.win32), [
    '-C', root, 'exec', '--', 'node', 'C:\\Fyso Projects\\Biz Workspace\\framework\\scripts\\extensions.cjs',
    'run', 'biz', '--', 'node', 'C:\\Fyso Projects\\Biz Workspace\\extensions\\biz\\mcp proxy.cjs',
  ]);
});

test('registers only configured mise paths and leaves existing registrations alone', async t => {
  const {root, options, writes} = fixture(t);
  const paths = {
    MISE_DATA_DIR: path.join(root, 'Mise Tools'),
    MISE_STATE_DIR: path.join(root, 'Mise State'),
    MISE_CACHE_DIR: path.join(root, 'Mise Cache'),
    MISE_CONFIG_DIR: path.join(root, 'Mise Config'),
    MISE_SOPS_AGE_KEY_FILE: path.join(root, 'Mise Keys', 'project age.txt'),
  };
  Object.assign(options.env, paths, {
    SOPS_AGE_KEY_FILE: path.join(root, 'Unused Age Key'),
    SOPS_AGE_KEY: 'synthetic-inline-key',
    MISE_EXTRA_SECRET: 'synthetic-token',
  });
  assert.deepEqual(await reconcile(options), {added: 2, removed: 0});
  for (const {body} of writes.filter(write => write.method === 'POST')) {
    const [marker] = Object.keys(body.env);
    assert.match(marker, /^FYSO_PROJECT_MCP_[0-9A-F]{64}$/);
    assert.deepEqual(body.env, {[marker]: '1', ...paths});
  }
  options.env.MISE_DATA_DIR = path.join(root, 'Moved Installation');
  writes.length = 0;
  assert.deepEqual(await reconcile(options), {added: 0, removed: 0});
  assert.deepEqual(writes, []);
});

test('skips malformed or non-string mise settings and uses a valid fallback age file', async t => {
  const {root, options, writes} = fixture(t);
  const fallback = path.join(root, 'Fallback Age Directory', 'age.txt');
  Object.assign(options.env, {
    MISE_DATA_DIR: {path: root},
    MISE_STATE_DIR: 123,
    MISE_CACHE_DIR: 'relative/cache',
    MISE_CONFIG_DIR: path.join(root, '${UNTRUSTED}\nconfiguration'),
    MISE_SOPS_AGE_KEY_FILE: 'AGE-SECRET-KEY-SYNTHETIC',
    SOPS_AGE_KEY_FILE: fallback,
  });
  assert.deepEqual(await reconcile(options), {added: 2, removed: 0});
  for (const {body} of writes.filter(write => write.method === 'POST')) {
    const [marker] = Object.keys(body.env);
    assert.deepEqual(body.env, {[marker]: '1', MISE_SOPS_AGE_KEY_FILE: fallback});
  }
});

test('strict confinement uses the project age path and skips host state and config', async t => {
  const {root, options, put, writes} = fixture(t);
  const host = path.join(path.dirname(root), 'Host Settings');
  const install = path.join(host, 'Mise Installation');
  const projectCache = path.join(root, '.data', 'confine', 'home', '.cache', 'mise');
  const projectKey = path.join(root, '.data', 'confine', 'age.txt');
  put('.data/confine/age.txt', 'synthetic-project-key-contents');
  Object.assign(options.env, {
    FYSO_CONFINE: 'strict',
    MISE_DATA_DIR: install,
    MISE_STATE_DIR: path.join(host, 'state'),
    MISE_CACHE_DIR: projectCache,
    MISE_CONFIG_DIR: path.join(host, 'config'),
    MISE_SOPS_AGE_KEY_FILE: path.join(host, 'age.txt'),
    SOPS_AGE_KEY_FILE: path.join(host, 'fallback.txt'),
  });
  assert.deepEqual(await reconcile(options), {added: 2, removed: 0});
  for (const {body} of writes.filter(write => write.method === 'POST')) {
    const [marker] = Object.keys(body.env);
    assert.deepEqual(body.env, {
      [marker]: '1', MISE_DATA_DIR: install, MISE_CACHE_DIR: projectCache, MISE_SOPS_AGE_KEY_FILE: projectKey,
    });
  }
});

test('never forwards a host age path when the confined project key is missing', async t => {
  const {root, options, writes} = fixture(t);
  Object.assign(options.env, {
    FYSO_CONFINED: 'project',
    MISE_SOPS_AGE_KEY_FILE: path.join(root, 'shared-age.txt'),
    SOPS_AGE_KEY_FILE: path.join(root, 'fallback-age.txt'),
  });
  assert.deepEqual(await reconcile(options), {added: 2, removed: 0});
  for (const {body} of writes.filter(write => write.method === 'POST')) {
    assert.deepEqual(Object.values(body.env), ['1']);
  }
});

test('does not forward a symlink in the confined project age-key slot', {skip: process.platform === 'win32'}, async t => {
  const {root, options, put, writes} = fixture(t);
  options.env.FYSO_CONFINE = 'strict';
  put('.data/shared/age.txt', 'synthetic-shared-key');
  const key = path.join(root, '.data', 'confine', 'age.txt');
  fs.mkdirSync(path.dirname(key));
  fs.symlinkSync(path.join(root, '.data', 'shared', 'age.txt'), key);
  assert.deepEqual(await reconcile(options), {added: 2, removed: 0});
  for (const {body} of writes.filter(write => write.method === 'POST')) {
    assert.deepEqual(Object.values(body.env), ['1']);
  }
});

test('leaves disabled, custom, and project-managed native definitions alone', async t => {
  const {put, servers, writes, options} = fixture(t);
  const disabled = native('fyso', {enabled: false});
  const custom = native('fyso-biz', {scope: 'person', envKeys: ['ACCOUNT_TOKEN']});
  servers.set('fyso', disabled);
  servers.set('fyso-biz', custom);
  assert.deepEqual(await reconcile(options), {added: 0, removed: 0});
  assert.deepEqual([...servers.values()], [disabled, custom]);
  servers.delete('fyso');
  put('project/omb-mcp.json', {mcpServers: {fyso: {command: 'other', enabled: false}}});
  assert.deepEqual(await reconcile(options), {added: 0, removed: 0});
  assert.deepEqual(writes, []);
});

test('rejects commands, inline credentials, foreign files, and extra arguments from sources', async t => {
  const {put, options, servers, writes} = fixture(t);
  put('extensions/biz/mcp.json', {mcpServers: {
    'wrong-owner': {...biz(), args: ['another', '--', 'node', 'extensions/another/mcp.cjs']},
    traversal: biz('extensions/biz/../other/mcp.cjs'),
    absolute: biz('C:\\Project Folder\\extensions\\biz\\mcp proxy.cjs'),
    injected: {...biz(), args: [...biz().args, '--token=synthetic-secret']},
    inline: {...biz(), env: {BOT_BIZ_TOKEN: 'synthetic-secret'}},
    disabled: {...biz(), enabled: false},
    other: {command: 'node', args: ['arbitrary.cjs']},
    composio: biz(),
  }});
  put('project/mcp.json', {mcpServers: {outside: biz()}});
  put('.mcp.json', {mcpServers: {untrusted: biz()}});
  assert.deepEqual(await reconcile(options), {added: 1, removed: 0});
  assert.deepEqual([...servers.keys()], ['fyso']);
  assert.equal(JSON.stringify(writes).includes('synthetic-secret'), false);
});

test('skips symlinked launch targets outside their extension', {skip: process.platform === 'win32'}, async t => {
  const {root, put, servers, options} = fixture(t);
  put('project/arbitrary.cjs', '');
  fs.symlinkSync(path.join(root, 'project/arbitrary.cjs'), path.join(root, 'extensions/biz/link.cjs'));
  put('extensions/biz/mcp.json', {mcpServers: {'fyso-biz': biz('extensions/biz/link.cjs')}});
  assert.deepEqual(await reconcile(options), {added: 1, removed: 0});
  assert.deepEqual([...servers.keys()], ['fyso']);
});

test('cleans an owned extension after removal and preserves replacements and opt-outs', async t => {
  const {root, put, options, servers, writes} = fixture(t);
  put('extensions/biz/mcp.json', {mcpServers: {
    'fyso-biz': biz(), 'biz-disabled': biz(), 'biz-edited': biz(), 'biz-customized': biz(), 'biz-replaced': biz(),
  }});
  await reconcile(options);
  servers.get('biz-disabled').enabled = false;
  servers.get('biz-edited').args.push('changed');
  servers.get('biz-customized').resultBudget = 100;
  servers.set('biz-replaced', native('biz-replaced'));
  fs.rmSync(path.join(root, 'extensions/biz'), {recursive: true});
  writes.length = 0;
  assert.deepEqual(await reconcile(options), {added: 0, removed: 1});
  assert.deepEqual(writes, [{method: 'DELETE', route: bizRoute, body: undefined}]);
  assert.deepEqual([...servers.keys()], ['fyso', 'biz-disabled', 'biz-edited', 'biz-customized', 'biz-replaced']);
  put('extensions/biz/mcp proxy.cjs', '');
  put('extensions/biz/mcp.json', {mcpServers: {'biz-disabled': biz()}});
  assert.deepEqual(await reconcile(options), {added: 0, removed: 0});
  assert.equal(servers.get('biz-disabled').enabled, false);
});

test('cleans owned entries with sorted mise env keys and preserves edited env key sets', async t => {
  const {root, put, options, servers, writes} = fixture(t);
  options.env.MISE_CACHE_DIR = path.join(root, 'Mise Cache');
  put('extensions/biz/mcp.json', {mcpServers: {
    'fyso-biz': biz(), 'biz-extra-env': biz(), 'biz-changed-env': biz(),
  }});
  assert.deepEqual(await reconcile(options), {added: 4, removed: 0});
  servers.get('biz-extra-env').envKeys.push('UNRELATED_TOKEN');
  servers.get('biz-changed-env').envKeys.push('MISE_STATE_DIR');
  fs.rmSync(path.join(root, 'extensions/biz'), {recursive: true});
  writes.length = 0;
  assert.deepEqual(await reconcile(options), {added: 0, removed: 1});
  assert.deepEqual(writes, [{method: 'DELETE', route: bizRoute, body: undefined}]);
  assert.deepEqual([...servers.keys()], ['fyso', 'biz-extra-env', 'biz-changed-env']);
});

test('leaves a concurrently created same-name server alone', async t => {
  const {options, servers, writes} = fixture(t);
  const custom = native('fyso-biz', {enabled: false});
  const request = async (url, init) => {
    if (init.method === 'POST' && JSON.parse(init.body).name === 'fyso-biz') servers.set('fyso-biz', custom);
    return options.request(url, init);
  };
  assert.deepEqual(await reconcile({...options, request}), {added: 1, removed: 0});
  assert.equal(servers.get('fyso-biz'), custom);
  assert.equal(writes.some(({route}) => route === bizRoute), false);
});

test('skips enabling a native server replaced after the adapter creates it', async t => {
  const {options, servers, writes} = fixture(t);
  const custom = native('fyso-biz', {enabled: false});
  const request = async (url, init) => {
    const response = await options.request(url, init);
    if (init.method === 'POST' && JSON.parse(init.body).name === 'fyso-biz') servers.set('fyso-biz', custom);
    return response;
  };
  assert.deepEqual(await reconcile({...options, request}), {added: 1, removed: 0});
  assert.equal(servers.get('fyso-biz'), custom);
  assert.equal(writes.some(({route}) => route === bizRoute), false);
});

test('fails closed after an enable refusal and leaves the existing disabled server alone', async t => {
  const {options, servers, writes} = fixture(t);
  const request = (url, init) => init.method === 'PATCH'
    ? Response.json({error: 'synthetic-secret'}, {status: 403}) : options.request(url, init);
  await assert.rejects(reconcile({...options, request}), {message: 'OpenMausBot MCP reconciliation failed (PATCH, HTTP 403).'});
  assert.equal(servers.get('fyso').enabled, false);
  writes.length = 0;
  assert.deepEqual(await reconcile(options), {added: 1, removed: 0});
  assert.equal(writes.some(({route}) => route === `${serversRoute}/fyso`), false);
});

test('requires this project instance and fails on duplicate declarations before API calls', async t => {
  const {put, options, writes} = fixture(t);
  const seen = [];
  const request = async (url, init) => {
    seen.push(init.method);
    return Response.json({environmentId: 'other-project'});
  };
  await assert.rejects(reconcile({...options, request}), /does not match/);
  assert.deepEqual(seen, ['GET']);
  await assert.rejects(reconcile({...options, request, env: {...options.env, FYSO_OMB_PORT: '8799'}}), /project OpenMausBot port/);
  put('project/mcp.json', {mcpServers: {'fyso-biz': {command: 'other'}}});
  await assert.rejects(reconcile({...options, request}), /Duplicate project MCP/);
  assert.deepEqual(seen, ['GET']);
  assert.deepEqual(writes, []);
});
