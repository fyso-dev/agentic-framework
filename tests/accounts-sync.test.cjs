// Account routing for OpenMausBot bots (accounts-sync.cjs) and account environments (account-env.cjs).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const {routing, reconcile, planLines, sync, watch} = require('../template/framework/scripts/accounts-sync.cjs');
const {materialize, forget} = require('../template/framework/scripts/account-env.cjs');

const acct = (id, engine, priority, extra = {}) => ({id, engine, kind: 'subscription', origin: 'local', priority, cap: {}, credential: {type: 'login'}, ...extra});
const DEFAULTS = [
  {id: 'claude-default', engine: 'claude', kind: 'subscription', origin: 'default', priority: 0, cap: {}, credential: {type: 'login', dir: null}},
  {id: 'codex-default', engine: 'codex', kind: 'subscription', origin: 'default', priority: 0, cap: {}, credential: {type: 'login', dir: null}},
];
const sorted = list => [...list].sort((a, b) => a.priority - b.priority);
const pool = (map, extra = {}) => {
  const instanceOf = {'claude-default': 'claude', 'codex-default': 'codex'}, accountOf = {}, engineOf = {claude: 'claude', codex: 'codex'};
  for (const [id, [inst, engine]] of Object.entries(map)) { instanceOf[id] = inst; accountOf[inst] = id; engineOf[inst] = engine; }
  for (const [inst, [id, engine]] of Object.entries(extra)) { accountOf[inst] = id; engineOf[inst] = engine; }
  return {instanceOf, accountOf, engineOf};
};
const bot = (name, instanceId, model, fallback) => ({id: `b-${name.toLowerCase()}`, name, modelSelection: {instanceId, model}, ...(fallback ? {fallback} : {})});
const overCap = id => ({[id]: {fiveHour: {usedPercent: 100, resetsAt: null}, signedIn: true, held: true}});

const ACCOUNTS = sorted([...DEFAULTS.map(a => ({...a, priority: 50})), acct('claude-main', 'claude', 10), acct('claude-team', 'claude', 20)]);
const POOL = pool({'claude-main': ['claude-aaa', 'claude'], 'claude-team': ['claude-bbb', 'claude']});

test('a claude bot gets the first eligible account as primary and the rest of the pool as fallback, same model', () => {
  const {changes} = routing([bot('Helper', 'claude', 'claude-sonnet-5')], ACCOUNTS, {usage: {}}, POOL);
  assert.equal(changes.length, 1);
  const c = changes[0];
  assert.equal(c.bot, 'Helper');
  assert.deepEqual(c.primary, {instanceId: 'claude-aaa', model: 'claude-sonnet-5'});
  assert.deepEqual(c.fallback, [{instanceId: 'claude-bbb', model: 'claude-sonnet-5'}, {instanceId: 'claude', model: 'claude-sonnet-5'}]);
  assert.deepEqual(c.dropped, []);
});

test('an account over its cap leaves the chain; the next one becomes primary', () => {
  const {changes} = routing([bot('Helper', 'claude', 'm')], ACCOUNTS, {usage: overCap('claude-main')}, POOL);
  assert.equal(changes[0].primary.instanceId, 'claude-bbb');
  assert.deepEqual(changes[0].fallback.map(f => f.instanceId), ['claude']);
});

test('codex bots are untouched by claude accounts; bots on other engines are left alone', () => {
  const bots = [bot('Coder', 'codex', 'gpt-6'), bot('Grokker', 'grok', 'grok-4')];
  assert.deepEqual(routing(bots, ACCOUNTS, {usage: {}}, POOL).changes, []);
});

test('Review Focus 4: foreign fallback entries are kept after the pool, total at most 5, overflow listed as dropped', () => {
  const accounts = sorted([...ACCOUNTS, acct('claude-c', 'claude', 30), acct('claude-d', 'claude', 40)]);
  const p = pool({'claude-main': ['claude-aaa', 'claude'], 'claude-team': ['claude-bbb', 'claude'], 'claude-c': ['claude-ccc', 'claude'], 'claude-d': ['claude-ddd', 'claude']});
  const foreign = [{instanceId: 'grok', model: 'grok-4'}, {instanceId: 'openrouter', model: 'x/y'}];
  const {changes} = routing([bot('Helper', 'claude', 'm', foreign)], accounts, {usage: {}}, p);
  const c = changes[0];
  assert.equal(c.primary.instanceId, 'claude-aaa');
  assert.deepEqual(c.fallback.map(f => f.instanceId), ['claude-bbb', 'claude-ccc', 'claude-ddd', 'claude', 'grok']);
  assert.deepEqual(c.dropped, [{instanceId: 'openrouter', model: 'x/y'}]);
  assert.ok(planLines({changes}).some(l => l.includes('openrouter/x/y')), 'the plan names the dropped entry');
});

test('the plan shows a hand-set fallback on another engine as instance/model, not as that engine\'s default account', () => {
  const {changes} = routing([bot('Helper', 'claude', 'm', [{instanceId: 'codex', model: 'gpt-5.5'}, {instanceId: 'claude', model: 'other'}])], ACCOUNTS, {usage: {}}, POOL);
  assert.deepEqual(planLines({changes}, POOL),
    ['bot "Helper": claude-default -> claude-main (m); fallback: claude-team, claude-default, codex/gpt-5.5, claude/other']);
});

test('Review Focus 2: a withdrawn Biz account disappears from primary and fallback; no orphan acct primary', () => {
  const biz = {id: 'org-claude', engine: 'claude', kind: 'subscription', origin: 'biz', priority: 100.001, cap: {}, credential: {type: 'secret', name: 'ACCOUNT_SHARED_ORG'}};
  const withBiz = pool({'org-claude': ['claude-biz', 'claude']});
  const before = sorted([...DEFAULTS.map(a => ({...a, priority: 200})), biz]);
  const first = routing([bot('Helper', 'claude', 'm')], before, {usage: {}}, withBiz).changes[0];
  assert.equal(first.primary.instanceId, 'claude-biz');
  // Freeze: the account is gone from load(); its instance is still known (map / OMB list).
  const after = sorted(DEFAULTS);
  const withdrawn = pool({}, {'claude-biz': ['org-claude', 'claude']});
  const running = bot('Helper', 'claude-biz', 'm', [{instanceId: 'claude', model: 'm'}, {instanceId: 'grok', model: 'g'}]);
  const c = routing([running], after, {usage: {}}, withdrawn).changes[0];
  assert.deepEqual(c.primary, {instanceId: 'claude', model: 'm'});
  assert.deepEqual(c.fallback, [{instanceId: 'grok', model: 'g'}]);
});

test('unchanged input gives no changes (idempotent)', () => {
  const once = routing([bot('Helper', 'claude', 'm', [{instanceId: 'grok', model: 'g'}])], ACCOUNTS, {usage: {}}, POOL).changes[0];
  const applied = {...bot('Helper', 'claude', 'm'), modelSelection: {instanceId: once.primary.instanceId, model: 'm'}, fallback: once.fallback};
  assert.deepEqual(routing([applied], ACCOUNTS, {usage: {}}, POOL).changes, []);
});

test('managed and Chief bots are routed too, but the patch carries only modelSelection and fallback', () => {
  const chief = {...bot('Chief', 'claude', 'm'), chiefOfStaff: true, managed: true, soul: 'x', modelSelection: {instanceId: 'claude', model: 'm', effort: 'high'}};
  const c = routing([chief], ACCOUNTS, {usage: {}}, POOL).changes[0];
  assert.deepEqual(Object.keys(c.body).sort(), ['fallback', 'modelSelection']);
  assert.deepEqual(c.body.modelSelection, {instanceId: 'claude-aaa', model: 'm', effort: 'high'});
});

test('only the changed field is patched: same primary, new fallback', () => {
  const b = bot('Helper', 'claude-aaa', 'm');
  const c = routing([b], ACCOUNTS, {usage: {}}, POOL).changes[0];
  assert.deepEqual(Object.keys(c.body), ['fallback']);
});

test('a hand-set fallback on another engine default instance is foreign and kept', () => {
  const b = bot('Helper', 'claude', 'm', [{instanceId: 'codex', model: 'gpt-6'}]);
  const c = routing([b], ACCOUNTS, {usage: {}}, POOL).changes[0];
  assert.deepEqual(c.fallback.at(-1), {instanceId: 'codex', model: 'gpt-6'});
});

test('every account over its cap: the bot still gets a primary (earliest reset)', () => {
  const usage = {...overCap('claude-main'), ...overCap('claude-team'), ...overCap('claude-default')};
  usage['claude-team'].fiveHour.resetsAt = '2026-12-10T10:00:00Z';
  const c = routing([bot('Helper', 'claude', 'm')], ACCOUNTS, {usage}, POOL).changes[0];
  assert.equal(c.primary.instanceId, 'claude-bbb');
});

test('reconcile: map entries are kept, lost ones rebuilt by displayName, the rest created; codex API keys skipped', () => {
  const accounts = sorted([...DEFAULTS, acct('claude-main', 'claude', 10), acct('claude-team', 'claude', 20),
    acct('codex-main', 'codex', 10), acct('codex-key', 'codex', 30, {kind: 'api', cap: {monthlyUsd: 5}, credential: {type: 'secret', name: 'K'}})]);
  const instances = [
    {instanceId: 'claude', displayName: 'Claude', driverKind: 'claudeAgent'},
    {instanceId: 'codex', displayName: 'Codex', driverKind: 'codex'},
    {instanceId: 'claude-aaa', displayName: 'acct-claude-main', driverKind: 'claudeAgent'},
    {instanceId: 'claude-old', displayName: 'acct-org-gone', driverKind: 'claudeAgent'},
  ];
  const r = reconcile(accounts, {'claude-team': 'claude-vanished'}, instances);
  assert.deepEqual(r.map, {'claude-main': 'claude-aaa', 'org-gone': 'claude-old'});
  assert.deepEqual(r.create.map(a => a.id).sort(), ['claude-team', 'codex-main']);
  assert.deepEqual(r.skip.map(s => s.account.id), ['codex-key']);
  assert.deepEqual(r.withdrawn, [{id: 'org-gone', instanceId: 'claude-old'}]);
  assert.equal(r.pool.engineOf['claude-old'], 'claude');
  assert.equal(r.pool.instanceOf['claude-default'], 'claude');
});

// ---- account-env ----

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'acct-env-')); }
const mode = f => fs.statSync(f).mode & 0o777;

test('materialize: a Claude token account gets a 0600 credential and a 0700 wrapper that reads it', () => {
  const dataDir = tmp();
  const a = acct('claude-team', 'claude', 20, {credential: {type: 'secret', name: 'TEAM_TOKEN'}});
  const r = materialize(a, {dataDir, secrets: {get: () => 'sk-ant-oat-SECRET\n'}, cli: '/usr/bin/true'});
  assert.equal(r.dir, path.join(dataDir, 'accounts', 'claude-team'));
  assert.equal(mode(r.dir), 0o700);
  assert.equal(fs.readFileSync(path.join(r.dir, 'credential'), 'utf8'), 'sk-ant-oat-SECRET');
  assert.equal(mode(path.join(r.dir, 'credential')), 0o600);
  assert.equal(mode(r.bin), 0o700);
  const script = fs.readFileSync(r.bin, 'utf8');
  assert.doesNotMatch(script, /SECRET/);
  assert.match(script, /CLAUDE_CODE_OAUTH_TOKEN=\$\(cat /);
  assert.deepEqual(r.env, {CLAUDE_CONFIG_DIR: r.dir, CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat-SECRET'});
  // The wrapper really runs the CLI with the account's environment.
  const probe = path.join(dataDir, 'probe.sh');
  fs.writeFileSync(probe, '#!/bin/sh\nprintf "%s|%s" "$CLAUDE_CONFIG_DIR" "$CLAUDE_CODE_OAUTH_TOKEN"\n', {mode: 0o700});
  const r2 = materialize(a, {dataDir, secrets: {get: () => 'sk-ant-oat-SECRET'}, cli: probe});
  const out = require('node:child_process').execFileSync(r2.bin, {encoding: 'utf8', env: {PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: 'other'}});
  assert.equal(out, `${r.dir}|sk-ant-oat-SECRET`);
});

test('materialize: Claude API key, Codex API key (auth.json), Codex login, Biz JSON secret, default', () => {
  const dataDir = tmp();
  const api = materialize(acct('c-api', 'claude', 1, {kind: 'api', credential: {type: 'secret', name: 'K'}}), {dataDir, secrets: {get: () => 'sk-ant-api'}});
  assert.equal(api.env.ANTHROPIC_API_KEY, 'sk-ant-api');
  assert.equal(api.bin, undefined);
  const cx = materialize(acct('x-api', 'codex', 1, {kind: 'api', credential: {type: 'secret', name: 'K'}}), {dataDir, secrets: {get: () => 'sk-openai'}, cli: '/usr/bin/true'});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cx.dir, 'auth.json'), 'utf8')), {auth_mode: 'apikey', OPENAI_API_KEY: 'sk-openai'});
  assert.equal(mode(path.join(cx.dir, 'auth.json')), 0o600);
  assert.deepEqual(cx.env, {CODEX_HOME: cx.dir});
  assert.match(fs.readFileSync(cx.bin, 'utf8'), /CODEX_HOME=/);
  const login = materialize(acct('x-login', 'codex', 1), {dataDir});
  assert.deepEqual(login.env, {CODEX_HOME: login.dir});
  assert.equal(fs.existsSync(path.join(login.dir, 'auth.json')), false);
  const biz = {id: 'org-x', engine: 'claude', kind: 'subscription', origin: 'biz', priority: 100, cap: {}, credential: {type: 'secret', name: 'ACCOUNT_SHARED_X'}};
  const b = materialize(biz, {dataDir, secrets: {get: () => JSON.stringify({id: 'org-x', credential: 'sk-ant-oat-BIZ'})}});
  assert.equal(b.env.CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat-BIZ');
  assert.deepEqual(materialize(DEFAULTS[0], {dataDir}), {dir: null, env: {}});
});

test('materialize never puts a secret in its error; forget removes only secret directories', () => {
  const dataDir = tmp();
  const a = acct('c-team', 'claude', 1, {credential: {type: 'secret', name: 'TEAM'}});
  assert.throws(() => materialize(a, {dataDir, secrets: {get: () => { throw new Error('sops: sk-LEAK'); }}}), e => /c-team.*TEAM/.test(e.message) && !/LEAK/.test(e.message));
  const biz = {...a, origin: 'biz'};
  assert.throws(() => materialize(biz, {dataDir, secrets: {get: () => 'sk-LEAK not json'}}), e => !/LEAK/.test(e.message));
  materialize(a, {dataDir, secrets: {get: () => 'tok'}});
  materialize(acct('c-login', 'claude', 1), {dataDir});
  assert.equal(forget(dataDir, 'c-team'), true);
  assert.equal(fs.existsSync(path.join(dataDir, 'accounts', 'c-team')), false);
  assert.equal(forget(dataDir, 'c-login'), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'accounts', 'c-login')), true);
});

// ---- sync against a fake OpenMausBot ----

function fakeOmb({bots, busy = new Set(), plan = {providers: []}, busyCreate = 0}) {
  const ctl = {down: false, instancesBudget: Infinity, busyCreate};
  const instances = [
    {instanceId: 'claude', displayName: 'Claude', driverKind: 'claudeAgent'},
    {instanceId: 'codex', displayName: 'Codex', driverKind: 'codex'},
    {instanceId: 'grok', displayName: 'Grok', driverKind: 'grokAgent'},
  ];
  const calls = [];
  let n = 0;
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const json = (status, value) => { res.writeHead(status, {'content-type': 'application/json'}); res.end(JSON.stringify(value)); };
      const data = body ? JSON.parse(body) : undefined;
      const url = new URL(req.url, 'http://x');
      calls.push({method: req.method, path: url.pathname, body: data});
      if (req.method === 'GET' && url.pathname === '/api/instances') return ctl.instancesBudget-- <= 0 ? json(503, {error: 'blip'}) : json(200, {instances});
      if (req.method === 'GET' && url.pathname === '/api/bots') return json(200, {bots});
      if (req.method === 'GET' && url.pathname === '/api/plan-usage') { if (ctl.down) return json(503, {error: 'down'}); return json(200, plan); }
      if (req.method === 'POST' && ctl.busyCreate > 0) { ctl.busyCreate--; return json(409, {error: 'busy'}); }
      if (req.method === 'POST' && url.pathname === '/api/instances/claude-accounts') {
        const id = `claude-${++n}`;
        instances.push({instanceId: id, displayName: data.displayName, driverKind: 'claudeAgent', configDir: data.configDir});
        return json(201, {instanceId: id, instances});
      }
      if (req.method === 'POST' && url.pathname === '/api/instances/chatgpt-accounts') {
        const id = `chatgpt-${++n}`;
        instances.push({instanceId: id, displayName: data.displayName, driverKind: 'codex'});
        return json(201, {instanceId: id, instances});
      }
      let m = /^\/api\/instances\/([\w.-]+)$/.exec(url.pathname);
      if (m && req.method === 'PATCH') { instances.find(i => i.instanceId === m[1]).cli = data.cli; return json(200, {instances}); }
      if (m && req.method === 'DELETE') {
        if (bots.some(b => b.modelSelection.instanceId === m[1] || (b.fallback || []).some(f => f.instanceId === m[1]))) return json(409, {error: 'in use'});
        instances.splice(instances.findIndex(i => i.instanceId === m[1]), 1);
        return json(200, {instances});
      }
      m = /^\/api\/bots\/([\w-]+)$/.exec(url.pathname);
      if (m && req.method === 'PATCH') {
        if (busy.has(m[1])) return json(409, {error: 'A bot is working right now'});
        const b = bots.find(x => x.id === m[1]);
        if (data.modelSelection) b.modelSelection = data.modelSelection;
        if (data.fallback) b.fallback = data.fallback;
        return json(200, {bot: b});
      }
      json(404, {error: 'not found'});
    });
  });
  return {srv, calls, instances, plan, ctl, listen: () => new Promise(r => srv.listen(0, '127.0.0.1', () => r(srv.address().port)))};
}

const YAML = `version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: codex-default, engine: codex, kind: subscription, priority: 50, credential: login}
  - {id: claude-main, engine: claude, kind: subscription, priority: 10, credential: login}
  - {id: claude-team, engine: claude, kind: subscription, priority: 20, credential: {secret: TEAM_TOKEN}}
  - {id: codex-main, engine: codex, kind: subscription, priority: 10, credential: login}
`;
function projectRoot(text = YAML) {
  const root = tmp();
  if (text) { fs.mkdirSync(path.join(root, 'project')); fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), text); }
  return root;
}
const SECRETS = {get: n => (n === 'TEAM_TOKEN' ? 'sk-ant-oat-TOPSECRET' : undefined), names: () => ['TEAM_TOKEN']};

test('sync: plan writes nothing; apply creates instances, sets the wrapper, routes bots; second apply is a no-op', async () => {
  const bots = [bot('Helper', 'claude', 'claude-sonnet-5', [{instanceId: 'grok', model: 'grok-4'}]), bot('Coder', 'codex', 'gpt-6'), bot('Other', 'grok', 'grok-4')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  const opts = {root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true', codex: '/usr/bin/true'}};
  try {
    const plan = await sync({...opts, mode: 'plan'});
    assert.ok(plan.lines.some(l => /create instance acct-claude-main/.test(l)), plan.lines.join('\n'));
    assert.ok(plan.lines.some(l => /bot "Helper"/.test(l)));
    assert.equal(omb.calls.filter(c => c.method !== 'GET').length, 0);
    assert.equal(fs.existsSync(dataDir), false);

    const out = await sync({...opts, mode: 'apply'});
    assert.deepEqual(out.errors, []);
    const created = omb.calls.filter(c => c.method === 'POST');
    assert.deepEqual(created.map(c => [c.path, c.body.displayName]), [
      ['/api/instances/claude-accounts', 'acct-claude-main'], ['/api/instances/chatgpt-accounts', 'acct-codex-main'], ['/api/instances/claude-accounts', 'acct-claude-team']]);
    assert.equal(created[0].body.configDir, path.join(dataDir, 'accounts', 'claude-main'));
    const map = JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'instances.json'), 'utf8'));
    assert.deepEqual(map, {'claude-main': 'claude-1', 'codex-main': 'chatgpt-2', 'claude-team': 'claude-3'});
    assert.equal(mode(path.join(dataDir, 'accounts', 'instances.json')), 0o600);
    const team = omb.instances.find(i => i.instanceId === 'claude-3');
    assert.equal(team.cli, path.join(dataDir, 'accounts', 'claude-team', 'bin', 'claude'));
    assert.equal(omb.instances.find(i => i.instanceId === 'claude-1').cli, undefined, 'a login account needs no wrapper');
    assert.deepEqual(bots[0].modelSelection, {instanceId: 'claude-1', model: 'claude-sonnet-5'});
    assert.deepEqual(bots[0].fallback.map(f => f.instanceId), ['claude-3', 'claude', 'grok']);
    assert.deepEqual(bots[1].modelSelection, {instanceId: 'chatgpt-2', model: 'gpt-6'});
    assert.deepEqual(bots[2].modelSelection, {instanceId: 'grok', model: 'grok-4'});
    const printed = JSON.stringify(out) + JSON.stringify(omb.calls);
    assert.doesNotMatch(printed, /TOPSECRET/);
    assert.ok(fs.existsSync(path.join(dataDir, 'accounts', 'state.json')));

    const before = omb.calls.length;
    const again = await sync({...opts, mode: 'apply'});
    assert.deepEqual(omb.calls.slice(before).filter(c => c.method !== 'GET'), []);
    assert.deepEqual(again.lines, ['accounts: no changes']);

    // A lost map is rebuilt from the instance names, never duplicated.
    fs.rmSync(path.join(dataDir, 'accounts', 'instances.json'));
    const mark = omb.calls.length;
    await sync({...opts, mode: 'apply'});
    assert.deepEqual(omb.calls.slice(mark).filter(c => c.method === 'POST'), []);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'instances.json'), 'utf8')), map);
  } finally { omb.srv.close(); }
});

test('sync: a busy bot (409) is reported pending and left for the next run', async () => {
  const bots = [bot('Helper', 'claude', 'm'), bot('Busy', 'claude', 'm')];
  const omb = fakeOmb({bots, busy: new Set(['b-busy'])});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  try {
    const out = await sync({root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true'}, mode: 'apply'});
    assert.deepEqual(out.errors, []);
    assert.ok(out.lines.some(l => /bot "Busy".*pending \(busy\)/.test(l)), out.lines.join('\n'));
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    assert.equal(bots[1].modelSelection.instanceId, 'claude');
  } finally { omb.srv.close(); }
});

test('sync: a withdrawn secret account moves its bots, then its instance and credential directory go', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const only = `version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: claude-team, engine: claude, kind: subscription, priority: 20, credential: {secret: TEAM_TOKEN}}
`;
  const root = projectRoot(only), dataDir = path.join(root, '.data');
  const opts = {root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true'}, mode: 'apply'};
  try {
    await sync(opts);
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), 'version: 1\naccounts: []\n');
    const out = await sync(opts);
    assert.deepEqual(bots[0].modelSelection, {instanceId: 'claude', model: 'm'});
    assert.deepEqual(bots[0].fallback, []);
    assert.ok(out.lines.some(l => /removed instance acct-claude-team/.test(l)), out.lines.join('\n'));
    assert.equal(omb.instances.some(i => i.instanceId === 'claude-1'), false);
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', 'claude-team')), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'instances.json'), 'utf8')), {});
  } finally { omb.srv.close(); }
});

test('sync: no accounts.yaml is a silent no-op that never calls OpenMausBot', async () => {
  const root = projectRoot(null);
  const out = await sync({root, dataDir: path.join(root, '.data'), port: 1, mode: 'apply'});
  assert.equal(out.noop, true);
  assert.deepEqual(out.errors, []);
});

test('sync: an instance OpenMausBot reports as not signed in is skipped even when plan usage omits it', async () => {
  const bots = [bot('Coder', 'codex', 'gpt-6')];
  const omb = fakeOmb({bots});
  omb.instances.push({instanceId: 'chatgpt-x', displayName: 'acct-codex-main', driverKind: 'codex', snapshot: {state: 'available', authenticated: false}});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  try {
    const out = await sync({root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true'}, mode: 'apply'});
    assert.deepEqual(out.errors, []);
    assert.equal(bots[0].modelSelection.instanceId, 'codex');
    const state = JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'state.json'), 'utf8'));
    assert.equal(state.usage['codex-main'].signedIn, false);
    assert.deepEqual(state.order.codex, ['codex-default']);
  } finally { omb.srv.close(); }
});

test('sync: a second apply while one runs is skipped (lock)', async () => {
  const root = projectRoot(), dataDir = path.join(root, '.data');
  fs.mkdirSync(path.join(dataDir, 'accounts'), {recursive: true});
  fs.writeFileSync(path.join(dataDir, 'accounts', 'sync.lock'), '1');
  const out = await sync({root, dataDir, port: 1, mode: 'apply'});
  assert.deepEqual(out.lines, ['accounts: another sync is running; skipped']);
  assert.ok(fs.existsSync(path.join(dataDir, 'accounts', 'sync.lock')), 'the other run keeps its lock');
});

test('sopsSecrets lists names without decrypting; no file means no secrets; a broken file throws', () => {
  const {sopsSecrets} = require('../template/framework/scripts/accounts-sync.cjs');
  const root = tmp();
  assert.deepEqual(sopsSecrets(root).names(), []);
  assert.equal(sopsSecrets(root).get('X'), undefined);
  fs.writeFileSync(path.join(root, 'secrets.enc.yaml'), 'TEAM_TOKEN: ENC[AES256_GCM,data:abc]\nACCOUNT_SHARED_A: ENC[x]\nsops:\n  version: 3\n');
  assert.deepEqual(sopsSecrets(root).names(), ['TEAM_TOKEN', 'ACCOUNT_SHARED_A']);
  assert.equal(sopsSecrets(root).get('bad name"]'), undefined);
  fs.writeFileSync(path.join(root, 'secrets.enc.yaml'), 'a: [unclosed\n');
  assert.throws(() => sopsSecrets(root).names());
});

// ---- fix round 1 ----

test('a hand-set fallback on the engine own instance with another model is kept; same model is pool-owned', () => {
  const b = bot('Helper', 'claude', 'opus', [{instanceId: 'claude', model: 'haiku'}, {instanceId: 'claude', model: 'opus'}]);
  const c = routing([b], ACCOUNTS, {usage: {}}, POOL).changes[0];
  assert.deepEqual(c.fallback, [{instanceId: 'claude-bbb', model: 'opus'}, {instanceId: 'claude', model: 'opus'}, {instanceId: 'claude', model: 'haiku'}]);
});

test('an engine with no acct instance is not pooled: its bots and fallbacks are left alone', () => {
  const b = bot('Coder', 'codex', 'gpt-6', [{instanceId: 'codex', model: 'gpt-6'}]);
  assert.deepEqual(routing([b], ACCOUNTS, {usage: {}}, POOL).changes, []);
  assert.deepEqual(routing([bot('Helper', 'claude', 'm', [{instanceId: 'claude', model: 'x'}])], sorted(DEFAULTS), {usage: {}}).changes, []);
});

test('no eligible account with an instance: a bot on a withdrawn instance moves to the engine own instance', () => {
  const p = pool({'claude-main': ['claude-aaa', 'claude']}, {'claude-gone': ['org-gone', 'claude']});
  const accounts = sorted([{...DEFAULTS[0], priority: 50}, DEFAULTS[1], acct('claude-main', 'claude', 10), acct('claude-new', 'claude', 5)]);
  // claude-new has no instance yet; claude-main and the default are signed out.
  const usage = {'claude-main': {signedIn: false}, 'claude-default': {signedIn: false}};
  const c = routing([bot('Helper', 'claude-gone', 'm')], accounts, {usage}, p).changes[0];
  assert.equal(c.primary.instanceId, 'claude');
});

test('sync: withdrawn instances are kept while any bot could not be moved (busy)', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const busy = new Set();
  const omb = fakeOmb({bots, busy});
  const port = await omb.listen();
  const only = `version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: claude-team, engine: claude, kind: subscription, priority: 20, credential: {secret: TEAM_TOKEN}}
`;
  const root = projectRoot(only), dataDir = path.join(root, '.data');
  const opts = {root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true'}, mode: 'apply'};
  try {
    await sync(opts);
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), 'version: 1\naccounts: []\n');
    busy.add('b-helper');
    const out = await sync(opts);
    assert.ok(out.lines.some(l => /pending \(busy\)/.test(l)));
    assert.ok(omb.instances.some(i => i.instanceId === 'claude-1'), 'instance kept');
    assert.ok(fs.existsSync(path.join(dataDir, 'accounts', 'claude-team', 'credential')), 'credential kept while in use');
    assert.equal(omb.calls.filter(c => c.method === 'DELETE').length, 0);
    busy.clear();
    await sync(opts);
    assert.equal(omb.instances.some(i => i.instanceId === 'claude-1'), false);
  } finally { omb.srv.close(); }
});

test('sync: a secret account switched to login loses its credential, wrapper and cli (reset to "")', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const secretYaml = `version: 1
accounts:
  - {id: claude-team, engine: claude, kind: subscription, priority: 20, credential: {secret: TEAM_TOKEN}}
`;
  const root = projectRoot(secretYaml), dataDir = path.join(root, '.data');
  const opts = {root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true'}, mode: 'apply'};
  const dir = path.join(dataDir, 'accounts', 'claude-team');
  try {
    await sync(opts);
    assert.ok(fs.existsSync(path.join(dir, 'credential')));
    assert.match(omb.instances.find(i => i.instanceId === 'claude-1').cli, /bin\/claude$/);
    fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), secretYaml.replace('{secret: TEAM_TOKEN}', 'login'));
    const out = await sync(opts);
    assert.ok(out.lines.some(l => /no longer runs through a credential wrapper/.test(l)), out.lines.join('\n'));
    assert.equal(omb.instances.find(i => i.instanceId === 'claude-1').cli, '');
    for (const f of ['credential', 'bin', '.fyso-secret']) assert.equal(fs.existsSync(path.join(dir, f)), false, f);
    assert.ok(fs.existsSync(dir), 'the login directory stays');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'cli.json'), 'utf8')), {});
    const again = omb.calls.length;
    await sync(opts);
    assert.deepEqual(omb.calls.slice(again).filter(c => c.method === 'PATCH'), []);
  } finally { omb.srv.close(); }
});

test('portableTeam: exported pool instances become the engine; pool-owned fallback entries are dropped', () => {
  const {portableTeam} = require('../template/framework/scripts/accounts-sync.cjs');
  const map = {'claude-team': 'claude-54f2', 'codex-main': 'chatgpt-9a'};
  const team = {version: 1, bots: [
    {name: 'Helper', model: 'claude-54f2/claude-sonnet-5', fallback: [{instanceId: 'claude', model: 'claude-sonnet-5'}, {instanceId: 'claude-54f2', model: 'claude-sonnet-5'}, {instanceId: 'grok', model: 'grok-4'}]},
    {name: 'Coder', model: 'chatgpt-9a/gpt-6', fallback: ['codex/gpt-6']},
    {name: 'Other', model: 'claude-unknown/x'},
    {name: 'Plain', model: 'claude/claude-haiku', fallback: ['claude/claude-opus']},
  ]};
  portableTeam(team, map);
  assert.deepEqual(team.bots, [
    {name: 'Helper', model: 'claude/claude-sonnet-5', fallback: [{instanceId: 'grok', model: 'grok-4'}]},
    {name: 'Coder', model: 'codex/gpt-6'},
    {name: 'Other', model: 'claude-unknown/x'},
    {name: 'Plain', model: 'claude/claude-haiku', fallback: ['claude/claude-opus']},
  ]);
  assert.deepEqual(portableTeam({bots: [{name: 'A', model: 'claude/m'}]}, {}), {bots: [{name: 'A', model: 'claude/m'}]});
});

test('localizeTeam: a declared engine model is written as the live account instance so check/apply see no drift', () => {
  const {localizeTeam} = require('../template/framework/scripts/accounts-sync.cjs');
  const map = {'claude-team': 'claude-54f2'};
  const team = {version: 1, bots: [
    {name: 'Helper', model: 'claude/claude-sonnet-5'},
    {name: 'Changed', model: 'claude/claude-opus-5'},
    {name: 'Sectioned', team: 'Ops', model: 'claude/m'},
    {name: 'Coder', model: 'codex/gpt-6'},
  ]};
  const live = [
    {name: 'Helper', modelSelection: {instanceId: 'claude-54f2', model: 'claude-sonnet-5'}},
    {name: 'Changed', modelSelection: {instanceId: 'claude-54f2', model: 'claude-sonnet-5'}},
    {name: 'Sectioned', section: 'Other', modelSelection: {instanceId: 'claude-54f2', model: 'm'}},
    {name: 'Coder', modelSelection: {instanceId: 'codex', model: 'gpt-6'}},
  ];
  assert.equal(localizeTeam(team, live, map), 1);
  assert.deepEqual(team.bots.map(b => b.model), ['claude-54f2/claude-sonnet-5', 'claude/claude-opus-5', 'claude/m', 'codex/gpt-6']);
});

test('materialize: a Codex account switched from API key to login loses the API-key auth.json', () => {
  const dataDir = tmp();
  const key = acct('x-acc', 'codex', 1, {kind: 'api', credential: {type: 'secret', name: 'K'}});
  const r = materialize(key, {dataDir, secrets: {get: () => 'sk-openai'}, cli: '/usr/bin/true'});
  materialize({...key, kind: 'subscription', credential: {type: 'login'}}, {dataDir});
  for (const f of ['auth.json', 'bin', '.fyso-secret']) assert.equal(fs.existsSync(path.join(r.dir, f)), false, f);
});

// ---- cap watcher ----

const writes = calls => calls.filter(c => c.method !== 'GET');
const MIN = 60 * 1000, T0 = Date.parse('2026-12-10T12:00:00Z');
const pw = p => ({available: true, usedPercent: p, resetsAt: '2026-12-10T17:00:00Z'});
// A person ran `accounts:sync` once: the watcher may apply.
const authorizeDir = dataDir => { fs.mkdirSync(path.join(dataDir, 'accounts'), {recursive: true}); fs.writeFileSync(path.join(dataDir, 'accounts', 'authorized'), ''); };
const WOPTS = (root, dataDir, port) => (authorizeDir(dataDir), {root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true', codex: '/usr/bin/true'}});

test('watch: no accounts.yaml is a silent no-op that writes nothing and never calls OpenMausBot', async () => {
  const root = projectRoot(null), dataDir = path.join(root, '.data');
  const out = await watch({root, dataDir, port: 1});
  assert.equal(out.noop, true);
  assert.deepEqual(out.errors, []);
  assert.equal(fs.existsSync(dataDir), false);
});

test('watch: an unchanged order never applies; a cap crossing applies once; a reset applies again', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  const opts = WOPTS(root, dataDir, port);
  try {
    const first = await watch({...opts, now: new Date(T0)});
    assert.deepEqual(first.errors, []);
    assert.ok(first.lines.some(l => /bot "Helper"/.test(l)), first.lines.join('\n'));
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');

    const mark = omb.calls.length;
    const idle = await watch({...opts, now: new Date(T0 + 6 * MIN)});
    assert.deepEqual(idle.lines, ['accounts: order unchanged']);
    assert.deepEqual(writes(omb.calls.slice(mark)), []);

    omb.plan.providers = [{id: 'claude-1', driver: 'claude', ok: true, fiveHour: pw(100), weekly: pw(10)}];
    const mark2 = omb.calls.length;
    const crossed = await watch({...opts, now: new Date(T0 + 12 * MIN)});
    assert.ok(crossed.lines.some(l => /bot "Helper"/.test(l)), crossed.lines.join('\n'));
    assert.equal(writes(omb.calls.slice(mark2)).filter(c => c.path.startsWith('/api/bots/')).length, 1);
    assert.notEqual(bots[0].modelSelection.instanceId, 'claude-1');
    const state = JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'state.json'), 'utf8'));
    assert.ok(!state.order.claude.includes('claude-main'));

    omb.plan.providers = [{id: 'claude-1', driver: 'claude', ok: true, fiveHour: pw(10), weekly: pw(10)}];
    const reset = await watch({...opts, now: new Date(T0 + 18 * MIN)});
    assert.ok(reset.lines.some(l => /bot "Helper"/.test(l)), reset.lines.join('\n'));
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    assert.doesNotMatch(JSON.stringify([first, idle, crossed, reset, omb.calls]), /TOPSECRET/);
  } finally { omb.srv.close(); }
});

test('watch: usage data unavailable (stale) never applies and keeps the last good state', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  const opts = WOPTS(root, dataDir, port);
  try {
    await watch({...opts, now: new Date(T0)});
    const stateFile = path.join(dataDir, 'accounts', 'state.json');
    const good = fs.readFileSync(stateFile, 'utf8');
    omb.ctl.down = true;
    const mark = omb.calls.length;
    const out = await watch({...opts, now: new Date(T0 + 6 * MIN)});
    assert.deepEqual(out.lines, ['accounts: order unchanged']);
    assert.deepEqual(writes(omb.calls.slice(mark)), []);
    assert.equal(fs.readFileSync(stateFile, 'utf8'), good);
  } finally { omb.srv.close(); }
});

test('watch: bots left pending (busy) are retried on the next run even when the order is unchanged', async () => {
  const bots = [bot('Busy', 'claude', 'm')];
  const busy = new Set(['b-busy']);
  const omb = fakeOmb({bots, busy});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  const opts = WOPTS(root, dataDir, port);
  try {
    const first = await watch({...opts, now: new Date(T0)});
    assert.ok(first.lines.some(l => /pending \(busy\)/.test(l)));
    assert.deepEqual(first.pending, ['Busy']);
    assert.equal(bots[0].modelSelection.instanceId, 'claude');
    busy.clear();
    const retry = await watch({...opts, now: new Date(T0 + 6 * MIN)});
    assert.ok(retry.lines.some(l => /bot "Busy"/.test(l)), retry.lines.join('\n'));
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', 'pending.json')), false);
    const idle = await watch({...opts, now: new Date(T0 + 12 * MIN)});
    assert.deepEqual(idle.lines, ['accounts: order unchanged']);
  } finally { omb.srv.close(); }
});

test('watch: a throw while applying keeps the change owed; the next watch applies it', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  const opts = WOPTS(root, dataDir, port);
  try {
    await watch({...opts, now: new Date(T0)});
    omb.plan.providers = [{id: 'claude-1', driver: 'claude', ok: true, fiveHour: pw(100), weekly: pw(10)}];
    omb.ctl.instancesBudget = 1;   // watch's own read succeeds, sync's read fails
    await assert.rejects(watch({...opts, now: new Date(T0 + 6 * MIN)}));
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    omb.ctl.instancesBudget = Infinity;
    const next = await watch({...opts, now: new Date(T0 + 12 * MIN)});
    assert.ok(next.lines.some(l => /bot "Helper"/.test(l)), next.lines.join('\n'));
    assert.notEqual(bots[0].modelSelection.instanceId, 'claude-1');
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', 'pending.json')), false);
  } finally { omb.srv.close(); }
});

test('watch: always fetches plan usage, never the 5-minute cached state', async () => {
  const omb = fakeOmb({bots: [bot('Helper', 'claude', 'm')]});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  const opts = WOPTS(root, dataDir, port);
  try {
    await watch({...opts, now: new Date(T0)});
    await watch({...opts, now: new Date(T0 + 1 * MIN)});
    assert.equal(omb.calls.filter(c => c.path === '/api/plan-usage').length, 2);
  } finally { omb.srv.close(); }
});

// ---- final review fixes ----

const ENABLE = "accounts: run 'mise run accounts:sync' once to enable";
const SCRIPT = path.join(__dirname, '../template/framework/scripts/accounts-sync.cjs');
const LOGIN_ONLY = `version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: claude-main, engine: claude, kind: subscription, priority: 10, credential: login}
`;
function cli(args, env) {
  return new Promise(resolve => require('node:child_process').execFile(process.execPath, [SCRIPT, ...args],
    {env: {PATH: process.env.PATH, HOME: process.env.HOME, ...env}, encoding: 'utf8'}, (err, stdout, stderr) => resolve({code: err ? err.code : 0, stdout, stderr})));
}

test('authorization: hooks (apply --quiet) and the watcher wait until a person runs accounts:sync once; plan stays available', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const root = projectRoot(LOGIN_ONLY), dataDir = path.join(root, '.data');
  const env = {FYSO_ROOT: root, FYSO_DATA: dataDir, FYSO_OMB_PORT: String(port)};
  try {
    const hook = await cli(['apply', '--quiet'], env);
    assert.equal(hook.code, 0, hook.stderr);
    assert.equal(hook.stdout.trim(), ENABLE);
    const w = await watch({root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true'}});
    assert.deepEqual(w.lines, [ENABLE]);
    assert.deepEqual(omb.calls, [], 'nothing is read or written before the first person-run sync');
    const plan = await cli(['plan'], env);
    assert.match(plan.stdout, /create instance acct-claude-main/);
    assert.deepEqual(writes(omb.calls), []);

    const manual = await cli(['apply'], env);
    assert.equal(manual.code, 0, manual.stderr);
    assert.ok(fs.existsSync(path.join(dataDir, 'accounts', 'authorized')));
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    bots[0].modelSelection = {instanceId: 'claude', model: 'm'};   // bots:apply replayed the team file
    const again = await cli(['apply', '--quiet'], env);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
  } finally { omb.srv.close(); }
});

test('removing accounts.yaml withdraws everything: bots back on the engine, instances and secret folders removed, map emptied', async () => {
  const bots = [bot('Helper', 'claude', 'm', [{instanceId: 'grok', model: 'g'}])];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  const opts = {...WOPTS(root, dataDir, port), now: new Date(T0)};
  try {
    await sync({...opts, mode: 'apply'});
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    assert.ok(fs.existsSync(path.join(dataDir, 'accounts', 'claude-team', 'credential')));
    fs.rmSync(path.join(root, 'project', 'accounts.yaml'));
    const out = await watch({...opts, now: new Date(T0 + 6 * MIN)});
    assert.deepEqual(out.errors, []);
    assert.deepEqual(bots[0].modelSelection, {instanceId: 'claude', model: 'm'});
    assert.deepEqual(bots[0].fallback, [{instanceId: 'grok', model: 'g'}]);
    assert.deepEqual(omb.instances.map(i => i.instanceId).sort(), ['claude', 'codex', 'grok']);
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', 'claude-team')), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'instances.json'), 'utf8')), {});
    // Nothing left: back to the silent no-op.
    const mark = omb.calls.length;
    assert.equal((await sync({...opts, mode: 'apply'})).noop, true);
    assert.equal((await watch(opts)).noop, true);
    assert.equal(omb.calls.length, mark);
  } finally { omb.srv.close(); }
});

test('localize skips when accounts.yaml is gone, so a team apply moves bots back to the engine', async () => {
  const root = projectRoot(null), dataDir = path.join(root, '.data');
  fs.mkdirSync(path.join(dataDir, 'accounts'), {recursive: true});
  fs.writeFileSync(path.join(dataDir, 'accounts', 'instances.json'), JSON.stringify({'claude-main': 'claude-1'}));
  const file = path.join(root, 'team.json'), team = JSON.stringify({version: 1, bots: [{name: 'Helper', model: 'claude/m'}]});
  fs.writeFileSync(file, team);
  const r = await cli(['localize', file], {FYSO_ROOT: root, FYSO_DATA: dataDir, FYSO_OMB_PORT: '1'});
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fs.readFileSync(file, 'utf8'), team);
});

test('sync on stale usage keeps existing primaries and the last good state.json', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const root = projectRoot(LOGIN_ONLY), dataDir = path.join(root, '.data');
  const opts = {...WOPTS(root, dataDir, port), mode: 'apply'};
  try {
    await sync({...opts, now: new Date(T0)});
    omb.plan.providers = [{id: 'claude-1', driver: 'claude', ok: true, fiveHour: pw(100), weekly: pw(10)}];
    await sync({...opts, now: new Date(T0 + 6 * MIN)});
    assert.deepEqual(bots[0].modelSelection, {instanceId: 'claude', model: 'm'}, 'claude-main over its cap');
    const stateFile = path.join(dataDir, 'accounts', 'state.json'), good = fs.readFileSync(stateFile, 'utf8');
    omb.ctl.down = true;
    const out = await sync({...opts, now: new Date(T0 + 12 * MIN)});
    assert.deepEqual(out.errors, []);
    assert.deepEqual(bots[0].modelSelection, {instanceId: 'claude', model: 'm'}, 'stale data never moves a bot back');
    assert.equal(fs.readFileSync(stateFile, 'utf8'), good);
  } finally { omb.srv.close(); }
});

test('watch retries an instance that was busy to create on a person-run sync, with the order unchanged', async () => {
  const omb = fakeOmb({bots: [], busyCreate: 1});
  const port = await omb.listen();
  const root = projectRoot(LOGIN_ONLY), dataDir = path.join(root, '.data');
  const opts = WOPTS(root, dataDir, port);
  try {
    const first = await sync({...opts, mode: 'apply', now: new Date(T0)});
    assert.deepEqual(first.pending, ['claude-main']);
    assert.equal(fs.existsSync(path.join(dataDir, 'accounts', 'pending.json')), false);
    const out = await watch({...opts, now: new Date(T0 + 6 * MIN)});
    assert.ok(out.lines.some(l => /created instance acct-claude-main/.test(l)), out.lines.join('\n'));
  } finally { omb.srv.close(); }
});

// A workflow step materializes a secret account without OpenMausBot ever having an instance for it.
const CODEX_KEY = `version: 1
accounts:
  - {id: codex-api, engine: codex, kind: api, priority: 10, cap: {monthlyUsd: 5}, credential: {secret: OPENAI_KEY}}
`;
const KEYS = {get: () => 'sk-openai', names: () => ['OPENAI_KEY']};
const materializedKey = () => {
  const root = projectRoot(CODEX_KEY), dataDir = path.join(root, '.data');
  const dir = materialize(acct('codex-api', 'codex', 10, {kind: 'api', credential: {type: 'secret', name: 'OPENAI_KEY'}}), {dataDir, secrets: KEYS}).dir;
  return {root, dataDir, dir};
};

test('a withdrawn workflow-only account loses its credential: removed from the file, or the file removed', async () => {
  for (const withdraw of [root => fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), 'version: 1\naccounts: []\n'),
    root => fs.rmSync(path.join(root, 'project', 'accounts.yaml'))]) {
    const {root, dataDir, dir} = materializedKey();
    const omb = fakeOmb({bots: []});
    const port = await omb.listen();
    try {
      await watch({root, dataDir, port, secrets: KEYS});
      assert.ok(fs.existsSync(path.join(dir, 'auth.json')), 'a declared account keeps its credential');
      withdraw(root);
      const out = await watch({root, dataDir, port, secrets: KEYS});
      assert.equal(fs.existsSync(dir), false);
      assert.ok(out.lines.some(l => /codex-api/.test(l)), out.lines.join('\n'));
    } finally { omb.srv.close(); }
  }
});

test('a withdrawn credential is kept while OpenMausBot cannot list its instances', async () => {
  const {root, dataDir, dir} = materializedKey();
  fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), 'version: 1\naccounts: []\n');
  const omb = fakeOmb({bots: []});
  const port = await omb.listen();
  try {
    omb.ctl.instancesBudget = 0;
    await watch({root, dataDir, port, secrets: KEYS});
    assert.ok(fs.existsSync(dir), 'no instance list, no proof that there is no instance');
    omb.ctl.instancesBudget = Infinity;
    await watch({root, dataDir, port, secrets: KEYS});
    assert.equal(fs.existsSync(dir), false);
  } finally { omb.srv.close(); }
});

test('a lost instances.json does not delete the credential of a live instance whose bot is busy', async () => {
  const bots = [bot('Helper', 'claude', 'm')], busy = new Set();
  const omb = fakeOmb({bots, busy});
  const port = await omb.listen();
  const root = projectRoot(`version: 1
accounts:
  - {id: claude-default, engine: claude, kind: subscription, priority: 50, credential: login}
  - {id: claude-team, engine: claude, kind: subscription, priority: 20, credential: {secret: TEAM_TOKEN}}
`);
  const dataDir = path.join(root, '.data'), dir = path.join(dataDir, 'accounts', 'claude-team');
  const opts = {root, dataDir, port, secrets: SECRETS, cli: {claude: '/usr/bin/true'}, mode: 'apply'};
  try {
    await sync(opts);
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    fs.rmSync(path.join(dataDir, 'accounts', 'instances.json'));
    fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), 'version: 1\naccounts: []\n');
    busy.add('b-helper');
    const out = await sync(opts);
    assert.deepEqual(out.pending, ['Helper']);
    assert.ok(fs.existsSync(path.join(dir, 'bin', 'claude')), 'the instance still runs through this wrapper');
    assert.ok(fs.existsSync(path.join(dir, 'credential')));
    busy.clear();
    await sync(opts);
    assert.equal(fs.existsSync(dir), false);
  } finally { omb.srv.close(); }
});

test('a frozen Biz account loses its credential on an apply; load errors keep it', async () => {
  const root = projectRoot('version: 1\naccounts: []\n'), dataDir = path.join(root, '.data');
  const value = JSON.stringify({id: 'org-cx', engine: 'codex', kind: 'api', priority: 1, cap: {monthlyUsd: 5}, credential: 'sk-biz'});
  const live = {get: () => value, names: () => ['ACCOUNT_SHARED_CX']}, frozen = {get: () => undefined, names: () => []};
  const biz = {...acct('org-cx', 'codex', 100), kind: 'api', origin: 'biz', credential: {type: 'secret', name: 'ACCOUNT_SHARED_CX'}};
  const dir = materialize(biz, {dataDir, secrets: live}).dir;
  const omb = fakeOmb({bots: []});
  const port = await omb.listen();
  try {
    await sync({root, dataDir, port, secrets: {get: () => 'not json', names: live.names}, mode: 'apply'});
    assert.ok(fs.existsSync(dir), 'an unreadable account is not a withdrawn one');
    await sync({root, dataDir, port, secrets: frozen, mode: 'apply'});
    assert.equal(fs.existsSync(dir), false);
  } finally { omb.srv.close(); }
});

test('watch applies when live bots drift from the routing even though the order is unchanged', async () => {
  const bots = [bot('Helper', 'claude', 'm')];
  const omb = fakeOmb({bots});
  const port = await omb.listen();
  const root = projectRoot(), dataDir = path.join(root, '.data');
  const opts = WOPTS(root, dataDir, port);
  try {
    await watch({...opts, now: new Date(T0)});
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    bots[0].modelSelection = {instanceId: 'claude', model: 'm'};   // hand edit or a Biz resync
    const out = await watch({...opts, now: new Date(T0 + 6 * MIN)});
    assert.ok(out.lines.some(l => /bot "Helper"/.test(l)), out.lines.join('\n'));
    assert.equal(bots[0].modelSelection.instanceId, 'claude-1');
    const idle = await watch({...opts, now: new Date(T0 + 12 * MIN)});
    assert.deepEqual(idle.lines, ['accounts: order unchanged']);
  } finally { omb.srv.close(); }
});
