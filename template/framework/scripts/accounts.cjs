// Account pool declaration: reads project/accounts.yaml, adds the implicit default
// logins and merges the organization's shared (Biz) accounts. Pure: it never writes and
// never returns or logs a secret value (a Biz account only carries the secret's NAME).
'use strict';
const fs = require('node:fs'), path = require('node:path');

const ID = /^[a-z][a-z0-9-]{1,30}$/;
const ENGINES = ['claude', 'codex'];
const KINDS = ['subscription', 'api'];
const SHARED_PREFIX = 'ACCOUNT_SHARED_';
const DEFAULT_BIZ_PRIORITY = 100;

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const num = v => typeof v === 'number' && Number.isFinite(v);

/** Validate `cap`; returns {cap} or {error: string} (no values echoed). */
function checkCap(cap, id) {
  if (cap == null) return {cap: {}};
  if (!isObj(cap)) return {error: `account ${id} cap must be a mapping`};
  const out = {};
  for (const [k, v] of Object.entries(cap)) {
    if (k === 'fiveHour' || k === 'weekly') {
      if (!num(v) || v < 0 || v > 100) return {error: `account ${id} cap.${k} must be a percent from 0 to 100`};
    } else if (k === 'monthlyUsd') {
      if (!num(v) || v <= 0) return {error: `account ${id} cap.monthlyUsd must be a positive number`};
    } else return {error: `account ${id} has unknown cap key ${k}`};
    out[k] = v;
  }
  return {cap: out};
}

/** Common checks for one declared account; returns {account} (credential still unset) or {error}. */
function checkCommon(raw, origin, defaultPriority) {
  if (!isObj(raw)) return {error: 'each account must be a mapping'};
  const id = raw.id;
  if (typeof id !== 'string' || !ID.test(id)) return {error: `invalid account id ${typeof id === 'string' ? id : '(missing)'}: use ${ID}`};
  if (!ENGINES.includes(raw.engine)) return {error: `account ${id} engine must be claude or codex`};
  if (!KINDS.includes(raw.kind)) return {error: `account ${id} kind must be subscription or api`};
  const priority = raw.priority === undefined && defaultPriority !== undefined ? defaultPriority : raw.priority;
  if (!num(priority)) return {error: `account ${id} needs a numeric priority`};
  const {cap, error} = checkCap(raw.cap, id);
  if (error) return {error};
  if (raw.kind === 'api' && cap.monthlyUsd == null) return {error: `api account ${id} needs cap.monthlyUsd`};
  return {account: {id, engine: raw.engine, kind: raw.kind, origin, priority, cap}};
}

function localAccount(raw) {
  const r = checkCommon(raw, 'local');
  if (r.error) return r;
  const id = r.account.id, c = raw.credential;
  if (c === 'login') {
    if (r.account.kind === 'api') return {error: `api account ${id} needs a secret credential`};
    r.account.credential = {type: 'login'};
  } else if (isObj(c) && typeof c.secret === 'string' && c.secret) {
    r.account.credential = {type: 'secret', name: c.secret};
  } else return {error: `account ${id} credential must be login or {secret: NAME}`};
  return r;
}

function bizAccount(name, rawValue) {
  let raw;
  try { raw = JSON.parse(rawValue); } catch { return {error: `shared account secret ${name} is not valid JSON`}; }
  const r = checkCommon(raw, 'biz', 0);
  if (r.error) return {error: `shared account secret ${name}: ${r.error}`};
  if (typeof raw.credential !== 'string' || !raw.credential) return {error: `shared account secret ${name} needs a credential string`};
  const own = r.account.priority;
  if (!Number.isInteger(own) || own < 0 || own > 999) return {error: `shared account secret ${name} priority must be an integer from 0 to 999`};
  if (raw.engine === 'codex' && raw.kind === 'subscription') return {error: 'shared codex accounts must be API keys'};
  r.account.credential = {type: 'secret', name};
  return r;
}

/** The implicit `<engine>-default` accounts: each engine's current login, priority 0. */
function defaultAccounts() {
  return ENGINES.map(engine => ({id: `${engine}-default`, engine, kind: 'subscription', origin: 'default', priority: 0, cap: {}, credential: {type: 'login', dir: null}}));
}

/**
 * Load the account pool declaration.
 *
 * @param {object} opts
 * @param {string} opts.root  project root; the file is `<root>/project/accounts.yaml`
 * @param {{get(name: string): (string|undefined), names(): string[]}} [opts.secrets]
 *   Secret store, injected. `names()` lists secret names (used to find `ACCOUNT_SHARED_*`);
 *   `get(name)` returns the value. Values are read only here, to validate shared
 *   accounts, and never leave this module.
 * @returns {{accounts: Account[], errors: string[]}}
 *   Account = {id, engine: 'claude'|'codex', kind: 'subscription'|'api', origin: 'local'|'biz'|'default',
 *   priority: number, cap: {fiveHour?, weekly?, monthlyUsd?},
 *   credential: {type: 'login', dir?: null} | {type: 'secret', name: string}}.
 *   `dir: null` on a default account means "the engine's current login". Biz accounts get
 *   priority `biz.priority + own/1000`. No file: `{accounts: [], errors: []}`.
 *   Accounts with errors are left out; the rest still load. Result is sorted by priority (stable).
 */
function load({root, secrets} = {}) {
  const file = path.join(root, 'project', 'accounts.yaml');
  if (!fs.existsSync(file)) return {accounts: [], errors: []};
  const errors = [], accounts = [], seen = new Set();
  let doc;
  try { doc = require('./which.cjs').yaml().parse(fs.readFileSync(file, 'utf8')) || {}; }
  catch (e) { return {accounts: [], errors: [`project/accounts.yaml is not valid YAML: ${String(e.message).split('\n')[0]}`]}; }
  if (!isObj(doc)) return {accounts: [], errors: ['project/accounts.yaml must be a mapping']};
  if (doc.accounts != null && !Array.isArray(doc.accounts)) errors.push('accounts must be a list');
  // A store that lists its names (secrets.enc.yaml) rejects a local secret it does not hold, so bots and
  // workflow steps both skip the account. An empty list counts; no store at all (monitoring) does not check.
  let listed = null;
  try { if (secrets && typeof secrets.names === 'function') { const n = secrets.names(); if (Array.isArray(n)) listed = new Set(n); } }
  catch { /* unreadable store: the Biz pass below reports it */ }

  for (const raw of Array.isArray(doc.accounts) ? doc.accounts : []) {
    const r = localAccount(raw);
    if (r.error) { errors.push(r.error); continue; }
    if (seen.has(r.account.id)) { errors.push(`duplicate account id ${r.account.id}`); continue; }
    const c = r.account.credential;
    if (listed && c.type === 'secret' && !listed.has(c.name)) { errors.push(`account ${r.account.id}: secret ${c.name} is not in secrets.enc.yaml`); continue; }
    seen.add(r.account.id);
    accounts.push(r.account);
  }

  for (const a of defaultAccounts()) {
    if (seen.has(a.id)) continue;
    seen.add(a.id);
    accounts.push(a);
  }

  const biz = isObj(doc.biz) ? doc.biz : {};
  if (biz.use !== false && secrets && typeof secrets.names === 'function') {
    const base = num(biz.priority) ? biz.priority : DEFAULT_BIZ_PRIORITY;
    for (const name of secrets.names().filter(n => n.startsWith(SHARED_PREFIX)).sort()) {
      let value;
      try { value = secrets.get(name); } catch { errors.push(`shared account secret ${name} could not be read`); continue; }
      const r = bizAccount(name, value);
      if (r.error) { errors.push(r.error); continue; }
      if (seen.has(r.account.id)) { errors.push(`shared account secret ${name}: duplicate account id ${r.account.id}`); continue; }
      seen.add(r.account.id);
      r.account.priority = Math.round((base + r.account.priority / 1000) * 1e6) / 1e6;
      accounts.push(r.account);
    }
  }
  return {accounts: accounts.map((a, i) => [a, i]).sort((x, y) => x[0].priority - y[0].priority || x[1] - y[1]).map(x => x[0]), errors};
}

const WINDOWS = ['fiveHour', 'weekly'];
const isoMs = t => { const n = typeof t === 'string' ? Date.parse(t) : NaN; return Number.isNaN(n) ? null : n; };

/** Eligibility of one account: {skip: false} or {skip: true, alert?: Alert}. */
function check(a, u) {
  if (u.signedIn === false) return {skip: true, alert: {kind: 'signedOut', account: a.id}};
  if (u.held === true) return {skip: true};
  if (a.kind === 'api') {
    const cap = a.cap.monthlyUsd;
    if (cap !== undefined && (u.monthUsd ?? 0) < cap) return {skip: false};
    return {skip: true, alert: {kind: 'overCap', account: a.id, window: 'monthlyUsd'}};
  }
  for (const w of WINDOWS) {
    const cap = a.cap[w] ?? 100, used = u[w] && u[w].usedPercent;
    if (typeof used === 'number' && used >= cap) return {skip: true, alert: {kind: 'overCap', account: a.id, window: w}};
  }
  return {skip: false};
}

/** Earliest known reset (ms) across an account's windows, or null. */
function earliestReset(u) {
  const ts = WINDOWS.map(w => u[w] && isoMs(u[w].resetsAt)).filter(t => typeof t === 'number');
  return ts.length ? Math.min(...ts) : null;
}

/**
 * Order one engine's accounts for selection. Pure.
 *
 * @param {Account[]} accounts  result of load(), already sorted by priority
 * @param {'claude'|'codex'} engine
 * @param {{usage: Object<string, {fiveHour?: {usedPercent: number|null, resetsAt: string|null},
 *   weekly?: object, monthUsd?: number|null, signedIn?: boolean, held?: boolean}>}} state
 *   A missing usage entry means every value unknown, signed in, not held.
 * @returns {{ordered: Account[], eligible: Account[], alerts: Alert[], fallback: Account|null}}
 *   Alert = {kind: 'overCap'|'allOverCap'|'signedOut', account: string, window?: string}.
 *   `fallback` is who to use when `eligible` is empty: the signed-in account with the earliest
 *   reset (else the first by priority); `allOverCap` is then added to `alerts`.
 */
function order(accounts, engine, state) {
  const usage = (state && state.usage) || {};
  const ordered = accounts.filter(a => a.engine === engine);
  const eligible = [], alerts = [];
  for (const a of ordered) {
    const r = check(a, usage[a.id] || {});
    if (r.alert) alerts.push(r.alert);
    if (!r.skip) eligible.push(a);
  }
  let fallback = null;
  if (!eligible.length && ordered.length) {
    const signed = ordered.filter(a => (usage[a.id] || {}).signedIn !== false);
    const pool = signed.length ? signed : ordered;
    let best = null;
    for (const a of pool) {
      const t = earliestReset(usage[a.id] || {});
      if (t !== null && (best === null || t < best.t)) best = {a, t};
    }
    fallback = best ? best.a : pool[0];
    alerts.push({kind: 'allOverCap', account: fallback.id});
  }
  return {ordered, eligible, alerts, fallback};
}

/** The account to use for an engine: first eligible, else the fallback; null only without accounts. */
function pick(accounts, engine, state) {
  const r = order(accounts, engine, state);
  return r.eligible[0] ?? r.fallback;
}

// ---- usage state ----

const STATE_TTL_MS = 5 * 60 * 1000;
const GET_TIMEOUT_MS = 10000;

/**
 * Instance mapping for a project's data dir. OMB generates instance ids (`claude-<uuid>`), so
 * `${dataDir}/accounts/instances.json` ({"<accountId>": "<instanceId>"}, written by sync) is
 * looked up in reverse first; then `claude` -> `claude-default`, `codex` -> `codex-default`.
 * Anything else, or a missing/invalid file, maps to null.
 *
 * @param {string} dataDir
 * @returns {{accountOf: (instanceId: string) => string|null}}
 */
function instanceMap(dataDir) {
  const byInstance = new Map();
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dataDir, 'accounts', 'instances.json'), 'utf8'));
    if (isObj(m)) for (const [acct, inst] of Object.entries(m)) if (typeof inst === 'string') byInstance.set(inst, acct);
  } catch { /* missing or invalid: defaults only */ }
  return {
    accountOf(instanceId) {
      if (typeof instanceId !== 'string') return null;
      if (byInstance.has(instanceId)) return byInstance.get(instanceId);
      return ENGINES.includes(instanceId) ? `${instanceId}-default` : null;
    },
  };
}

function statePath(dataDir) { return path.join(dataDir, 'accounts', 'state.json'); }

function readPrevious(dataDir) {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(dataDir), 'utf8'));
    return s && typeof s === 'object' && s.usage && typeof s.usage === 'object' && Number.isFinite(Date.parse(s.checkedAt)) ? s : null;
  } catch { return null; }
}

/**
 * Sum of this month's cost per account id (reported, else estimated at list price; unknown stays absent):
 * the OMB ledger (bots) plus workflow steps that recorded their account in Dagu artifacts
 * (`accounts/<step>.json` under `${dataDir}/dagu/data/artifacts`).
 */
function monthlyCosts(dataDir, root, now, map, ids) {
  const obs = require('./observability.cjs');
  const month = now.toISOString().slice(0, 7);
  const rows = obs.accountStepRows(path.join(dataDir, 'dagu', 'data', 'artifacts'), now, new Set(ids));
  let text = '';
  try { text = fs.readFileSync(path.join(dataDir, 'omb/usage', `${month}.jsonl`), 'utf8'); } catch { /* no bot spend */ }
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line), id = map.accountOf(r.instanceId);
      if (!id || typeof r.at !== 'string' || r.at.slice(0, 7) !== month || Date.parse(r.at) > now.getTime()) continue;
      const n = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
      rows.push({id, model: r.model, input: n(r.input), output: n(r.output), cachedInput: n(r.cachedInput), costUsd: n(r.costUsd)});
    } catch { /* skip invalid ledger rows */ }
  }
  if (!rows.length) return {};
  obs.applyPricing(rows, obs.loadPricing(root));
  const sums = {};
  for (const r of rows) if (r.costUsd !== null) sums[r.id] = (sums[r.id] || 0) + r.costUsd;
  return sums;
}

/** Non-secret account facts for monitoring (the collector cannot decrypt Biz secrets): never the credential. */
function metaOf(accounts) {
  const meta = {};
  for (const a of accounts) {
    const cap = {};
    for (const k of ['fiveHour', 'weekly', 'monthlyUsd']) if (num(a.cap && a.cap[k])) cap[k] = a.cap[k];
    meta[a.id] = {engine: a.engine, kind: a.kind, origin: a.origin, priority: a.priority, cap};
  }
  return meta;
}

function derive(accounts, usage) {
  const orderBy = {}, alerts = [];
  for (const engine of ENGINES) {
    const r = order(accounts, engine, {usage});
    orderBy[engine] = r.eligible.map(a => a.id);
    alerts.push(...r.alerts);
  }
  return {order: orderBy, alerts};
}

async function defaultGet(env, p) {
  const res = await fetch(`http://127.0.0.1:${env.FYSO_OMB_PORT}${p}`, {signal: AbortSignal.timeout(GET_TIMEOUT_MS)});
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/**
 * Usage state of the pool. A state file younger than 5 minutes is reused (no `get`). When `get`
 * fails, percents are unknown and `stale: true` is set so a watcher never reorders on missing data.
 *
 * @param {{env: object, accounts: Account[], now?: Date|number, get?: (path: string) => Promise<object>,
 *   dataDir: string, root?: string, maxAgeMs?: number}} o
 *   (`maxAgeMs`: how old a state may be and still be reused; default 5 minutes, 0 always fetches)
 * @returns {Promise<{checkedAt: string, usage: object, order: {claude: string[], codex: string[]}, alerts: Alert[], stale?: true}>}
 */
async function readState({env = {}, accounts = [], now = new Date(), get, dataDir, root = dataDir, maxAgeMs = STATE_TTL_MS} = {}) {
  const at = new Date(now), prev = readPrevious(dataDir);
  const ids = accounts.map(a => a.id);
  if (prev && !prev.stale && at - Date.parse(prev.checkedAt) < maxAgeMs && at - Date.parse(prev.checkedAt) >= 0) {
    const usage = {};
    for (const id of ids) usage[id] = prev.usage[id] || {signedIn: true, held: false, monthUsd: null};
    const out = {checkedAt: prev.checkedAt, usage, ...derive(accounts, usage), meta: metaOf(accounts)};
    return out;
  }
  const map = instanceMap(dataDir), costs = monthlyCosts(dataDir, root, at, map, ids);
  const usage = {};
  for (const id of ids) usage[id] = {signedIn: true, held: false, monthUsd: costs[id] ?? null};
  let stale = false;
  try {
    // Test only (tests/test_accounts_e2e.py), like FYSO_MODELS_JSON in team-models.cjs: OpenMausBot's
    // /api/plan-usage asks the real providers, so the end-to-end test answers it from a fixture file
    // (a missing file is unknown usage). Never set it in a project.
    const fixture = process.env.FYSO_ACCOUNTS_PLAN_USAGE_FILE;
    const report = fixture ? JSON.parse(fs.readFileSync(fixture, 'utf8')) : await (get || (p => defaultGet(env, p)))('/api/plan-usage');
    const rows = require('./observability.cjs').normalizePlanUsage(report);
    for (const p of report.providers) {
      const id = p && map.accountOf(p.id);
      if (!id || !usage[id]) continue;
      const limited = p.ok === false && typeof p.error === 'string' && /limit/i.test(p.error);
      // Only a sign-in error signs an account out; a lookup that failed otherwise (timeout, provider error)
      // leaves usage unknown. OpenMausBot cannot read a secret account's token, so its error proves nothing.
      const rejected = p.ok === false && !limited && typeof p.error === 'string' && /sign(ed)?[ -]?in/i.test(p.error);
      usage[id].signedIn = !rejected || accounts.some(a => a.id === id && a.credential?.type === 'secret');
      if (limited) usage[id].held = true;
    }
    for (const r of rows) {
      const id = map.accountOf(r.instanceId);
      if (!id || !usage[id] || r.usedPercent === null) continue;
      usage[id][r.window] = {usedPercent: r.usedPercent, resetsAt: r.resetsAt};
      if (r.usedPercent >= 100) usage[id].held = true;
    }
  } catch { stale = true; }
  const out = {checkedAt: at.toISOString(), usage, ...derive(accounts, usage), meta: metaOf(accounts)};
  if (stale) out.stale = true;
  return out;
}

/** Write `${dataDir}/accounts/state.json` atomically (tmp + rename), mode 0600. */
function writeState(dataDir, state) {
  const dir = path.join(dataDir, 'accounts'), file = statePath(dataDir), tmp = `${file}.${process.pid}.tmp`;
  const body = {checkedAt: state.checkedAt, usage: state.usage, order: state.order, alerts: state.alerts};
  if (isObj(state.meta)) {
    body.meta = {};
    for (const [id, m] of Object.entries(state.meta)) if (isObj(m)) body.meta[id] = metaOf([{id, ...m}])[id];
  }
  if (state.stale) body.stale = true;
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(tmp, JSON.stringify(body, null, 2) + '\n', {mode: 0o600});
  fs.renameSync(tmp, file);
}

module.exports = {load, defaultAccounts, order, pick, ID, readState, writeState, instanceMap};
