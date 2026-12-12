const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const { test } = require('node:test');

const { pathToFileURL } = require('node:url');
const panel = new URL('../template/framework/panel/src/', pathToFileURL(__filename));
const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(panel.href) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const model = import(new URL('lib/connector-catalog.ts', panel)).finally(() => hook.deregister());
const declaration = (name, source, enabled = null) => ({ name, sources: enabled === null ? [source] : ['omb', source], enabled });
const projectRegistration = [`FYSO_PROJECT_MCP_${'A'.repeat(64)}`];
const permissions = { test: true, authorize: true, manage: true };

test('Fyso and Biz merge with their native registrations and expose only a permitted probe', async () => {
  const { mcpConnectors, mcpManagement } = await model;
  const rows = mcpConnectors({
    inventory: { servers: [
      declaration('fyso', 'framework/mcp.json', true),
      declaration('fyso-biz', 'extensions/biz/mcp.json', true),
      declaration('custom', 'project/omb-mcp.json', true),
      declaration('cwd-only', 'project/mcp.json'),
    ] },
    servers: [
      { name: 'fyso', enabled: true, envKeys: projectRegistration },
      { name: 'fyso-biz', enabled: true, envKeys: projectRegistration },
      { name: 'custom', enabled: true, type: 'http' },
    ],
    probes: { 'fyso-biz': { ok: true, tools: [{ name: 'read' }, { name: 'list' }] } },
  });
  assert.deepEqual(rows.map((row) => row.id), ['mcp:custom', 'mcp:cwd-only', 'mcp:fyso', 'mcp:fyso-biz']);
  for (const row of rows.filter((item) => item.name.startsWith('fyso'))) {
    assert.equal(row.projectManaged, true);
    assert.deepEqual(mcpManagement(row, permissions), { test: true, authorize: false, toggle: false, remove: false });
    assert.equal(mcpManagement(row, { ...permissions, test: false }).test, false);
  }
  assert.equal(rows.find((row) => row.name === 'fyso-biz').probe.tools.length, 2);
  assert.deepEqual(mcpManagement(rows[0], permissions), { test: true, authorize: true, toggle: true, remove: true });
  assert.equal(rows[1].connection.status, 'declaredUnavailable');
  assert.equal(mcpManagement(rows[1], permissions).test, false);
});

test('native inventory failures, name collisions and bot restrictions never confer availability', async () => {
  const { mcpConnectors, mcpManagement } = await model;
  const inventory = { servers: [declaration('fyso', 'framework/mcp.json', true)] };
  assert.equal(mcpConnectors({ inventory })[0].connection.status, 'unverified');
  const [collision] = mcpConnectors({ inventory, servers: [{ name: 'fyso', enabled: true }] });
  assert.equal(collision.connection.status, 'nameConflict');
  assert.equal(mcpManagement(collision, permissions).test, false);
  const [cwd] = mcpConnectors({ inventory, servers: [], projectTools: true });
  assert.equal(cwd.connection.available, false);
  assert.equal(cwd.capability.selectable, true, 'cwd tools retain an independent declarative selector');

  const rows = mcpConnectors({
    servers: [
      { name: 'disabled', enabled: false },
      { name: 'unauthorized', enabled: true, auth: 'needs-sign-in' },
      { name: 'failed', enabled: true },
      { name: 'restricted', enabled: true, bot: 'another-bot' },
    ],
    probes: { failed: { ok: false } },
    bot: { id: 'bot-one' },
  });
  assert.deepEqual(rows.map((row) => row.connection.status), ['disabled', 'unavailable', 'blocked', 'needsAuthorization']);
  assert.ok(rows.every((row) => !row.connection.available && !row.capability.selectable));
});

test('a manual probe cannot clear a cached agent startup failure', async () => {
  const { mcpConnectors } = await model;
  const input = { servers: [{name:'fyso',enabled:true,offFor:['one']}], probes:{fyso:{ok:true,tools:[]}} };
  assert.equal(mcpConnectors(input)[0].connection.status, 'startupFailed');
  assert.equal(mcpConnectors({...input,bot:{id:'one'}})[0].connection.available, false);
  assert.equal(mcpConnectors({...input,bot:{id:'two'}})[0].connection.available, true);
});

test('native selectors remain exact even when two connector labels are identical', async () => {
  const { mcpConnectors, appConnectors } = await model;
  const rows = mcpConnectors({
    servers: [
      { name: 'first', url: 'https://mcp.whop.com/mcp/', enabled: true },
      { name: 'second', url: 'https://mcp.whop.com/mcp', enabled: true },
    ],
    scope: { allow: ['native:*', 'mcp:first:get'], deny: ['mcp:second:*'] },
  });
  assert.deepEqual(rows.map((row) => [row.label, row.capability.selector, row.capability.access]), [
    ['Whop', 'mcp:first:*', 'some'], ['Whop', 'mcp:second:*', 'none'],
  ]);
  const [app] = appConnectors({ configured: true, source: 'api', cards: [{ slug: 'first', label: 'Whop' }] });
  assert.notEqual(app.id, rows[0].id);
});

test('one app provider retains exact accounts and independent native grants', async () => {
  const { appConnectors, hasNewAppAuthorization } = await model;
  const catalog = { configured: true, cards: [{ slug: 'biz', label: 'Biz' }, { slug: 'biz', label: 'Biz' }] };
  const accounts = { configured: true, inventoryComplete: false, services: {
    biz: { connected: true, accounts: [
      { id: 'first', alias: 'Work', status: 'ACTIVE' },
      { id: 'pending', alias: 'Other', status: 'INITIATED' },
    ] },
    uncatalogued: { connected: false, accounts: [{ id: 'expired', status: 'EXPIRED' }] },
  } };
  const rows = appConnectors(catalog, accounts, {
    composio: true, connectorScopes: { apps: { biz: 'read' } }, connectorTools: { biz: { tools: ['BIZ_READ'] } },
  });
  assert.deepEqual(rows.map((row) => row.slug), ['biz', 'uncatalogued']);
  const [app, expired] = rows;
  assert.equal(app.available, true);
  assert.deepEqual(app.connections.map((account) => [account.id, account.state]), [['first', 'accountActive'], ['pending', 'accountPending']]);
  assert.deepEqual(app.capability, { level: 'read', tools: ['BIZ_READ'], explicit: true });
  assert.equal(expired.status, 'needsAttention');
  assert.equal(hasNewAppAuthorization(app, ['first'], ''), false);
  assert.equal(hasNewAppAuthorization(app, [], 'Other'), false);
  assert.equal(hasNewAppAuthorization(app, [], 'work'), true);
});

test('partial Composio failures distinguish a missing provider, unreadable accounts and no setup', async () => {
  const { appConnectors } = await model;
  const catalog = { configured: true, cards: [{ slug: 'biz', label: 'Biz' }] };
  assert.equal(appConnectors(catalog)[0].status, 'unknownState');
  assert.equal(appConnectors(catalog, { configured: true, inventoryComplete: false, services: {} })[0].status, 'unknownState');
  assert.equal(appConnectors(catalog, { configured: false, credentialStore: 'unavailable', services: {} })[0].status, 'unknownState');
  assert.equal(appConnectors(catalog, { configured: false, services: {} })[0].status, 'needsSetup');
});

test('testing uses the native probe and rejects unconfirmed native responses', async (t) => {
  const { connectors } = await import(new URL('api/connectors.ts', panel));
  const responses = [
    { ok: true, tools: [{ name: 'list' }] },
    { ok: false, auth: 'required' },
    { ok: true },
    { saved: true, active: false },
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(responses.shift()));
  assert.deepEqual(await connectors.test('fyso-biz'), { ok: true, tools: [{ name: 'list' }] });
  assert.deepEqual(await connectors.test('fyso-biz'), { ok: false, auth: 'required' });
  await assert.rejects(connectors.test('fyso-biz'), /Invalid MCP test result/);
  await assert.rejects(connectors.enable('custom', true), /not confirmed/);
  const [[path, request]] = fetch.mock.calls.map((call) => call.arguments);
  assert.equal(path, 'api/omb/mcp/servers/fyso-biz/test');
  assert.equal(request.method, 'POST');
});

test('management and agent access resolve through the panel hash routes', async () => {
  const { href, parseHash } = await import(new URL('lib/router.ts', panel));
  assert.deepEqual(parseHash(href.apps), { name: 'apps' });
  assert.deepEqual(parseHash(href.connectors), { name: 'connectors' });
  assert.deepEqual(parseHash(href.botConnectors(1)), { name: 'bot', index: 1, tab: 'conectores' });
  assert.deepEqual(parseHash(href.connectorsForBot('exact-agent')), { name: 'connectors', botId: 'exact-agent' });
});
