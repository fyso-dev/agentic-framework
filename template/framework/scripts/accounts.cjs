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

  for (const raw of Array.isArray(doc.accounts) ? doc.accounts : []) {
    const r = localAccount(raw);
    if (r.error) { errors.push(r.error); continue; }
    if (seen.has(r.account.id)) { errors.push(`duplicate account id ${r.account.id}`); continue; }
    seen.add(r.account.id);
    accounts.push(r.account);
  }

  for (const engine of ENGINES) {
    const id = `${engine}-default`;
    if (seen.has(id)) continue;
    seen.add(id);
    accounts.push({id, engine, kind: 'subscription', origin: 'default', priority: 0, cap: {}, credential: {type: 'login', dir: null}});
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

module.exports = {load, order, pick, ID};
