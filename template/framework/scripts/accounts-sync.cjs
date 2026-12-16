// Apply the account pool (project/accounts.yaml) to this project's OpenMausBot: one instance per
// account, named `acct-<id>`, and for every bot on a pooled engine its primary instance (first
// eligible account) and `fallback` (the rest of the pool, then entries a person set by hand).
// `<engine>-default` is OpenMausBot's own `claude`/`codex` instance: never created or removed here.
//
//   node accounts-sync.cjs plan            show what would change (writes nothing)
//   node accounts-sync.cjs apply           a person applies it, which also enables the hooks and the watcher
//   node accounts-sync.cjs apply --quiet   the bots.sh hooks: apply only once a person enabled the pool
//   node accounts-sync.cjs watch           the scheduled cap watcher: apply when the order or the bots changed
//   node accounts-sync.cjs status          the order and usage of every account (never a secret)
//   node accounts-sync.cjs login <id>      sign in a login account with the engine's own CLI
//   node accounts-sync.cjs localize <file> point a rendered team's routed bots at their accounts
// Without project/accounts.yaml every command is a no-op, unless instances.json still lists account
// instances (the file was removed): then the pool is only the default accounts, so every account is
// withdrawn (bots move back to the engine, instances and credential folders go, the map empties).
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const pool_ = require('./accounts.cjs');
const {materialize, forget, secretAccounts, accountDir, findCli, isDefault} = require('./account-env.cjs');

const ENGINES = ['claude', 'codex'];
const DRIVER_ENGINE = {claudeAgent: 'claude', codex: 'codex'};
const OWN_NAME = /^acct-([a-z][a-z0-9-]{1,30})$/;
const MAX_FALLBACK = 5;   // OpenMausBot refuses a longer fallback list
const LOCK_STALE_MS = 10 * 60 * 1000;

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const ENABLE = "accounts: run 'mise run accounts:sync' once to enable";

/** Why an account cannot back an OpenMausBot instance in 0.1.141, or null. */
function unsupported(a) {
  // OpenMausBot's only added Codex account is a ChatGPT plan it signs in itself; there is no
  // instance that runs Codex with an API key, so those accounts serve workflow steps only.
  if (a.engine === 'codex' && a.credential.type === 'secret') return 'Codex API keys cannot back an OpenMausBot bot (workflow steps only)';
  return null;
}

/**
 * Match accounts to OpenMausBot instances. Pure.
 *
 * @param {Account[]} accounts  load() result
 * @param {Object<string, string>} map  `${FYSO_DATA}/accounts/instances.json` {accountId: instanceId}
 * @param {{instanceId: string, displayName?: string, driverKind?: string}[]} instances  GET /api/instances
 * @returns {{map: Object<string,string>, pool: Pool, create: Account[], skip: {account: Account, reason: string}[],
 *   withdrawn: {id: string, instanceId: string}[]}}
 *   Pool = {instanceOf: {accountId: instanceId}, accountOf: {instanceId: accountId}, engineOf: {instanceId: engine}}:
 *   every instance the pool owns (withdrawn ones included, so routing moves bots off them).
 *   Map entries whose instance is gone are dropped; a lost map is rebuilt from `acct-<id>` names.
 */
function reconcile(accounts, map, instances) {
  const byId = new Map(instances.map(i => [i.instanceId, i]));
  const engineOfInstance = id => DRIVER_ENGINE[byId.get(id)?.driverKind];
  const next = {};
  for (const [id, inst] of Object.entries(isObj(map) ? map : {})) if (typeof inst === 'string' && engineOfInstance(inst)) next[id] = inst;
  const taken = new Set(Object.values(next));
  for (const i of instances) {
    const m = OWN_NAME.exec(i.displayName || '');
    if (!m || !DRIVER_ENGINE[i.driverKind] || taken.has(i.instanceId) || next[m[1]]) continue;
    next[m[1]] = i.instanceId;
    taken.add(i.instanceId);
  }
  const pool = {instanceOf: {}, accountOf: {}, engineOf: {}};
  for (const e of ENGINES) { pool.engineOf[e] = e; pool.accountOf[e] = `${e}-default`; }
  const known = new Set(accounts.map(a => a.id)), create = [], skip = [], withdrawn = [];
  for (const [id, inst] of Object.entries(next)) {
    const a = accounts.find(x => x.id === id);
    if (a && engineOfInstance(inst) !== a.engine) { delete next[id]; continue; }   // a name reused by another engine
    pool.engineOf[inst] = engineOfInstance(inst);
    pool.accountOf[inst] = id;
    if (!known.has(id)) withdrawn.push({id, instanceId: inst});
  }
  for (const a of accounts) {
    if (isDefault(a)) { pool.instanceOf[a.id] = a.engine; continue; }
    const reason = unsupported(a);
    if (reason) skip.push({account: a, reason});
    else if (next[a.id]) pool.instanceOf[a.id] = next[a.id];
    else create.push(a);
  }
  return {map: next, pool, create, skip, withdrawn};
}

const entry = f => ({instanceId: f.instanceId, model: f.model});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Where each bot on a pooled engine should run. Pure.
 *
 * @param {{id: string, name: string, modelSelection: {instanceId: string, model: string, effort?: string, variant?: string},
 *   fallback?: {instanceId: string, model: string}[]}[]} bots  GET /api/bots
 * @param {Account[]} accounts
 * @param {{usage: object}} state  readState() result
 * @param {Pool} [pool]  reconcile().pool; default: only the engines' own instances
 * @param {{keep?: boolean}} [opts]  `keep`: usage is unknown (stale), so a bot already on an instance of the
 *   chain keeps it as primary; only bots off the chain (a withdrawn instance) move
 * @returns {{changes: {bot: string, id: string, from: string, primary: {instanceId, model},
 *   fallback: {instanceId, model}[], dropped: {instanceId, model}[], body: object}[]}}
 *   `body` is the PATCH /api/bots/:id body: only `modelSelection` and/or `fallback`, whichever changed.
 *   Pool entries come first in `fallback`; entries the pool does not own follow; past 5, `dropped`.
 */
function routing(bots, accounts, state, pool, {keep = false} = {}) {
  pool = pool || {instanceOf: Object.fromEntries(ENGINES.map(e => [`${e}-default`, e])), accountOf: {}, engineOf: Object.fromEntries(ENGINES.map(e => [e, e]))};
  const chain = {};
  const isAcct = id => Boolean(pool.engineOf[id]) && !ENGINES.includes(id);
  for (const engine of ENGINES) {
    // An engine with no acct instance (live or withdrawn) is not pooled: its bots stay as they are.
    if (!Object.keys(pool.engineOf).some(id => isAcct(id) && pool.engineOf[id] === engine)) continue;
    const r = pool_.order(accounts, engine, state);
    let ids = r.eligible.map(a => pool.instanceOf[a.id]).filter(Boolean);
    // Nothing eligible has an instance: the selection's fallback, else the engine's own instance,
    // so a bot never stays on a withdrawn account.
    if (!ids.length) ids = [(r.fallback && pool.instanceOf[r.fallback.id]) || engine];
    chain[engine] = ids;
  }
  const changes = [];
  for (const b of bots || []) {
    const sel = b.modelSelection;
    if (!sel || !sel.model || !pool.engineOf[sel.instanceId]) continue;
    const engine = pool.engineOf[sel.instanceId], ids = chain[engine];
    if (!ids || !ids.length) continue;
    // Owned: any acct instance, and exactly this engine's own instance with the bot's model. Any other
    // entry (another model, another engine) was set by hand and is kept.
    const owned = f => isAcct(f.instanceId) || (f.instanceId === engine && f.model === sel.model);
    const chainIds = keep && ids.includes(sel.instanceId) ? [sel.instanceId, ...ids.filter(i => i !== sel.instanceId)] : ids;
    const pooled = chainIds.map(instanceId => ({instanceId, model: sel.model}));
    const all = [...pooled.slice(1), ...(b.fallback || []).filter(f => !owned(f)).map(entry)];
    const fallback = all.slice(0, MAX_FALLBACK), dropped = all.slice(MAX_FALLBACK);
    const primary = pooled[0], body = {};
    if (sel.instanceId !== primary.instanceId) {
      body.modelSelection = {instanceId: primary.instanceId, model: sel.model};
      if (sel.effort !== undefined) body.modelSelection.effort = sel.effort;
      if (sel.variant !== undefined) body.modelSelection.variant = sel.variant;
    }
    if (!same((b.fallback || []).map(entry), fallback)) body.fallback = fallback;
    if (!Object.keys(body).length) continue;
    changes.push({bot: b.name, id: b.id, from: sel.instanceId, primary, fallback, dropped, body});
  }
  return {changes};
}

/** One line per bot change and per dropped fallback entry. */
function planLines({changes = []}, pool = {accountOf: {}}) {
  const label = id => (pool.accountOf && pool.accountOf[id]) || (ENGINES.includes(id) ? `${id}-default` : id);
  // A pool entry (an account of the bot's engine, the bot's model) shows its account; an entry set by
  // hand (another engine or model, e.g. codex/gpt-5.5 on a Claude bot) keeps instance/model.
  const engineOf = id => (pool.engineOf && pool.engineOf[id]) || (ENGINES.includes(id) ? id : null);
  const fb = (f, c) => f.model === c.primary.model && engineOf(f.instanceId) && engineOf(f.instanceId) === engineOf(c.primary.instanceId)
    ? label(f.instanceId) : `${f.instanceId}/${f.model}`;
  const lines = [];
  for (const c of changes) {
    const head = c.from === c.primary.instanceId ? `stays on ${label(c.from)}` : `${label(c.from)} -> ${label(c.primary.instanceId)}`;
    lines.push(`bot "${c.bot}": ${head} (${c.primary.model}); fallback: ${c.fallback.map(f => fb(f, c)).join(', ') || 'none'}`);
    for (const d of c.dropped) lines.push(`bot "${c.bot}": drops fallback ${d.instanceId}/${d.model} (OpenMausBot keeps at most ${MAX_FALLBACK})`);
  }
  return lines;
}

// ---- team files: versioned copies name engines, live bots run on accounts ----

// OpenMausBot names added accounts `claude-<uuid>` / `chatgpt-<uuid>` (Codex).
const instanceEngine = id => (/^claude-/.test(id) ? 'claude' : /^chatgpt-/.test(id) ? 'codex' : null);
const splitModel = m => { const i = String(m).indexOf('/'); return i > 0 ? [m.slice(0, i), m.slice(i + 1)] : [null, m]; };

/**
 * Make an exported team machine-independent. Pure; changes `team` in place and returns it.
 * A model on a pool instance (`claude-<uuid>/m`, any instance in `map`) becomes `<engine>/m`, and
 * fallback entries the pool owns (pool instances, `<engine>/m` of the bot's own model) are dropped.
 *
 * @param {{defaults?: object, bots?: object[]}} team  parsed team file
 * @param {Object<string,string>} map  instances.json {accountId: instanceId}
 */
function portableTeam(team, map) {
  const owned = new Set(Object.values(isObj(map) ? map : {}).filter(v => typeof v === 'string' && instanceEngine(v)));
  for (const bot of [team && team.defaults, ...(team && Array.isArray(team.bots) ? team.bots : [])]) {
    if (!isObj(bot) || typeof bot.model !== 'string') continue;
    const [inst, model] = splitModel(bot.model);
    if (owned.has(inst)) bot.model = `${instanceEngine(inst)}/${model}`;
    if (!Array.isArray(bot.fallback)) continue;
    const [engine] = splitModel(bot.model);
    bot.fallback = bot.fallback.filter(f => {
      const [fi, fm] = typeof f === 'string' ? splitModel(f) : [f && f.instanceId, f && f.model];
      return !owned.has(fi) && !(fi === engine && ENGINES.includes(fi) && fm === model);
    });
    if (!bot.fallback.length) delete bot.fallback;
  }
  return team;
}

/**
 * The reverse, for applying or checking a team file against routed bots. Pure; in place.
 * A declared `<engine>/m` whose live bot (same name, same team) runs `m` on a pool instance of that
 * engine is written as that instance, so `team apply` keeps the bot on its account and `--check`
 * sees no drift. A changed model is left alone (the next sync routes it again).
 *
 * @returns {number} entries rewritten
 */
function localizeTeam(team, bots, map) {
  const owned = new Set(Object.values(isObj(map) ? map : {}).filter(v => typeof v === 'string' && instanceEngine(v)));
  let n = 0;
  for (const entry of team && Array.isArray(team.bots) ? team.bots : []) {
    if (!isObj(entry) || typeof entry.model !== 'string') continue;
    const [engine, model] = splitModel(entry.model);
    if (!ENGINES.includes(engine)) continue;
    const live = (bots || []).find(b => b.name === entry.name && (!entry.team || b.section === entry.team));
    const sel = live && live.modelSelection;
    if (!sel || !owned.has(sel.instanceId) || instanceEngine(sel.instanceId) !== engine || sel.model !== model) continue;
    entry.model = `${sel.instanceId}/${model}`;
    n++;
  }
  return n;
}

// ---- runtime ----

function readJson(file) { try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return isObj(v) ? v : {}; } catch { return {}; } }
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', {mode: 0o600});
  fs.renameSync(tmp, file);
}
const mapFile = dataDir => path.join(dataDir, 'accounts', 'instances.json');
const authFile = dataDir => path.join(dataDir, 'accounts', 'authorized');   // a person ran `accounts:sync` once
const isAuthorized = dataDir => fs.existsSync(authFile(dataDir));
function authorize(dataDir) {
  fs.mkdirSync(path.dirname(authFile(dataDir)), {recursive: true, mode: 0o700});
  fs.writeFileSync(authFile(dataDir), `${new Date().toISOString()}\n`, {mode: 0o600});
}
const hasFile = root => fs.existsSync(path.join(root, 'project', 'accounts.yaml'));
/** 'file' (accounts.yaml), 'removed' (no file, account instances left to withdraw) or null (no pool). */
const poolKind = (root, dataDir) => hasFile(root) ? 'file' : dataDir && Object.keys(readJson(mapFile(dataDir))).length ? 'removed' : null;
/** The declared pool; without the file only the default accounts, so every account instance is withdrawn. */
const loadPool = (root, secrets) => hasFile(root) ? pool_.load({root, secrets}) : {accounts: pool_.defaultAccounts(), errors: []};
const cliFile = dataDir => path.join(dataDir, 'accounts', 'cli.json');   // {instanceId: wrapper set by us}

/** Secrets of secrets.enc.yaml, decrypted on demand with sops like lib.sh `project_secret`. */
function sopsSecrets(root, env = process.env) {
  const file = path.join(root, 'secrets.enc.yaml'), cache = new Map();
  let names = null;
  // A missing file holds no secrets; an unreadable one throws, so Biz accounts never look withdrawn by mistake.
  const list = () => {
    if (names) return names;
    if (!fs.existsSync(file)) return (names = []);
    const doc = require('./which.cjs').yaml().parse(fs.readFileSync(file, 'utf8')) || {};
    return (names = Object.keys(doc).filter(k => k !== 'sops'));
  };
  return {
    names: list,
    get(name) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !list().includes(name)) return undefined;
      if (!cache.has(name)) {
        const key = env.MISE_SOPS_AGE_KEY_FILE || env.SOPS_AGE_KEY_FILE || path.join(os.homedir(), '.config', 'mise', 'age.txt');
        // stderr is dropped: the value never reaches a log through an error.
        cache.set(name, execFileSync('sops', ['decrypt', '--extract', `["${name}"]`, file],
          {cwd: root, env: {...env, SOPS_AGE_KEY_FILE: key}, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000}));
      }
      return cache.get(name);
    },
  };
}

function client(port) {
  const call = async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}${p}`, {
      method, headers: body === undefined ? {} : {'content-type': 'application/json'},
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000),
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    return {status: res.status, ok: res.ok, data};
  };
  return {
    call,
    async get(p) {
      const r = await call('GET', p);
      if (!r.ok) throw new Error(`OpenMausBot ${p.split('?')[0]}: HTTP ${r.status}`);
      return r.data;
    },
  };
}
const why = r => `HTTP ${r.status}${r.data && typeof r.data.error === 'string' ? `: ${r.data.error.slice(0, 200)}` : ''}`;

/**
 * Plan usage does not report every instance (an added ChatGPT account is missing until it is used):
 * an instance OpenMausBot itself reports as not signed in makes its account signed out. Updates
 * `state.usage`, `state.order` and `state.alerts` in place.
 */
function signedOutInstances(state, accounts, pool, instances) {
  const byId = new Map(instances.map(i => [i.instanceId, i]));
  let changed = false;
  for (const a of accounts) {
    const i = byId.get(pool.instanceOf[a.id]), u = state.usage[a.id];
    if (!i || !u || !i.snapshot || i.snapshot.authenticated !== false || u.signedIn === false) continue;
    u.signedIn = false;
    changed = true;
  }
  if (!changed) return;
  state.alerts = [];
  for (const engine of ENGINES) {
    const r = pool_.order(accounts, engine, state);
    state.order[engine] = r.eligible.map(a => a.id);
    state.alerts.push(...r.alerts);
  }
}

const IDLE = ['accounts: no changes', 'accounts: order unchanged', 'no project/accounts.yaml: nothing to sync'];

/**
 * Remove the credentials of withdrawn accounts that have no instance: workflow steps write them too, and
 * Codex API accounts never get one. It does not wait for the person's first sync, but it needs
 * OpenMausBot's instance list: a lost instances.json does not prove there is no instance (reconcile finds
 * it by its `acct-<id>` name), so without an answer everything is kept for a later run.
 * Skipped on load errors, like the instance removal. An account with an instance is left to syncOnce.
 */
async function pruneSecrets({root, dataDir, port, secrets}) {
  const onDisk = secretAccounts(dataDir);
  if (!onDisk.length) return [];
  const {accounts, errors} = loadPool(root, secrets);
  if (errors.length) return [];
  const gone = onDisk.filter(id => !accounts.some(a => a.id === id));
  if (!gone.length) return [];
  let instances;
  try { instances = (await client(port).get('/api/instances')).instances; } catch { return []; }
  if (!Array.isArray(instances)) return [];
  const {map} = reconcile(accounts, readJson(mapFile(dataDir)), instances);
  return gone.filter(id => !map[id] && forget(dataDir, id))
    .map(id => `removed the credential of ${id} (account withdrawn)`);
}

/** `run` after pruneSecrets, reporting what was removed. */
async function withPrune(o, run) {
  const removed = await pruneSecrets(o);
  const out = await run(o);
  if (!removed.length) return out;
  const {noop, ...rest} = out;
  return {...rest, lines: [...removed, ...out.lines.filter(l => !IDLE.includes(l))]};
}

/**
 * Plan or apply the pool against OpenMausBot.
 *
 * @param {{mode: 'plan'|'apply', root: string, dataDir: string, port: number|string,
 *   secrets?: {get, names}, cli?: {claude?: string, codex?: string}, now?: Date,
 *   authorize?: boolean, requireAuthorization?: boolean}} o
 *   `authorize`: a person runs this apply; it records `${dataDir}/accounts/authorized`.
 *   `requireAuthorization`: an automatic apply (bots.sh hooks); without that record it only prints how to enable.
 * @returns {Promise<{lines: string[], notes: string[], errors: string[], pending: string[], noop?: true, unauthorized?: true}>}
 *   `lines`: what changed (or would); `notes`: accounts the pool cannot use for bots. Lines, notes
 *   and errors carry ids, names and HTTP statuses only, never a credential.
 */
async function sync(o) {
  return o.mode === 'apply' ? withPrune(o, syncPool) : syncPool(o);
}

async function syncPool(o) {
  if (!poolKind(o.root, o.dataDir)) return {noop: true, lines: ['no project/accounts.yaml: nothing to sync'], notes: [], errors: [], pending: []};
  if (o.mode !== 'apply') return syncOnce(o);
  if (o.authorize) authorize(o.dataDir);
  else if (o.requireAuthorization && !isAuthorized(o.dataDir)) return {lines: [ENABLE], notes: [], errors: [], pending: [], unauthorized: true};
  // One apply at a time (bots:apply, up and the watcher may overlap): two would create an instance twice.
  const lock = path.join(o.dataDir, 'accounts', 'sync.lock');
  fs.mkdirSync(path.dirname(lock), {recursive: true, mode: 0o700});
  try { if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmSync(lock, {force: true}); } catch { /* no lock */ }
  try { fs.writeFileSync(lock, String(process.pid), {flag: 'wx', mode: 0o600}); }
  catch { return {lines: ['accounts: another sync is running; skipped'], notes: [], errors: [], pending: [], skipped: true}; }
  try { return await syncOnce(o); } finally { fs.rmSync(lock, {force: true}); }
}

async function syncOnce({mode = 'plan', root, dataDir, port, secrets, cli = {}, now = new Date()}) {
  const apply = mode === 'apply', omb = client(port), lines = [], errors = [], pending = [];
  const {accounts, errors: loadErrors} = loadPool(root, secrets);
  errors.push(...loadErrors);
  const instances = (await omb.get('/api/instances')).instances || [];
  const r = reconcile(accounts, readJson(mapFile(dataDir)), instances), {pool} = r;
  const map = r.map, cliSet = readJson(cliFile(dataDir));
  const saveMap = () => writeJson(mapFile(dataDir), map);
  if (apply && !same(map, readJson(mapFile(dataDir)))) saveMap();
  const own = (id, inst, engine) => { pool.instanceOf[id] = inst; pool.accountOf[inst] = id; pool.engineOf[inst] = engine; };

  const notes = r.skip.map(s => `skip ${s.account.id}: ${s.reason}`);
  for (const a of r.create) {
    const kind = a.credential.type === 'secret' ? 'secret' : 'login';
    if (!apply) { own(a.id, `acct-${a.id}`, a.engine); lines.push(`create instance acct-${a.id} (${a.engine}, ${kind})`); continue; }
    try {
      materialize(a, {dataDir, secrets});
      const res = a.engine === 'claude'
        ? await omb.call('POST', '/api/instances/claude-accounts', {displayName: `acct-${a.id}`, configDir: accountDir(dataDir, a.id)})
        : await omb.call('POST', '/api/instances/chatgpt-accounts', {displayName: `acct-${a.id}`});
      if (res.status === 409) { pending.push(a.id); lines.push(`create instance acct-${a.id}: pending (busy), retried next run`); continue; }
      if (!res.ok || !res.data || typeof res.data.instanceId !== 'string') { errors.push(`create instance acct-${a.id}: ${why(res)}`); continue; }
      map[a.id] = res.data.instanceId;
      saveMap();
      own(a.id, res.data.instanceId, a.engine);
      lines.push(`created instance acct-${a.id} (${a.engine}, ${kind})`);
    } catch (e) { errors.push(e.message); }
  }

  // Secret Claude accounts run through their wrapper (OpenMausBot has no API for an instance's environment).
  for (const a of accounts) {
    const inst = pool.instanceOf[a.id];
    if (isDefault(a) || !inst || (apply && !map[a.id])) continue;
    const wrapped = a.engine === 'claude' && a.credential.type === 'secret';
    if (!apply) { if (wrapped && !cliSet[inst]) lines.push(`set acct-${a.id} to run through its credential wrapper`); continue; }
    try {
      const real = wrapped ? cli.claude : undefined;
      if (wrapped && !real) throw new Error(`account ${a.id}: the claude CLI was not found on PATH`);
      const {bin} = materialize(a, {dataDir, secrets, cli: real});
      if (!wrapped) {
        // No longer a secret account: back to the instance's own executable (the wrapper is gone).
        if (!cliSet[inst]) continue;
        const res = await omb.call('PATCH', `/api/instances/${encodeURIComponent(inst)}`, {cli: ''});
        if (res.status === 409) { pending.push(a.id); delete pool.instanceOf[a.id]; lines.push(`acct-${a.id}: credential wrapper removal pending (busy), retried next run`); continue; }
        if (!res.ok) { delete pool.instanceOf[a.id]; errors.push(`acct-${a.id}: removing its credential wrapper failed (${why(res)})`); continue; }
        delete cliSet[inst];
        writeJson(cliFile(dataDir), cliSet);
        lines.push(`acct-${a.id} no longer runs through a credential wrapper`);
        continue;
      }
      if (cliSet[inst] === bin) continue;
      const res = await omb.call('PATCH', `/api/instances/${encodeURIComponent(inst)}`, {cli: bin});
      if (res.status === 409) { pending.push(a.id); delete pool.instanceOf[a.id]; lines.push(`acct-${a.id}: credential wrapper pending (busy), retried next run`); continue; }
      if (!res.ok) { delete pool.instanceOf[a.id]; errors.push(`acct-${a.id}: setting its credential wrapper failed (${why(res)})`); continue; }
      cliSet[inst] = bin;
      writeJson(cliFile(dataDir), cliSet);
      lines.push(`acct-${a.id} runs through its credential wrapper`);
    } catch (e) {
      // Not runnable now (secret unreadable, no CLI): keep bots off it this run.
      if (!cliSet[inst]) delete pool.instanceOf[a.id];
      errors.push(e.message);
    }
  }

  const state = await pool_.readState({env: {FYSO_OMB_PORT: port}, accounts, now, get: p => omb.get(p), dataDir, root});
  const fresh = apply && r.create.length ? (await omb.get('/api/instances')).instances || [] : instances;
  signedOutInstances(state, accounts, pool, fresh);
  // Usage unknown (stale): the last good state stays, and no bot is moved off an account it may still use.
  if (apply && !state.stale) pool_.writeState(dataDir, state);
  const bots = (await omb.get('/api/bots?messages=0')).bots || [];
  const {changes} = routing(bots, accounts, state, pool, {keep: Boolean(state.stale)});
  const described = planLines({changes}, pool);
  let failed = false;
  if (!apply) lines.push(...described);
  else {
    for (const c of changes) {
      const res = await omb.call('PATCH', `/api/bots/${encodeURIComponent(c.id)}`, c.body);
      const text = planLines({changes: [c]}, pool);
      if (res.status === 409) { pending.push(c.bot); lines.push(`bot "${c.bot}": pending (busy), retried next run`); }
      else if (!res.ok) { failed = true; errors.push(`bot "${c.bot}": routing failed (${why(res)})`); }
      else lines.push(...text);
    }
  }

  // A withdrawn account (removed, or frozen in Biz): bots were moved above; its instance goes once
  // nothing uses it, and a secret account's directory with it. Skipped when loading had errors, so an
  // unreadable secret never removes a working account, and when any bot could not be moved.
  for (const w of r.withdrawn) {
    if (!apply) { lines.push(`remove instance acct-${w.id} (account withdrawn)`); continue; }
    // Bots not moved off yet (busy, failed): removing now would strand them; retry next run.
    if (loadErrors.length || pending.length || failed) continue;
    const res = await omb.call('DELETE', `/api/instances/${encodeURIComponent(w.instanceId)}`);
    if (res.status === 409) { lines.push(`acct-${w.id}: withdrawn, still in use; removed on a later run`); continue; }
    if (!res.ok && res.status !== 404) { errors.push(`remove instance acct-${w.id}: ${why(res)}`); continue; }
    delete map[w.id];
    saveMap();
    if (cliSet[w.instanceId]) { delete cliSet[w.instanceId]; writeJson(cliFile(dataDir), cliSet); }
    forget(dataDir, w.id);
    lines.push(`removed instance acct-${w.id} (account withdrawn)`);
  }
  if (!lines.length) lines.push('accounts: no changes');
  return {lines, notes, errors, pending};
}

// ---- cap watcher ----

const stateFile = dataDir => path.join(dataDir, 'accounts', 'state.json');
const pendingFile = dataDir => path.join(dataDir, 'accounts', 'pending.json');   // {pending: [...]}: left for the next watch

/**
 * One tick of the cap watcher: read the usage, and apply the routing only when the eligible order
 * differs from the one in the previous state.json, an earlier apply left something pending, an account
 * has no instance yet, the live bots differ from the routing (a hand edit, a Biz resync) or a withdrawn
 * instance is left. Withdrawn accounts without an instance lose their credential on any tick where
 * OpenMausBot lists its instances. A state
 * built without usage data (`stale`) never applies and never replaces the last good state. Nothing
 * happens until a person ran `accounts:sync` once.
 *
 * @param {{root: string, dataDir: string, port: number|string, secrets?: object, cli?: object, now?: Date}} o
 * @returns {Promise<{lines: string[], notes: string[], errors: string[], pending: string[], noop?: true}>}
 */
async function watch(o) {
  return withPrune(o, watchPool);
}

async function watchPool({root, dataDir, port, secrets, cli, now = new Date()}) {
  if (!poolKind(root, dataDir)) return {noop: true, lines: [], notes: [], errors: [], pending: []};
  if (!isAuthorized(dataDir)) return {lines: [ENABLE], notes: [], errors: [], pending: [], unauthorized: true};
  const unchanged = {lines: ['accounts: order unchanged'], notes: [], errors: [], pending: []};
  const omb = client(port);
  const {accounts, errors: loadErrors} = loadPool(root, secrets);
  const previous = readJson(stateFile(dataDir)).order;
  const owed = readJson(pendingFile(dataDir)).pending;
  const retry = Array.isArray(owed) && owed.length > 0;
  let state, instances;
  try {
    instances = (await omb.get('/api/instances')).instances || [];
    state = await pool_.readState({env: {FYSO_OMB_PORT: port}, accounts, now, get: p => omb.get(p), dataDir, root, maxAgeMs: 0});
  } catch { return unchanged; }
  if (state.stale) return unchanged;
  // Compare what a sync would act on: an instance OpenMausBot reports as signed out is out of the order.
  const rec = reconcile(accounts, readJson(mapFile(dataDir)), instances);
  signedOutInstances(state, accounts, rec.pool, instances);
  const changed = !isObj(previous) || !same(previous, state.order);
  pool_.writeState(dataDir, state);
  // An instance still to create (busy or failed on a person-run sync, which leaves no pending marker).
  let drift = rec.create.length > 0;
  if (!changed && !retry && !drift) {
    try {
      const bots = (await omb.get('/api/bots?messages=0')).bots || [];
      drift = routing(bots, accounts, state, rec.pool).changes.length > 0 || (rec.withdrawn.length > 0 && !loadErrors.length);
    } catch { return unchanged; }
  }
  if (!changed && !retry && !drift) return unchanged;
  // The new state is written, so the change is only owed through this marker: leave it before applying, so a throw cannot lose it.
  writeJson(pendingFile(dataDir), {pending: ['retry']});
  const out = await sync({mode: 'apply', root, dataDir, port, secrets, cli, now});
  // Whatever did not land (busy bots, a failed call, a sync already running) is retried next run.
  const left = [...out.pending, ...(out.errors.length || out.skipped ? ['retry'] : [])];
  if (left.length) writeJson(pendingFile(dataDir), {pending: left});
  else fs.rmSync(pendingFile(dataDir), {force: true});
  return out;
}

// ---- status and login ----

const pct = (u, w, cap) => {
  const v = u && u[w] && typeof u[w].usedPercent === 'number' ? `${u[w].usedPercent}%` : '?';
  return `${v}${cap !== undefined ? `/${cap}%` : ''}`;
};

async function status({root, dataDir, port, secrets}) {
  if (!hasFile(root)) return ['no project/accounts.yaml: each engine uses its current login'];
  const {accounts, errors} = pool_.load({root, secrets});
  const omb = client(port);
  const state = await pool_.readState({env: {FYSO_OMB_PORT: port}, accounts, dataDir, root, get: p => omb.get(p)});
  const map = readJson(mapFile(dataDir)), lines = [];
  for (const engine of ENGINES) {
    const r = pool_.order(accounts, engine, state), first = r.eligible[0] || r.fallback;
    lines.push(`${engine}: ${r.eligible.map(a => a.id).join(' > ') || 'no account under its cap'}`);
    for (const a of r.ordered) {
      const u = state.usage[a.id] || {};
      const st = u.signedIn === false ? 'signed out' : first && first.id === a.id ? 'active' : r.eligible.includes(a) ? 'backup' : 'over cap';
      const usage = a.kind === 'api'
        ? `month $${typeof u.monthUsd === 'number' ? u.monthUsd.toFixed(2) : '?'}/$${a.cap.monthlyUsd}`
        : `5h ${pct(u, 'fiveHour', a.cap.fiveHour)}  week ${pct(u, 'weekly', a.cap.weekly)}`;
      const inst = isDefault(a) ? engine : map[a.id] ? `acct-${a.id}` : unsupported(a) ? 'workflows only' : 'no instance yet';
      lines.push(`  ${a.id}  ${a.origin} ${a.kind}  priority ${a.priority}  ${st}  ${usage}  [${inst}]`);
    }
  }
  for (const a of state.alerts) lines.push(`alert: ${a.kind} ${a.account}${a.window ? ` (${a.window})` : ''}`);
  if (state.stale) lines.push('usage unknown: OpenMausBot plan usage was not available');
  if (!isAuthorized(dataDir)) lines.push(`routing not enabled yet: run 'mise run accounts:sync' once`);
  for (const e of errors) lines.push(`error: ${e}`);
  return lines;
}

const CLAUDE_ENV = ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CONFIG_DIR'];

async function login(id, {root, dataDir, port}) {
  const {accounts} = pool_.load({root});
  const a = accounts.find(x => x.id === id);
  if (!a) throw new Error(`unknown account ${id || '(none)'}: use one declared in project/accounts.yaml`);
  if (isDefault(a)) throw new Error(`${id} is the engine's current login: use 'mise run auth'`);
  if (a.credential.type !== 'login') throw new Error(`${id} uses the secret ${a.credential.name}: set it with 'mise run secrets'`);
  const cli = findCli(a.engine);
  if (!cli) throw new Error(`the ${a.engine} CLI was not found on PATH`);
  const {dir} = materialize(a, {dataDir});
  const env = {...process.env};
  if (a.engine === 'claude') {
    for (const k of CLAUDE_ENV) delete env[k];
    env.CLAUDE_CONFIG_DIR = dir;
    const r = spawnSync(cli, ['auth', 'login'], {stdio: 'inherit', env});
    if (r.status !== 0) throw new Error('claude sign-in did not finish');
    console.log(`${id}: signed in. Run 'mise run accounts:sync' to route bots to it.`);
    return;
  }
  delete env.OPENAI_API_KEY;
  env.CODEX_HOME = dir;
  const r = spawnSync(cli, ['login', '--device-auth'], {stdio: 'inherit', env});
  if (r.status !== 0) throw new Error('codex sign-in did not finish');
  console.log(`${id}: signed in for workflow steps.`);
  // OpenMausBot keeps a ChatGPT account's sign-in itself: the bots need their own consent.
  const inst = readJson(mapFile(dataDir))[id];
  if (!inst) { console.log(`Run 'mise run accounts:sync', then 'mise run accounts:login ${id}' again so bots can use it.`); return; }
  const omb = client(port);
  const start = await omb.call('POST', `/api/instances/${encodeURIComponent(inst)}/auth/start`, {});
  const flow = start.data && start.data.auth;
  if (!start.ok || !flow) throw new Error(`OpenMausBot sign-in for acct-${id} could not start (${why(start)})`);
  if (flow.phase === 'succeeded') { console.log(`acct-${id}: bots can use it.`); return; }
  console.log(`To let the bots use ${id}, open this link on this computer and continue with ChatGPT:\n${flow.authorizationUrl || flow.verificationUri || ''}`);
  for (let i = 0; i < 300; i++) {
    await new Promise(res => setTimeout(res, 2000));
    const s = await omb.call('GET', `/api/instances/${encodeURIComponent(inst)}/auth/status?flowId=${encodeURIComponent(flow.flowId || '')}`);
    const phase = s.data && s.data.auth && s.data.auth.phase;
    if (phase && phase !== 'waiting') {
      if (phase !== 'succeeded') throw new Error(`OpenMausBot sign-in for acct-${id}: ${phase}`);
      console.log(`acct-${id}: bots can use it.`);
      return;
    }
  }
  throw new Error(`OpenMausBot sign-in for acct-${id} timed out`);
}

async function main(argv) {
  const [cmd, ...rest] = argv, quiet = rest.includes('--quiet');
  const env = process.env, root = env.FYSO_ROOT || process.cwd(), dataDir = env.FYSO_DATA, port = env.FYSO_OMB_PORT;
  if (!dataDir || !port) throw new Error('FYSO_DATA and FYSO_OMB_PORT must be set (run through mise)');
  const secrets = sopsSecrets(root, env);
  if (cmd === 'plan' || cmd === 'apply') {
    // A person's `accounts:sync` enables the pool; the bots.sh hooks (--quiet) wait for it.
    const auth = cmd === 'apply' ? (quiet ? {requireAuthorization: true} : {authorize: true}) : {};
    const out = await sync({mode: cmd, root, dataDir, port, secrets, cli: {claude: findCli('claude', env), codex: findCli('codex', env)}, ...auth});
    if (!quiet) for (const l of out.notes) console.log(l);
    for (const l of out.lines) if (!quiet || !(out.noop || l === 'accounts: no changes')) console.log(l);
    for (const e of out.errors) console.error(`accounts: ${e}`);
    return out.errors.length ? 1 : 0;
  }
  if (cmd === 'watch') {
    const out = await watch({root, dataDir, port, secrets, cli: {claude: findCli('claude', env), codex: findCli('codex', env)}});
    for (const l of out.lines) console.log(l);
    for (const e of out.errors) console.error(`accounts: ${e}`);
    return out.errors.length ? 1 : 0;
  }
  if (cmd === 'localize') {
    // bots.sh: keep routed bots on their accounts when a team file is applied or checked.
    // Without the file every account is withdrawn: the team file's engine models are what bots go back to.
    const file = rest[0], map = readJson(mapFile(dataDir));
    if (!file || !hasFile(root) || !Object.keys(map).length) return 0;
    const team = JSON.parse(fs.readFileSync(file, 'utf8'));
    const bots = (await client(port).get('/api/bots?messages=0')).bots || [];
    if (localizeTeam(team, bots, map)) fs.writeFileSync(file, JSON.stringify(team));
    return 0;
  }
  if (cmd === 'status') { for (const l of await status({root, dataDir, port, secrets})) console.log(l); return 0; }
  if (cmd === 'login') { await login(rest.find(a => !a.startsWith('--')), {root, dataDir, port}); return 0; }
  throw new Error('usage: accounts-sync.cjs plan|apply [--quiet]|watch|status|login <id>|localize <rendered team>');
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; })
    .catch(e => { console.error(`accounts: ${e.message}`); process.exitCode = 1; });
}

module.exports = {routing, reconcile, planLines, sync, watch, status, authorize, isAuthorized, sopsSecrets, portableTeam, localizeTeam, readInstanceMap: dataDir => readJson(mapFile(dataDir))};
