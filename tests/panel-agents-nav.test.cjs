// The panel's "Agentes" menu section (#204): access gating, ordering, deep link and project OMB isolation.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const panel = path.join(__dirname, '../template/framework/panel/src');
const read = file => fs.readFileSync(path.join(panel, file), 'utf8');
const agents = () => import('../template/framework/panel/src/lib/agents.ts');
const router = () => import('../template/framework/panel/src/lib/router.ts');
const access = () => import('../template/framework/panel/src/lib/access.ts');

const bot = (id, name, live = {}) => ({id, name, color: 'blue', mascotBody: 'drop', ...live});

test('states follow the OMB live fields, as in the Herdr shell', async () => {
  const {agentState} = await agents();
  assert.equal(agentState(bot('a', 'A', {activity: 'waiting-on-you', busy: true})), 'blocked');
  assert.equal(agentState(bot('a', 'A', {busy: true})), 'working');
  assert.equal(agentState(bot('a', 'A', {waitingForTeammates: true})), 'waiting');
  assert.equal(agentState(bot('a', 'A')), 'idle');
});

test('every non-archived bot is listed, working or waiting first and then alphabetically', async () => {
  const {agentEntries} = await agents();
  const rows = agentEntries([
    bot('z', 'zeta'), bot('b', 'Beta'), bot('w', 'Writer', {busy: true}), bot('old', 'Archived', {archived: true}),
    bot('old2', 'Archived 2', {archivedAt: '2026-11-01T00:00:00Z'}), bot('q', 'Ask', {waitingForTeammates: true}),
    bot('n', 'Needs', {activity: 'waiting-on-you'}), bot('a', 'alpha'), {id: '', name: 'no id'}, {id: 'x'},
  ]);
  assert.deepEqual(rows.map(r => r.bot.id), ['q', 'n', 'w', 'a', 'b', 'z']);
  assert.deepEqual(agentEntries(undefined), []);
  assert.deepEqual(agentEntries(null), []);
});

test('access: without app:omb, denied or unparseable there are no agents; unmanaged (204) shows them', async () => {
  const {agentsAllowed} = await agents();
  const {routePage, canOpenPage} = await access();
  // 204 (unmanaged): usePanelAccess keeps capabilities null, the legacy default.
  assert.equal(agentsAllowed(null), true);
  assert.equal(agentsAllowed(new Set(['app:panel', 'app:omb'])), true);
  assert.equal(agentsAllowed(new Set(['app:panel', 'page:panel:bots'])), false, 'capabilities without app:omb');
  assert.equal(agentsAllowed(new Set(['app:omb'])), false, 'no panel access at all');
  // A denied or unparseable /api/panel-access answer becomes an empty set (fail closed).
  assert.equal(agentsAllowed(new Set()), false);
  for (const caps of [null, new Set(), new Set(['app:panel']), new Set(['app:omb']), new Set(['app:panel', 'app:omb', 'page:panel:bots'])]) {
    assert.equal(agentsAllowed(caps), canOpenPage(caps, 'app:omb'), 'the menu uses the panel\'s own page rule');
  }
  // The route uses the same permission, so a direct #/agents/<id> renders "no access".
  assert.equal(routePage({name: 'agent', id: 'x'}), 'app:omb');
  assert.equal(canOpenPage(new Set(['app:panel', 'page:panel:bots']), routePage({name: 'agent', id: 'x'})), false);
  const access_ = read('lib/access.ts');
  assert.match(access_, /response\.status === 204\) \{\s*next = legacy;/, '204 keeps the legacy (unrestricted) default');
  assert.match(access_, /let next = denied;/, 'anything not understood is a denial');
});

test('the menu, the mobile overflow and the route are all gated on the same permission', () => {
  const layout = read('components/Layout.tsx');
  assert.match(layout, /\{visible\("app:omb"\) && <AgentNavSection /);
  assert.match(layout, /<MoreMenu \{\.\.\.props\} agents=\{props\.visible\("app:omb"\)\} \/>/);
  assert.match(layout, /\{props\.agents && <AgentMenuList /);
  const app = read('App.tsx');
  assert.match(app, /if \(!visible\(routePage\(route\)\)\) \{/, 'the route is replaced by "no access" without permission');
});

test('an agent has a deep link that a reload parses back to the same agent', async () => {
  const {href, parseHash} = await router();
  for (const id of ['chief', 'f0e1d2c3-0000-4000-8000-000000000000', 'name with/slash']) {
    assert.deepEqual(parseHash(href.agent(id)), {name: 'agent', id});
  }
  assert.deepEqual(parseHash('#/agents/%E0%A4%A'), {name: 'bots'}, 'a malformed id falls back to the list');
  assert.deepEqual(parseHash('#/agents'), {name: 'setup'});
});

test('the conversation embed uses the project OMB from its configuration, never a desktop OMB port', async () => {
  const {agentFrameUrl, DESKTOP_OMB_PORTS} = await agents();
  assert.equal(agentFrameUrl('http://omb.localhost:8430', 'ana'), 'http://omb.localhost:8430/_fyso/open-agent.html?bot=ana');
  assert.equal(agentFrameUrl('https://omb.acme.example', 'a&b'), 'https://omb.acme.example/_fyso/open-agent.html?bot=a%26b');
  assert.deepEqual([...DESKTOP_OMB_PORTS], ['8799', '18799', '28799']);
  for (const port of DESKTOP_OMB_PORTS) {
    assert.equal(agentFrameUrl(`http://127.0.0.1:${port}`, 'ana'), null);
    assert.equal(agentFrameUrl(`http://localhost:${port}/`, 'ana'), null);
  }
  for (const bad of [undefined, null, '', 'not a url', 'javascript:alert(1)', 'http://user:pw@omb.localhost:8430']) {
    assert.equal(agentFrameUrl(bad, 'ana'), null);
  }
  const frame = read('screens/AgentFrame.tsx');
  assert.match(frame, /item\.id === "omb" && item\.enabled && item\.embed/, 'the frame is the configured omb app (apps.json)');
  assert.match(frame, /agentFrameUrl\(app\?\.url, id\)/);
  const omb = fs.readFileSync(path.join(__dirname, '../template/framework/apps/omb.yaml'), 'utf8');
  assert.match(omb, /^embed: true$/m);
});

test('agent data comes only through the gateway: no new fetch, OMB port or Dagu access', () => {
  for (const file of ['lib/agents.ts', 'components/AgentNav.tsx', 'screens/AgentFrame.tsx']) {
    const source = read(file);
    assert.doesNotMatch(source, /\bfetch\(|XMLHttpRequest|WebSocket|EventSource/, `${file} makes no requests of its own`);
    assert.doesNotMatch(source, /localhost:\d|127\.0\.0\.1:\d|\/api\/dagu/, file);
  }
  // The roster (and its live state) is the gateway's exact read-only route, re-read by the store.
  assert.match(read('api/http.ts'), /getRuntimeBots: async \(\) => \(await json<[^>]+>\("\/api\/omb\/bots"\)\)\.bots/);
  assert.match(read('store.tsx'), /setInterval\(onFocus, 5000\)/, 'status changes show without a manual reload');
  const caddy = fs.readFileSync(path.join(__dirname, '../template/Caddyfile'), 'utf8');
  assert.match(caddy, /handle \/api\/omb\/bots \{\s*@rosterRead method GET[\s\S]*?rewrite \* \/api\/bots\?messages=0/);
});

test('one page at most opens beside the conversation: the choice wins, else the first page on a wide screen', async () => {
  const {openBeside, toggleBeside} = await import('../template/framework/panel/src/lib/besidePages.ts');
  let saved = {};
  const keys = ['alpha', 'beta'], choice = key => saved[key] ?? null;
  const click = (key, wide) => Object.assign(saved, toggleBeside(keys, key, openBeside(keys, choice, wide)));
  assert.equal(openBeside([], choice, true), undefined);
  assert.equal(openBeside(keys, choice, true), 'alpha');
  assert.equal(openBeside(keys, choice, true, 'beta'), 'beta', 'a page that appears later does not replace the one in use');
  assert.equal(openBeside(keys, choice, false), undefined, 'closed by default on a narrow screen');
  click('beta', true);
  assert.equal(openBeside(keys, choice, true), 'beta');
  click('beta', true);
  assert.equal(openBeside(keys, choice, true), undefined, 'closing one never opens another');
  saved = {};
  click('alpha', true);
  assert.equal(openBeside(keys, choice, true), undefined, 'closing the default is remembered');
  saved = {};
  click('alpha', false);
  assert.equal(openBeside(keys, choice, false), 'alpha', 'opening on a narrow screen is remembered');
  assert.equal(openBeside(['beta'], choice, true), undefined, 'a page that is no longer shown does not come back');
});

test('no browser terminal ships until ADR 0009 decides T1-T4', () => {
  const sources = fs.readdirSync(panel, {recursive: true}).filter(f => /\.(tsx?|json)$/.test(f)).map(f => read(f)).join('\n');
  assert.doesNotMatch(sources, /Abrir terminal|Open terminal|framework:terminal/);
  const adr = fs.readFileSync(path.join(__dirname, '../docs/adr/0009-panel-harness-terminal.md'), 'utf8');
  for (const item of ['T1', 'T2', 'T3', 'T4']) assert.match(adr, new RegExp(`\\*\\*${item}\\b`));
  assert.match(adr, /^Status: proposed/m);
});

test('both languages have the agents copy', () => {
  const keys = (o, p = '') => Object.entries(o).flatMap(([k, v]) => v && typeof v === 'object' ? keys(v, `${p}${k}.`) : [`${p}${k}`]);
  const locale = lang => JSON.parse(read(`locales/${lang}.json`)).agents;
  assert.deepEqual(keys(locale('es')).sort(), keys(locale('en')).sort());
  assert.equal(locale('es').section, 'Agentes');
  for (const state of ['blocked', 'working', 'waiting', 'idle']) assert.ok(locale('es').state[state] && locale('en').state[state], state);
});
