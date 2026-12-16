const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {load, order, pick} = require('../template/framework/scripts/accounts.cjs');

const SAMPLE = `version: 1
accounts:
  - id: claude-main
    engine: claude
    kind: subscription
    priority: 10
    cap: { fiveHour: 90, weekly: 80 }
    credential: login
  - id: claude-team
    engine: claude
    kind: subscription
    priority: 20
    credential: { secret: ACCOUNT_CLAUDE_TEAM_TOKEN }
  - id: codex-main
    engine: codex
    kind: subscription
    priority: 10
    credential: login
biz:
  use: true
  priority: 100
`;
function project(yamlText) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-'));
  if (yamlText != null) {
    fs.mkdirSync(path.join(root, 'project'));
    fs.writeFileSync(path.join(root, 'project', 'accounts.yaml'), yamlText);
  }
  return root;
}
const store = map => ({get: n => map[n], names: () => Object.keys(map)});
const none = store({});
// A secrets file that also holds the local SAMPLE secret (a store listing names validates local secrets).
const bizStore = map => store({ACCOUNT_CLAUDE_TEAM_TOKEN: 'tok', ...map});
const shared = (name, obj) => ({[name]: typeof obj === 'string' ? obj : JSON.stringify(obj)});
const byId = r => Object.fromEntries(r.accounts.map(a => [a.id, a]));

test('no file gives no accounts and no errors', () => {
  assert.deepEqual(load({root: project(null), secrets: none}), {accounts: [], errors: []});
});

test('parses the spec sample: 3 local accounts, defaults only where not declared', () => {
  const r = load({root: project(SAMPLE), secrets: bizStore({})});
  assert.deepEqual(r.errors, []);
  const a = byId(r);
  assert.deepEqual(a['claude-main'], {id: 'claude-main', engine: 'claude', kind: 'subscription', origin: 'local', priority: 10, cap: {fiveHour: 90, weekly: 80}, credential: {type: 'login'}});
  assert.deepEqual(a['claude-team'].credential, {type: 'secret', name: 'ACCOUNT_CLAUDE_TEAM_TOKEN'});
  assert.deepEqual(a['claude-team'].cap, {});
  assert.equal(a['codex-main'].origin, 'local');
  assert.equal(r.accounts.filter(x => x.origin === 'local').length, 3);
});

test('adds claude-default and codex-default at priority 0', () => {
  const r = load({root: project(SAMPLE), secrets: none});
  for (const engine of ['claude', 'codex']) {
    assert.deepEqual(byId(r)[`${engine}-default`], {id: `${engine}-default`, engine, kind: 'subscription', origin: 'default', priority: 0, cap: {}, credential: {type: 'login', dir: null}});
  }
});

test('a declared account with a default id overrides the implicit one', () => {
  const r = load({root: project('accounts:\n  - {id: claude-default, engine: claude, kind: subscription, priority: 5, credential: login}\n'), secrets: none});
  assert.equal(r.accounts.filter(a => a.id === 'claude-default').length, 1);
  assert.equal(byId(r)['claude-default'].origin, 'local');
  assert.equal(byId(r)['claude-default'].priority, 5);
  assert.equal(byId(r)['codex-default'].origin, 'default');
});

test('rejects api without cap.monthlyUsd', () => {
  const r = load({root: project('accounts:\n  - {id: k1, engine: claude, kind: api, priority: 1, credential: {secret: K}}\n'), secrets: none});
  assert.ok(r.errors.includes('api account k1 needs cap.monthlyUsd'));
  assert.equal(byId(r).k1, undefined);
});

test('rejects duplicate ids and ids not matching the pattern', () => {
  const dup = '  - {id: a1, engine: claude, kind: subscription, priority: 1, credential: login}\n';
  let r = load({root: project(`accounts:\n${dup}${dup}`), secrets: none});
  assert.ok(r.errors.some(e => /duplicate account id a1/.test(e)));
  assert.equal(r.accounts.filter(a => a.id === 'a1').length, 1);
  r = load({root: project('accounts:\n  - {id: Bad_Id, engine: claude, kind: subscription, priority: 1, credential: login}\n'), secrets: none});
  assert.ok(r.errors.some(e => /invalid account id Bad_Id/.test(e)));
  assert.equal(byId(r).Bad_Id, undefined);
});

test('biz shared accounts are merged with priority biz.priority + own/1000', () => {
  const s = bizStore({
    ...shared('ACCOUNT_SHARED_TEAM', {id: 'org-claude', engine: 'claude', kind: 'subscription', priority: 7, cap: {weekly: 70}, credential: 'sk-ant-oat-SECRETVALUE'}),
    ...shared('ACCOUNT_SHARED_CX', {id: 'org-codex', engine: 'codex', kind: 'api', priority: 2, cap: {monthlyUsd: 50}, credential: 'sk-SECRETVALUE2'}),
    OTHER: 'x',
  });
  const r = load({root: project(SAMPLE), secrets: s});
  assert.deepEqual(r.errors, []);
  assert.deepEqual(byId(r)['org-claude'], {id: 'org-claude', engine: 'claude', kind: 'subscription', origin: 'biz', priority: 100.007, cap: {weekly: 70}, credential: {type: 'secret', name: 'ACCOUNT_SHARED_TEAM'}});
  assert.equal(byId(r)['org-codex'].priority, 100.002);
  assert.ok(!JSON.stringify(r).includes('SECRETVALUE'));
});

test('biz.use false disables shared accounts; missing biz block defaults to use=true, priority 100', () => {
  const s = bizStore(shared('ACCOUNT_SHARED_A', {id: 'org-a', engine: 'claude', kind: 'subscription', priority: 0, credential: 'tok'}));
  assert.equal(byId(load({root: project(SAMPLE.replace('use: true', 'use: false')), secrets: s}))['org-a'], undefined);
  const r = load({root: project('accounts: []\n'), secrets: s});
  assert.equal(byId(r)['org-a'].priority, 100);
});

test('rejects biz codex subscription', () => {
  const s = bizStore(shared('ACCOUNT_SHARED_X', {id: 'org-cx', engine: 'codex', kind: 'subscription', priority: 1, credential: 'tok'}));
  const r = load({root: project(SAMPLE), secrets: s});
  assert.ok(r.errors.includes('shared codex accounts must be API keys'));
  assert.equal(byId(r)['org-cx'], undefined);
});

test('biz secret with invalid JSON names the secret, never its value', () => {
  const s = bizStore({ACCOUNT_SHARED_BAD: 'sk-LEAKME {not json'});
  const r = load({root: project(SAMPLE), secrets: s});
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /ACCOUNT_SHARED_BAD/);
  assert.ok(!r.errors.join('\n').includes('LEAKME'));
});

test('biz account validation errors never contain the credential', () => {
  const s = bizStore({
    ...shared('ACCOUNT_SHARED_A', {id: 'BAD ID', engine: 'claude', kind: 'subscription', priority: 1, credential: 'sk-LEAKME'}),
    ...shared('ACCOUNT_SHARED_B', {id: 'org-b', engine: 'claude', kind: 'api', priority: 1, credential: 'sk-LEAKME'}),
    ...shared('ACCOUNT_SHARED_C', {id: 'claude-main', engine: 'claude', kind: 'subscription', priority: 1, credential: 'sk-LEAKME'}),
  });
  const r = load({root: project(SAMPLE), secrets: s});
  assert.equal(r.errors.length, 3);
  assert.ok(!r.errors.join('\n').includes('LEAKME'));
});

test('a secret store whose get() throws becomes a per-secret error; other accounts still load', () => {
  const s = {
    names: () => ['ACCOUNT_CLAUDE_TEAM_TOKEN', 'ACCOUNT_SHARED_BOOM', 'ACCOUNT_SHARED_OK'],
    get: n => { if (n === 'ACCOUNT_SHARED_BOOM') throw new Error('decrypt failed for sk-LEAKME'); return JSON.stringify({id: 'org-ok', engine: 'claude', kind: 'subscription', priority: 1, credential: 't'}); },
  };
  const r = load({root: project(SAMPLE), secrets: s});
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /ACCOUNT_SHARED_BOOM/);
  assert.ok(!r.errors.join('\n').includes('LEAKME'));
  assert.ok(byId(r)['org-ok']);
});

test('a biz account own priority must be an integer from 0 to 999', () => {
  for (const p of [-1, 1000, 1.5, '5']) {
    const s = bizStore(shared('ACCOUNT_SHARED_P', {id: 'org-p', engine: 'claude', kind: 'subscription', priority: p, credential: 't'}));
    const r = load({root: project(SAMPLE), secrets: s});
    assert.equal(r.errors.length, 1, `priority ${p}`);
    assert.match(r.errors[0], /ACCOUNT_SHARED_P.*priority/);
    assert.equal(byId(r)['org-p'], undefined);
  }
  for (const p of [0, 999]) {
    const s = bizStore(shared('ACCOUNT_SHARED_P', {id: 'org-p', engine: 'claude', kind: 'subscription', priority: p, credential: 't'}));
    assert.deepEqual(load({root: project(SAMPLE), secrets: s}).errors, []);
  }
});

test('a biz account without a priority field defaults its own priority to 0', () => {
  const s = bizStore(shared('ACCOUNT_SHARED_N', {id: 'org-n', engine: 'claude', kind: 'subscription', credential: 't'}));
  const r = load({root: project(SAMPLE), secrets: s});
  assert.deepEqual(r.errors, []);
  assert.equal(byId(r)['org-n'].priority, 100);
});

// --- selection ---
const acct = (id, engine, priority, extra = {}) => ({id, engine, kind: 'subscription', origin: 'local', priority, cap: {}, credential: {type: 'login'}, ...extra});
const win = (usedPercent, resetsAt = null) => ({usedPercent, resetsAt});
const ids = l => l.map(a => a.id);

test('order keeps priority order and filters by engine', () => {
  const accts = [acct('a', 'claude', 1), acct('b', 'claude', 2), acct('x', 'codex', 0), acct('c', 'claude', 2)];
  const r = order(accts, 'claude', {usage: {}});
  assert.deepEqual(ids(r.ordered), ['a', 'b', 'c']);
  assert.deepEqual(ids(r.eligible), ['a', 'b', 'c']);
  assert.deepEqual(r.alerts, []);
  assert.equal(pick(accts, 'claude', {usage: {}}).id, 'a');
});

test('fiveHour 91 with cap 90 is skipped with an overCap alert', () => {
  const accts = [acct('a', 'claude', 1, {cap: {fiveHour: 90}}), acct('b', 'claude', 2)];
  const st = {usage: {a: {fiveHour: win(91)}}};
  const r = order(accts, 'claude', st);
  assert.deepEqual(ids(r.eligible), ['b']);
  assert.deepEqual(r.alerts, [{kind: 'overCap', account: 'a', window: 'fiveHour'}]);
  assert.equal(pick(accts, 'claude', st).id, 'b');
});

test('unknown percent is eligible; omitted cap means 100', () => {
  const accts = [acct('a', 'claude', 1, {cap: {weekly: 50}}), acct('b', 'claude', 2)];
  assert.equal(pick(accts, 'claude', {usage: {a: {weekly: win(null)}}}).id, 'a');
  assert.equal(pick(accts, 'claude', {usage: {}}).id, 'a');
  const r = order([acct('b', 'claude', 2), acct('c', 'claude', 3)], 'claude', {usage: {b: {fiveHour: win(100)}}});
  assert.deepEqual(ids(r.eligible), ['c']);
  assert.deepEqual(r.alerts, [{kind: 'overCap', account: 'b', window: 'fiveHour'}]);
});

test('api account: monthUsd at cap is skipped; no cap or unknown spend', () => {
  const api = (id, p, cap) => acct(id, 'codex', p, {kind: 'api', cap});
  const accts = [api('k1', 1, {monthlyUsd: 50}), api('k2', 2, {monthlyUsd: 50}), api('k3', 3, {})];
  const r = order(accts, 'codex', {usage: {k1: {monthUsd: 50}, k2: {monthUsd: null}}});
  assert.deepEqual(ids(r.eligible), ['k2']);
  assert.deepEqual(r.alerts, [{kind: 'overCap', account: 'k1', window: 'monthlyUsd'}, {kind: 'overCap', account: 'k3', window: 'monthlyUsd'}]);
});

test('held and signed out accounts are skipped; signedOut alerts', () => {
  const accts = [acct('a', 'claude', 1), acct('b', 'claude', 2), acct('c', 'claude', 3)];
  const r = order(accts, 'claude', {usage: {a: {held: true}, b: {signedIn: false}}});
  assert.deepEqual(ids(r.eligible), ['c']);
  assert.deepEqual(r.alerts, [{kind: 'signedOut', account: 'b'}]);
});

test('all over cap: pick returns earliest resetsAt and an allOverCap alert', () => {
  const accts = [acct('a', 'claude', 1, {cap: {fiveHour: 90}}), acct('b', 'claude', 2, {cap: {fiveHour: 90, weekly: 90}}), acct('d', 'claude', 3)];
  const st = {usage: {
    a: {fiveHour: win(95, '2026-12-10T18:00:00Z')},
    b: {fiveHour: win(99, '2026-12-10T17:00:00Z'), weekly: win(99, '2026-12-12T00:00:00Z')},
    d: {signedIn: false, fiveHour: win(0, '2026-12-10T01:00:00Z')},
  }};
  const r = order(accts, 'claude', st);
  assert.deepEqual(r.eligible, []);
  assert.deepEqual(r.alerts.filter(a => a.kind === 'allOverCap'), [{kind: 'allOverCap', account: 'b'}]);
  assert.equal(pick(accts, 'claude', st).id, 'b');
});

test('all over cap with no reset known falls back to first by priority; null only for no accounts', () => {
  const accts = [acct('a', 'claude', 1, {cap: {fiveHour: 10}}), acct('b', 'claude', 2, {cap: {fiveHour: 10}})];
  const st = {usage: {a: {fiveHour: win(50)}, b: {fiveHour: win(60)}}};
  assert.equal(pick(accts, 'claude', st).id, 'a');
  assert.equal(pick(accts, 'codex', st), null);
  assert.equal(pick([], 'claude', {usage: {}}), null);
});

test('fallback considers only signed-in accounts', () => {
  const accts = [acct('a', 'claude', 1, {cap: {fiveHour: 10}}), acct('b', 'claude', 2)];
  const st = {usage: {a: {fiveHour: win(50, '2026-12-10T10:00:00Z')}, b: {signedIn: false}}};
  assert.equal(pick(accts, 'claude', st).id, 'a');
});

test('biz accounts sort after local at biz.priority', () => {
  const s = bizStore(shared('ACCOUNT_SHARED_Z', {id: 'org-z', engine: 'claude', kind: 'subscription', priority: 1, credential: 't'}));
  const loaded = load({root: project(SAMPLE), secrets: s});
  const r = order(loaded.accounts, 'claude', {usage: {}});
  assert.deepEqual(ids(r.ordered), ['claude-default', 'claude-main', 'claude-team', 'org-z']);
});

// ---- usage state (Task 3) ----
const {readState, writeState, instanceMap} = require('../template/framework/scripts/accounts.cjs');
const NOW = new Date('2026-12-10T12:00:00.000Z');
const mkAcct = (id, engine) => ({id, engine, kind: 'subscription', origin: 'local', priority: 10, cap: {}, credential: 'login'});
const ACCTS = [mkAcct('claude-main', 'claude'), mkAcct('claude-team', 'claude'), mkAcct('codex-default', 'codex')];
const pw = (p, r) => ({available: true, usedPercent: p, resetsAt: r});
const REPORT = {fetchedAt: '2026-12-10T11:59:00Z', providers: [
  {id: 'claude-u1', driver: 'claude', ok: true, fiveHour: pw(40, '2026-12-10T15:00:00Z'), weekly: pw(70, '2026-12-14T00:00:00Z')},
  {id: 'claude-u2', driver: 'claude', ok: false, error: 'Not signed in'},
  {id: 'codex', driver: 'codex', ok: true, fiveHour: pw(100, '2026-12-10T14:00:00Z'), weekly: pw(10, '2026-12-15T00:00:00Z')},
  {id: 'grok', driver: 'grok', ok: true, fiveHour: pw(5, null)},
]};
function dataDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-data-'));
  fs.mkdirSync(path.join(d, 'accounts'));
  fs.writeFileSync(path.join(d, 'accounts/instances.json'), JSON.stringify({'claude-main': 'claude-u1', 'claude-team': 'claude-u2'}));
  return d;
}
function ledger(dir, rows, month = '2026-12') {
  fs.mkdirSync(path.join(dir, 'omb/usage'), {recursive: true});
  fs.writeFileSync(path.join(dir, `omb/usage/${month}.jsonl`), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}
const base = (dir, extra) => ({env: {FYSO_OMB_PORT: '1'}, accounts: ACCTS, now: NOW, dataDir: dir, root: dir, ...extra});

test('readState maps provider windows to accounts and flags signed out / held', async () => {
  const s = await readState(base(dataDir(), {get: async () => REPORT}));
  assert.equal(s.usage['claude-main'].fiveHour.usedPercent, 40);
  assert.equal(s.usage['claude-main'].weekly.resetsAt, '2026-12-14T00:00:00.000Z');
  assert.equal(s.usage['claude-main'].signedIn, true);
  assert.equal(s.usage['claude-team'].signedIn, false);
  assert.equal(s.usage['codex-default'].held, true);
  assert.equal(s.usage['claude-main'].held, false);
  assert.equal(s.stale, undefined);
  assert.deepEqual(s.order.claude, ['claude-main']);
});

test('a usage lookup that fails without an authentication error leaves usage unknown and the account selectable', async () => {
  for (const error of ['Could not reach Claude', 'Claude returned an unexpected usage response']) {
    const rep = {fetchedAt: REPORT.fetchedAt, providers: [{id: 'claude-u1', driver: 'claude', ok: false, error}]};
    const s = await readState(base(dataDir(), {get: async () => rep}));
    assert.deepEqual(s.usage['claude-main'], {signedIn: true, held: false, monthUsd: null}, error);
    assert.ok(s.order.claude.includes('claude-main'), error);
    assert.equal(s.alerts.some(a => a.kind === 'signedOut'), false, error);
  }
});

test('a token account is not signed out by plan usage, which cannot see its token', async () => {
  const token = {...mkAcct('claude-main', 'claude'), credential: {type: 'secret', name: 'T'}};
  const rep = {fetchedAt: REPORT.fetchedAt, providers: [{id: 'claude-u1', driver: 'claude', ok: false, error: 'Sign in again in Claude'}]};
  const s = await readState({...base(dataDir(), {get: async () => rep}), accounts: [token]});
  assert.equal(s.usage['claude-main'].signedIn, true);
  assert.deepEqual(s.order.claude, ['claude-main']);
});

test('usage-limit error keeps the account signed in but held; no row means unknown', async () => {
  const rep = {fetchedAt: REPORT.fetchedAt, providers: [{id: 'claude-u1', driver: 'claude', ok: false, error: 'Usage limit reached'}]};
  const s = await readState(base(dataDir(), {get: async () => rep}));
  assert.equal(s.usage['claude-main'].signedIn, true);
  assert.equal(s.usage['claude-main'].held, true);
  assert.deepEqual(s.usage['claude-team'], {signedIn: true, held: false, monthUsd: null});
});

test('state younger than 5 minutes is reused without calling get', async () => {
  const dir = dataDir();
  const first = await readState(base(dir, {get: async () => REPORT, now: new Date('2026-12-10T11:57:00Z')}));
  writeState(dir, first);
  let calls = 0;
  const s = await readState(base(dir, {get: async () => { calls++; return REPORT; }}));
  assert.equal(calls, 0);
  assert.equal(s.usage['claude-main'].fiveHour.usedPercent, 40);
});

test('get throws and state older than 5 minutes: percents null, stale flag, no reorder data', async () => {
  const dir = dataDir();
  writeState(dir, await readState(base(dir, {get: async () => REPORT, now: new Date('2026-12-10T11:00:00Z')})));
  const s = await readState(base(dir, {get: async () => { throw new Error('down'); }}));
  assert.equal(s.stale, true);
  assert.equal(s.usage['claude-main'].fiveHour, undefined);
  assert.equal(s.usage['claude-main'].signedIn, true);
  assert.equal(s.usage['codex-default'].held, false);
  const none = await readState(base(dataDir(), {get: async () => { throw new Error('down'); }}));
  assert.equal(none.stale, true);
});

test('monthUsd sums the current month ledger by mapped instance, reported else estimated', async () => {
  const dir = dataDir();
  const row = (instanceId, extra) => ({botId: 'b', threadId: 't', at: '2026-12-02T10:00:00Z', model: 'unknown-model', input: 10, output: 10, instanceId, ...extra});
  ledger(dir, [row('claude-u1', {costUsd: 1.5, costSource: 'reported'}), row('claude-u1', {costUsd: 0.25}),
    row('codex', {costUsd: 2}), row('claude-u2', {}), row('grok', {costUsd: 9})]);
  ledger(dir, [row('claude-u1', {costUsd: 100, at: '2026-11-02T10:00:00Z'})], '2026-11');
  const s = await readState(base(dir, {get: async () => REPORT}));
  assert.equal(s.usage['claude-main'].monthUsd, 1.75);
  assert.equal(s.usage['codex-default'].monthUsd, 2);
  assert.equal(s.usage['claude-team'].monthUsd, null);
});

test('writeState is atomic, 0600 and holds no credential', async () => {
  const dir = dataDir();
  const s = await readState(base(dir, {get: async () => REPORT}));
  writeState(dir, s);
  const file = path.join(dir, 'accounts/state.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(j).sort(), ['alerts', 'checkedAt', 'meta', 'order', 'usage']);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'accounts')).sort(), ['instances.json', 'state.json']);
});

test('a stale state is never reused: get is called again within 5 minutes', async () => {
  const dir = dataDir();
  const down = async () => { throw new Error('down'); };
  writeState(dir, await readState(base(dir, {get: down, now: new Date('2026-12-10T11:59:00Z')})));
  let calls = 0;
  const s = await readState(base(dir, {get: async () => { calls++; return REPORT; }}));
  assert.equal(calls, 1);
  assert.equal(s.stale, undefined);
  assert.equal(s.usage['claude-main'].fiveHour.usedPercent, 40);
});

test('test seam: FYSO_ACCOUNTS_PLAN_USAGE_FILE answers plan usage from a file; a missing file is stale', async () => {
  const dir = dataDir(), fixture = path.join(dir, 'plan-usage.json'), saved = process.env.FYSO_ACCOUNTS_PLAN_USAGE_FILE;
  fs.writeFileSync(fixture, JSON.stringify(REPORT));
  let calls = 0;
  const get = async () => { calls++; throw new Error('the seam must not call OpenMausBot'); };
  try {
    process.env.FYSO_ACCOUNTS_PLAN_USAGE_FILE = fixture;
    const s = await readState(base(dir, {get}));
    assert.equal(calls, 0);
    assert.equal(s.stale, undefined);
    assert.equal(s.usage['claude-main'].weekly.usedPercent, 70);
    assert.equal(s.usage['claude-team'].signedIn, false);
    process.env.FYSO_ACCOUNTS_PLAN_USAGE_FILE = path.join(dir, 'missing.json');
    const gone = await readState(base(dir, {get, maxAgeMs: 0}));
    assert.equal(calls, 0);
    assert.equal(gone.stale, true);
    assert.equal(gone.usage['claude-main'].weekly, undefined);
  } finally {
    if (saved === undefined) delete process.env.FYSO_ACCOUNTS_PLAN_USAGE_FILE; else process.env.FYSO_ACCOUNTS_PLAN_USAGE_FILE = saved;
  }
});

test('instanceMap: instances.json first, then engine defaults; missing or invalid file maps only defaults', () => {
  const d = dataDir(), m = instanceMap(d);
  assert.equal(m.accountOf('claude-u1'), 'claude-main');
  assert.equal(m.accountOf('claude'), 'claude-default');
  assert.equal(m.accountOf('codex'), 'codex-default');
  assert.equal(m.accountOf('acct-claude-main'), null);
  assert.equal(m.accountOf('grok'), null);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-data-'));
  assert.equal(instanceMap(empty).accountOf('claude-u1'), null);
  assert.equal(instanceMap(empty).accountOf('codex'), 'codex-default');
  fs.mkdirSync(path.join(empty, 'accounts'));
  fs.writeFileSync(path.join(empty, 'accounts/instances.json'), '{nope');
  assert.equal(instanceMap(empty).accountOf('claude-u1'), null);
  assert.equal(instanceMap(empty).accountOf('claude'), 'claude-default');
});

test('maxAgeMs: 0 bypasses the reuse of a fresh state; the default keeps it', async () => {
  const dir = dataDir();
  writeState(dir, await readState(base(dir, {get: async () => REPORT, now: new Date('2026-12-10T11:57:00Z')})));
  let calls = 0;
  const get = async () => { calls++; return REPORT; };
  await readState(base(dir, {get}));
  assert.equal(calls, 0);
  await readState(base(dir, {get, maxAgeMs: 0}));
  assert.equal(calls, 1);
});

test('state.json meta carries only non-secret account facts', async () => {
  const dir = dataDir();
  const accts = [{id: 'biz-a', engine: 'claude', kind: 'subscription', origin: 'biz', priority: 100, cap: {weekly: 90, bogus: 1}, credential: {type: 'secret', name: 'SECRET_NAME_X', value: 'sk-LEAK'}, token: 'sk-LEAK'}];
  const s = await readState({...base(dir, {get: async () => REPORT}), accounts: accts});
  s.meta['biz-a'].credential = 'sk-LEAK';
  writeState(dir, s);
  const text = require('node:fs').readFileSync(require('node:path').join(dir, 'accounts', 'state.json'), 'utf8');
  assert.equal(text.includes('sk-LEAK') || text.includes('SECRET_NAME_X'), false);
  assert.deepEqual(JSON.parse(text).meta, {'biz-a': {engine: 'claude', kind: 'subscription', origin: 'biz', priority: 100, cap: {weekly: 90}}});
});

test('a local secret account whose secret is not in the store is rejected, naming the secret only', () => {
  const root = project(SAMPLE);
  const r = load({root, secrets: store({OTHER: 'sk-other-VALUE'})});
  assert.equal(byId(r)['claude-team'], undefined);
  assert.ok(r.errors.some(e => /claude-team/.test(e) && /ACCOUNT_CLAUDE_TEAM_TOKEN/.test(e)), r.errors.join('\n'));
  assert.doesNotMatch(r.errors.join('\n'), /VALUE/);
  assert.ok(byId(r)['claude-main'], 'the other accounts still load');
  // A store that lists the secret keeps it; no provider at all (monitoring) does not validate.
  assert.ok(byId(load({root, secrets: store({ACCOUNT_CLAUDE_TEAM_TOKEN: 'x'})}))['claude-team']);
  assert.ok(byId(load({root}))['claude-team']);
});

test('an empty list of secret names is authoritative: no local secret account is selectable', () => {
  const r = load({root: project(SAMPLE), secrets: none});
  assert.equal(byId(r)['claude-team'], undefined);
  assert.ok(r.errors.some(e => /claude-team.*ACCOUNT_CLAUDE_TEAM_TOKEN/.test(e)), r.errors.join('\n'));
  assert.ok(byId(r)['claude-main'], 'login accounts still load');
});

test('monthUsd adds this month workflow-step spend attributed by accounts/<step>.json: a workflow-only API key reaches its cap', async () => {
  const dir = dataDir();
  const accounts = [
    {id: 'codex-key', engine: 'codex', kind: 'api', origin: 'local', priority: 10, cap: {monthlyUsd: 5}, credential: {type: 'secret', name: 'K'}},
    {id: 'claude-api', engine: 'claude', kind: 'api', origin: 'local', priority: 10, cap: {monthlyUsd: 50}, credential: {type: 'secret', name: 'A'}},
    {id: 'codex-default', engine: 'codex', kind: 'subscription', origin: 'default', priority: 20, cap: {}, credential: {type: 'login', dir: null}},
  ];
  const attempt = (name, runId, startedAt, files) => {
    const at = path.join(dir, 'dagu/data/artifacts', name, `dag-run_${runId}`, 'attempt_1');
    fs.mkdirSync(path.dirname(at), {recursive: true});
    fs.writeFileSync(at + '.meta', JSON.stringify({name, dagRunId: runId, attemptId: 'attempt_1', startedAt}));
    for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(at, f)), {recursive: true}); fs.writeFileSync(path.join(at, f), text); }
  };
  const codexRun = JSON.stringify({type: 'turn.completed', usage: {input_tokens: 1e6, cached_input_tokens: 0, output_tokens: 4e5}});
  const art = (step, account, extra = {}) => JSON.stringify({v: 1, step, account, engine: 'codex', ...extra});
  // 1M input + 0.4M output of gpt-6.1-sol at list price = 2 + 4 = 6 USD.
  attempt('fyso-dev-task', 'r1', '2026-12-05T10:00:00Z', {'agent.txt': codexRun, 'accounts/agent_codex.json': art('agent_codex', 'codex-key', {model: 'gpt-6.1-sol'})});
  // Last month, an unknown account, and a usage file with a reported amount.
  attempt('fyso-dev-task', 'r0', '2026-11-30T10:00:00Z', {'agent.txt': codexRun, 'accounts/agent_codex.json': art('agent_codex', 'codex-key', {model: 'gpt-6.1-sol'})});
  attempt('fyso-dev-task', 'r2', '2026-12-06T10:00:00Z', {'agent.txt': codexRun, 'accounts/agent_codex.json': art('agent_codex', 'someone-else', {model: 'gpt-6.1-sol'})});
  attempt('triage', 'r3', '2026-12-07T10:00:00Z', {
    'usage/triage.jsonl': JSON.stringify({v: 1, step: 'triage', provider: 'claude', model: 'm', input: 1, output: 1, costUsd: 1.25}) + '\n',
    'accounts/triage.json': JSON.stringify({v: 1, step: 'triage', account: 'claude-api', engine: 'claude'})});
  const s = await readState({env: {}, accounts, now: NOW, dataDir: dir, root: dir, get: async () => ({providers: []})});
  assert.equal(s.usage['codex-key'].monthUsd, 6);
  assert.equal(s.usage['claude-api'].monthUsd, 1.25);
  assert.deepEqual(s.order.codex, ['codex-default'], 'over its cap: never selected');
  assert.ok(s.alerts.some(a => a.kind === 'overCap' && a.account === 'codex-key' && a.window === 'monthlyUsd'));
});
