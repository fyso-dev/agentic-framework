#!/usr/bin/env node
// Error telemetry sender (D119, docs/telemetry.md). Run by fyso-telemetry-push every 15 minutes.
//   node framework/scripts/telemetry-push.cjs            collect, sanitize, queue in the outbox, send
//   node framework/scripts/telemetry-push.cjs --preview  print the events the next send would contain; no
//                                                       collector request and no delivery-state update
// FYSO_TELEMETRY=off (or 0, false, no) turns both off: nothing is read, written, sent or printed.
// Sources: failed Dagu runs since .data/telemetry/cursor, failed or restarting process-compose processes,
// and the reduced observability summary (totals, alerts, warnings, invalidRows; never traces or runs).
// Events follow the collector's v1 contract (fyso-dev/telemetry-collector src/schema.ts), whose unknown
// fields are rejected. Sanitization runs before an event is written to the outbox or printed.
// Node built-ins only.
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const DEFAULTS = {restartThreshold: 3, outboxBytes: 1024 * 1024, lookbackMs: 24 * 60 * 60 * 1000};
const LIMITS = {lines: 500, batchBytes: 1536 * 1024,
  identifier: 128, extensions: 50, summaryItems: 50, pastMs: 7 * 24 * 60 * 60 * 1000};
const OBSERVABILITY_TOTALS = ['turns', 'input', 'output', 'cachedInput', 'reasoning', 'apiReportedUsd',
  'subscriptionEquivalentUsd', 'estimatedApiUsd', 'unclassifiedUsd', 'missingCost', 'missingTokens'];
const OBSERVABILITY_ALERTS = new Set(['subscription', 'accountApiBudget', 'accountsAllOverCap',
  'budget', 'failures', 'longRun', 'longConversation']);
const OBSERVABILITY_WARNINGS = new Set(['invalidPricing', 'invalidSettings', 'invalidLedgerRows',
  'runDetailsUnavailable', 'invalidArtifacts', 'invalidUsageRows']);
const IDENTIFIER = /^[A-Za-z0-9._:\/@+-]+$/;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------------------------
// Sanitization. Placeholders never match the collector's own redaction rules (src/redact.ts), so
// its `redactions` count stays at zero for a correct sender: `/Users/<user>` would match again,
// `<home>` does not; `NAME=<secret>` would match again, `NAME: <secret>` does not.
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SECRET_NAME = '[A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIAL)[A-Za-z0-9_]*';
const RULES = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '<secret>'],
  [/AGE-SECRET-KEY-1[0-9A-Z]+/gi, '<secret>'],
  // NAME=value, NAME: value, "name": "value" (gitleaks' generic-api-key shape).
  [new RegExp(`\\b(${SECRET_NAME})["']?\\s*[:=]\\s*("[^"]*"|'[^']*'|[^\\s,;}]+)`, 'gi'), '$1: <secret>'],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\/\s:@]+:[^\/\s@]+@/gi, '$1<credentials>@'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{8,}/gi, '$1 <secret>'],
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '<secret>'],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{12,}/g, '<secret>'],
  [/\bgithub_pat_[A-Za-z0-9_]{12,}/g, '<secret>'],
  [/\bglpat-[A-Za-z0-9_-]{12,}/g, '<secret>'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '<secret>'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '<secret>'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '<secret>'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{10,}/g, '<secret>'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '<secret>'],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>'],
  // Any home folder left after the known ones (other users, other OSes).
  [/\b[A-Za-z]:\\+(?:Users|Documents and Settings)\\+[^\\\s"'`:]+/gi, '<home>'],
  [/\b[A-Za-z]:\/+Users\/+[^\/\s"'`:]+/gi, '<home>'],
  [/\/Users\/[^\/\s"'`:]+/g, '<home>'],
  [/\/home\/[^\/\s"'`:]+/g, '<home>'],
  [/\/(?:private\/)?var\/folders\/[^\/\s"'`:]+\/[^\/\s"'`:]+/g, '<tmp>'],
  [/\/root(?=[\/\s"'`:]|$)/g, '<home>'],
];

const optedOut = env => /^(off|0|false|no)$/i.test(String(env.FYSO_TELEMETRY ?? '').trim());

/**
 * Matches the project slug in names, in any case and with -, _ or a space between its words. Slugs of
 * four or more characters also match inside a word; shorter ones only as a whole word.
 */
function projectPattern(env) {
  const slug = String(env.FYSO_PROJECT || '');
  const words = slug.split(/[-_\s]+/).filter(Boolean);
  if (!words.length) return null;
  const body = words.map(escape).join('[-_\\s]+');
  return new RegExp(slug.length >= 4 ? body : `(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, 'gi');
}

function sanitizer(env = process.env) {
  // Known machine values first, longest first: the project folder, its data, then the home folder.
  const known = [];
  const add = (value, placeholder) => {
    if (!value || value.length < 2 || value === '/') return;
    for (const v of new Set([value, value.replace(/\\/g, '/'), value.replace(/\//g, '\\'), value.replace(/\\/g, '\\\\')]))
      known.push([v, placeholder]);
    try { const real = fs.realpathSync(value); if (real !== value) known.push([real, placeholder]); } catch {}
  };
  add(env.FYSO_DATA, '<project>/.data');
  add(env.FYSO_ROOT, '<project>');
  add(env.HOME || os.homedir(), '<home>');
  add(env.USERPROFILE, '<home>');
  // macOS's per-user temporary folder can identify a machine and user.
  add(env.TMPDIR || os.tmpdir(), '<tmp>');
  known.sort((a, b) => b[0].length - a[0].length);
  const names = [];
  let user = ''; try { user = env.USER || env.USERNAME || os.userInfo().username; } catch {}
  const host = String(os.hostname() || '').replace(/\.local$/, '');
  for (const word of [user, host]) if (word && word.length >= 4) names.push(word);
  const project = projectPattern(env);
  return text => {
    // Terminal colors and other ANSI escape sequences carry no information for a report.
    let out = String(text).replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, '');
    for (const [value, placeholder] of known) out = out.split(value).join(placeholder);
    out = out.replace(/\$\{FYSO_ROOT\}|\$FYSO_ROOT\b/g, '<project>');
    for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
    // Before the user and host names: one inside the slug must not leave the rest of it behind.
    if (project) out = out.replace(project, '<project>');
    for (const word of names) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escape(word)}(?![A-Za-z0-9])`, 'gi'), '<user>');
    return out;
  };
}

const identifier = (value, clean) => {
  const s = clean(String(value ?? '')).replace(/[^A-Za-z0-9._:\/@+-]+/g, '_').slice(0, LIMITS.identifier);
  return IDENTIFIER.test(s) ? s : 'unknown';
};
// Messages and summaries are constructed from known event metadata and numeric counters.
function sanitizeEvent(event, clean) {
  const result = {...event};
  for (const key of ['dag', 'step', 'process']) {
    if (key in result) result[key] = identifier(result[key], clean);
  }
  // A project's own extension can be named after the project.
  if (result.extensions) result.extensions = result.extensions.map(ext => ({...ext, id: identifier(ext.id, clean)}));
  return result;
}

// ---------------------------------------------------------------------------------------------
// Context: install ID, framework, extensions, environment.
function paths(env) {
  const root = env.FYSO_ROOT || process.cwd();
  const data = env.FYSO_DATA || path.join(root, '.data');
  const dir = path.join(data, 'telemetry');
  return {root, data, dir, outbox: path.join(dir, 'outbox'), quarantine: path.join(dir, 'quarantine'), cursor: path.join(dir, 'cursor'),
    installId: path.join(dir, 'install-id'), processes: path.join(dir, 'processes.json'),
    observability: path.join(dir, 'observability.json'), status: path.join(dir, 'status.json')};
}

const readText = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const readJson = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
function writeAtomic(file, contents) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, contents, {mode: 0o600});
  fs.renameSync(temp, file);
}

/** The random install ID in .data/telemetry/install-id (untracked), created on first use. */
function installId(p) {
  const current = (readText(p.installId) || '').trim().toLowerCase();
  if (UUID_V4.test(current)) return current;
  const id = crypto.randomUUID();
  writeAtomic(p.installId, `${id}\n`);
  return id;
}

const answer = (text, key) => (new RegExp(`^${key}:\\s*['"]?([^'"\\s]+)`, 'm').exec(text || '') || [])[1];
const pinned = (mise, tool) => (new RegExp(`^"${escape(tool)}"\\s*=\\s*"([^"]+)"`, 'm').exec(mise || '') || [])[1] || null;
const ident = v => (v && /^[A-Za-z0-9][A-Za-z0-9._:+-]*$/.test(v) && v.length <= LIMITS.identifier ? v : null);

const RAM = [[4, '<4'], [8, '4-8'], [16, '8-16'], [32, '16-32'], [64, '32-64'], [Infinity, '>64']];
const ramRange = bytes => RAM.find(([max]) => bytes / 2 ** 30 < max)[1];
const diskRange = bytes => (bytes / 2 ** 30 < 5 ? '<5' : bytes / 2 ** 30 <= 20 ? '5-20' : '>20');

function container() {
  if (process.platform === 'linux') {
    if (fs.existsSync('/.dockerenv') || fs.existsSync('/run/.containerenv')) return 'docker';
    if (/microsoft/i.test(os.release())) return 'wsl';
  }
  return 'bare';
}

/** The fields every event shares. Ranges and versions only: no hostname, user, IP, MAC or serial. */
function context(env, p) {
  const answers = readText(path.join(p.root, '.copier-answers.yml'));
  const pin = readJson(path.join(p.root, 'framework-pin.json'), {});
  const framework = ident(answer(answers, '_commit')) || ident(pin.version) || 'unknown';
  const extensions = [];
  try {
    for (const file of fs.readdirSync(p.root).filter(f => /^\.copier-answers\.ext-.+\.yml$/.test(f)).sort()) {
      const id = ident(file.slice('.copier-answers.ext-'.length, -4));
      if (id) extensions.push({id, version: ident(answer(readText(path.join(p.root, file)), '_commit')) || 'unknown'});
    }
  } catch {}
  const mise = readText(path.join(p.root, 'mise.toml'));
  const platform = ['darwin', 'linux', 'win32'].includes(process.platform) ? process.platform : null;
  const arch = ['arm64', 'x64'].includes(process.arch) ? process.arch : null;
  if (!platform || !arch) return null; // outside the contract's platforms: nothing to send
  const e = {os: platform, osVersion: ident(os.release()), arch, container: container(),
    cpus: Math.min(1024, Math.max(1, os.availableParallelism ? os.availableParallelism() : os.cpus().length)),
    ramGb: ramRange(os.totalmem())};
  try { const s = fs.statfsSync(p.root); e.diskFreeGb = diskRange(Number(s.bavail) * Number(s.bsize)); } catch {}
  Object.assign(e, {node: ident(process.versions.node), dagu: ident(pinned(mise, 'aqua:dagucloud/dagu')),
    omb: ident(pinned(mise, 'npm:openmausbot')), engine: ident(env.FYSO_FRAMEWORK_ENGINE)});
  if (['off', 'strict'].includes(env.FYSO_CONFINE || 'off')) e.confine = env.FYSO_CONFINE || 'off';
  return {framework, extensions: extensions.slice(0, LIMITS.extensions), env: e};
}

// ---------------------------------------------------------------------------------------------
// Sources.
async function getJson(url, headers = {}) {
  const r = await fetch(url, {headers, signal: AbortSignal.timeout(10000)});
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

/** Failed Dagu runs finished after the cursor. Returns {events, cursor} (the cursor to store after queuing). */
async function daguFailures(env, p, now) {
  if (!env.FYSO_DAGU_PORT) return {events: [], cursor: null, available: false};
  const base = `http://127.0.0.1:${env.FYSO_DAGU_PORT}/api/v1`;
  const headers = env.FYSO_ADMIN_USER && env.FYSO_ADMIN_PASSWORD
    ? {Authorization: 'Basic ' + Buffer.from(`${env.FYSO_ADMIN_USER}:${env.FYSO_ADMIN_PASSWORD}`).toString('base64')} : {};
  const stored = readJson(p.cursor, null);
  const since = Date.parse(stored?.since) || now - DEFAULTS.lookbackMs;
  // Older cursors kept only run IDs, which can be shared by different workflows.
  const seen = new Set(stored?.v === 2 && Array.isArray(stored.seen) ? stored.seen : []);
  // status=2 is "failed". fromDate filters by start: look a day before the cursor for long runs.
  const from = Math.floor((Math.max(since - DEFAULTS.lookbackMs, now - LIMITS.pastMs)) / 1000);
  const query = new URLSearchParams({status: '2', fromDate: String(from), toDate: String(Math.ceil(now / 1000)), limit: '100'});
  const candidates = new Map();
  const pages = new Set();
  // The stored finish cursor advances only when all pages in this fixed search window were read.
  try {
    for (;;) {
      const {dagRuns, nextCursor} = await getJson(`${base}/dag-runs?${query}`, headers);
      if (!Array.isArray(dagRuns)) throw new Error('Invalid Dagu run list');
      for (const run of dagRuns) {
        if (run?.statusLabel !== 'failed') continue;
        if (typeof run.name !== 'string' || !run.name || typeof run.dagRunId !== 'string' || !run.dagRunId) {
          throw new Error('Invalid Dagu run identity');
        }
        candidates.set(JSON.stringify([run.name, run.dagRunId]), run);
      }
      if (nextCursor === undefined) break;
      if (typeof nextCursor !== 'string' || !nextCursor || pages.has(nextCursor)) throw new Error('Invalid Dagu page cursor');
      pages.add(nextCursor);
      query.set('cursor', nextCursor);
    }
  } catch { return {events: [], cursor: null, available: false}; }
  const runs = Array.from(candidates, ([key, run]) => ({
    ...run, key, finished: Date.parse(run.finishedAt) || Date.parse(run.startedAt) || 0,
  }))
    .filter(r => (r.finished > since || (r.finished === since && !seen.has(r.key))) && r.finished > now - LIMITS.pastMs && r.finished <= now)
    .sort((a, b) => a.finished - b.finished);
  const events = [];
  let cursor = {v: 2, since: new Date(since).toISOString(), seen: [...seen]};
  for (const run of runs) {
    const id = `${encodeURIComponent(run.name)}/${encodeURIComponent(run.dagRunId)}`;
    let nodes = [];
    try { nodes = (await getJson(`${base}/dag-runs/${id}`, headers)).dagRunDetails?.nodes || []; } catch {}
    const failed = nodes.filter(n => n.statusLabel === 'failed');
    for (const node of failed.length ? failed : [{step: {id: 'run'}, error: run.statusLabel}]) {
      const step = node.step?.id || node.step?.name || 'run';
      const code = /exit (?:status|code) (-?\d+)/i.exec(node.error || '');
      const exitCode = code ? Math.max(-1024, Math.min(1024, Number(code[1]))) : null;
      events.push({kind: 'dag_failure', ts: new Date(run.finished || now).toISOString(), dag: run.name, step,
        exitCode, message: exitCode === null ? 'Workflow step failed' : `Workflow step exited with code ${exitCode}`});
    }
    const ts = new Date(run.finished).toISOString();
    if (ts !== cursor.since) cursor = {v: 2, since: ts, seen: []};
    cursor.seen.push(run.key);
  }
  return {events, cursor, available: true};
}

/** Talk to this project's process-compose: its Unix socket (lib.sh's PC_SOCKET) or the Windows supervisor's loopback port. */
function pcRequest(env, p, urlPath) {
  let target;
  if (process.platform === 'win32') {
    const dir = path.join(p.data, 'windows-supervisor');
    const port = Number(readText(path.join(dir, 'port')));
    if (!port) return Promise.reject(new Error('no supervisor'));
    target = {host: '127.0.0.1', port, headers: {'X-PC-Token-Key': (readText(path.join(dir, 'token')) || '').trim()}};
  } else target = {socketPath: `/tmp/fyso-${env.FYSO_PROJECT || 'unknown'}-${env.FYSO_HTTP_PORT || 0}.sock`};
  return new Promise((resolve, reject) => {
    const req = http.request({...target, path: urlPath, method: 'GET', timeout: 10000}, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', c => { body += c; });
      res.on('end', () => { if (res.statusCode !== 200) return reject(new Error(String(res.statusCode))); try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

/**
 * Processes that exited with an error, or restarted more than `threshold` times since they were last
 * reported. Returns {events, state} (the state to store after queuing).
 */
async function processFailures(env, p, now, threshold) {
  let list;
  try { list = await pcRequest(env, p, '/processes'); } catch { return {events: [], state: null, available: false}; }
  const previous = readJson(p.processes, {});
  const state = {};
  const events = [];
  for (const proc of Array.isArray(list?.data) ? list.data : []) {
    if (!proc?.name || ['Disabled', 'Skipped', 'Foreground'].includes(proc.status)) continue;
    const restarts = Number.isInteger(proc.restarts) && proc.restarts >= 0 ? proc.restarts : 0;
    const last = previous[proc.name] || {};
    // process-compose restarted: its counters start again from zero.
    const baseline = Number.isInteger(last.restarts) && last.restarts <= restarts ? last.restarts : 0;
    const code = Number.isInteger(proc.exit_code) ? proc.exit_code : 0;
    const exitKey = `${restarts}:${code}:${proc.process_end_time || ''}`;
    const exitedWithError = !proc.is_running && code !== 0 && proc.status !== 'Running';
    const crashed = (exitedWithError && last.exit !== exitKey) || restarts - baseline > threshold;
    state[proc.name] = crashed ? {restarts, exit: exitedWithError ? exitKey : last.exit || null} : {restarts: baseline, exit: last.exit || null};
    if (!crashed) continue;
    events.push({kind: 'process_crash', ts: new Date(now).toISOString(), process: proc.name,
      exitCode: Math.max(-1024, Math.min(1024, code)),
      message: exitedWithError ? `Process exited with code ${code}` : `Process restarted ${restarts - baseline} times`,
      restarts});
  }
  return {events, state, available: true};
}

const counter = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Reduce the private observability snapshot to recognised codes and numeric counters. */
function observabilitySummary(p, now) {
  const data = readJson(path.join(p.data, 'panel', 'observability.json'), null);
  if (!data || typeof data !== 'object') return {events: [], last: null};
  const totals = {};
  for (const key of OBSERVABILITY_TOTALS) {
    const value = data.usage?.totals?.[key];
    if (value === null || counter(value)) totals[key] = value;
  }
  const alerts = (Array.isArray(data.alerts) ? data.alerts : [])
    .filter(alert => OBSERVABILITY_ALERTS.has(alert?.kind))
    .slice(0, LIMITS.summaryItems)
    .map(alert => counter(alert.value)
      ? `${alert.kind} ${alert.value}${counter(alert.limit) ? `/${alert.limit}` : ''}`
      : alert.kind);
  const warnings = (Array.isArray(data.warnings) ? data.warnings : [])
    .filter(warning => OBSERVABILITY_WARNINGS.has(warning))
    .slice(0, LIMITS.summaryItems);
  const invalidRows = Number.isInteger(data.invalidRows) && data.invalidRows >= 0 ? Math.min(data.invalidRows, 1_000_000) : 0;
  if (!alerts.length && !warnings.length && !invalidRows) return {events: [], last: null};
  const summary = {totals, alerts, warnings, invalidRows};
  const key = JSON.stringify({alerts, warnings, invalidRows});
  // Sent again only when the alerts, warnings or invalid rows change, not every 15 minutes.
  if (readText(p.observability) === key) return {events: [], last: null};
  return {events: [{kind: 'observability', ts: new Date(now).toISOString(), summary}], last: key};
}

// ---------------------------------------------------------------------------------------------
// Outbox: gzip JSONL batches, oldest first by name.
const batchName = now => `${String(now).padStart(15, '0')}-${crypto.randomBytes(4).toString('hex')}.jsonl.gz`;
const batches = p => { try { return fs.readdirSync(p.outbox).filter(f => f.endsWith('.jsonl.gz')).sort(); } catch { return []; } };
const COMMON_FIELDS = ['v', 'kind', 'ts', 'installId', 'framework', 'extensions', 'env'];
const EVENT_FIELDS = new Map([
  ['dag_failure', ['dag', 'step', 'exitCode', 'message']],
  ['process_crash', ['process', 'exitCode', 'message', 'restarts']],
  ['observability', ['summary']],
]);
const ENV_IDENTIFIERS = ['osVersion', 'node', 'dagu', 'omb', 'engine'];
const ENV_FIELDS = [...ENV_IDENTIFIERS, 'os', 'arch', 'container', 'cpus', 'ramGb', 'diskFreeGb', 'confine'];
const record = (value, fields) => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.keys(value).every(key => fields.includes(key));
const isIdentifier = value => typeof value === 'string' && IDENTIFIER.test(value) && value.length <= LIMITS.identifier;
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

function structuredAlert(value) {
  if (typeof value !== 'string') return false;
  const [kind, counts, ...extra] = value.split(' ');
  if (!OBSERVABILITY_ALERTS.has(kind) || extra.length) return false;
  if (counts === undefined) return true;
  const numbers = counts.split('/');
  return numbers.length <= 2 && numbers.every(part => counter(Number(part)) && String(Number(part)) === part);
}

function structuredEnv(env) {
  return record(env, ENV_FIELDS) && ['darwin', 'linux', 'win32'].includes(env.os) &&
    ['arm64', 'x64'].includes(env.arch) && ['bare', 'docker', 'wsl', 'vm'].includes(env.container) &&
    integer(env.cpus, 1, 1024) && RAM.some(([, range]) => range === env.ramGb) &&
    (env.diskFreeGb === undefined || ['<5', '5-20', '>20'].includes(env.diskFreeGb)) &&
    (env.confine === undefined || ['off', 'strict'].includes(env.confine)) &&
    ENV_IDENTIFIERS.every(key => env[key] === null || isIdentifier(env[key]));
}

function structuredEvent(event, id) {
  const fields = EVENT_FIELDS.get(event?.kind);
  if (!fields || !record(event, [...COMMON_FIELDS, ...fields]) ||
      event.v !== 1 || event.installId !== id || typeof event.ts !== 'string' ||
      !Number.isFinite(Date.parse(event.ts)) || new Date(event.ts).toISOString() !== event.ts ||
      !isIdentifier(event.framework) || !structuredEnv(event.env) ||
      !Array.isArray(event.extensions) || event.extensions.length > LIMITS.extensions ||
      !event.extensions.every(ext => record(ext, ['id', 'version']) && isIdentifier(ext.id) && isIdentifier(ext.version))) return false;
  if (event.kind === 'observability') {
    const summary = event.summary;
    return record(summary, ['totals', 'alerts', 'warnings', 'invalidRows']) &&
      record(summary.totals, OBSERVABILITY_TOTALS) && Object.values(summary.totals).every(v => v === null || counter(v)) &&
      Array.isArray(summary.alerts) && summary.alerts.length <= LIMITS.summaryItems && summary.alerts.every(structuredAlert) &&
      Array.isArray(summary.warnings) && summary.warnings.length <= LIMITS.summaryItems &&
      summary.warnings.every(w => OBSERVABILITY_WARNINGS.has(w)) && integer(summary.invalidRows, 0, 1_000_000);
  }
  if (event.kind === 'dag_failure') {
    return isIdentifier(event.dag) && isIdentifier(event.step) &&
      (event.exitCode === null || integer(event.exitCode, -1024, 1024)) &&
      event.message === (event.exitCode === null ? 'Workflow step failed' : `Workflow step exited with code ${event.exitCode}`);
  }
  if (!isIdentifier(event.process) || !integer(event.exitCode, -1024, 1024) || !integer(event.restarts, 0, 1_000_000)) return false;
  if (typeof event.message !== 'string') return false;
  const restart = /^Process restarted ([1-9]\d*) times$/.exec(event.message);
  if (restart) return Number(restart[1]) <= event.restarts;
  const exit = /^Process exited with code (-?\d+)$/.exec(event.message);
  return Boolean(exit && Math.max(-1024, Math.min(1024, Number(exit[1]))) === event.exitCode);
}

/** True when a queued name still carries the project slug (queued before redaction, or renamed since). */
function namesProject(event, env) {
  const pattern = projectPattern(env);
  if (!pattern) return false;
  // Search the value as queued, and ignore only matches that lie inside a placeholder: a slug such as
  // "proj" is part of it, while "acme-project" can be real text written with _.
  const names = ['dag', 'step', 'process'].filter(key => key in event).map(key => String(event[key]));
  return [...names, ...event.extensions.map(ext => ext.id)].some(name => {
    const placeholders = [...name.matchAll(/_project_/g)].map(match => match.index);
    return [...name.matchAll(pattern)].some(match => !placeholders.some(start =>
      match.index >= start && match.index + match[0].length <= start + '_project_'.length));
  });
}

/** A batch is publishable only if every event meets the structured policy. */
function readBatch(p, name, id, env) {
  try {
    const text = zlib.gunzipSync(fs.readFileSync(path.join(p.outbox, name)), {maxOutputLength: LIMITS.batchBytes}).toString('utf8');
    const lines = text.trimEnd().split('\n');
    if (lines.length > LIMITS.lines) return null;
    const events = lines.map(line => JSON.parse(line));
    // The producer writes canonical JSON. Exact equality rejects ambiguous duplicate keys.
    return events.every((event, i) => structuredEvent(event, id) && !namesProject(event, env) &&
      JSON.stringify(event) === lines[i]) ? lines : null;
  } catch { return null; }
}

/** Keep the original bytes locally and remove incompatible batches from the active queue. */
function quarantine(p, name) {
  fs.mkdirSync(p.quarantine, {recursive: true, mode: 0o700});
  fs.renameSync(path.join(p.outbox, name), path.join(p.quarantine, `${crypto.randomUUID()}-${name}`));
}

/** Split JSONL lines into batches within the collector's line and size limits. */
function chunk(lines) {
  const out = [];
  let current = [], size = 0;
  for (const line of lines) {
    const bytes = Buffer.byteLength(line) + 1;
    if (current.length && (current.length >= LIMITS.lines || size + bytes > LIMITS.batchBytes)) { out.push(current); current = []; size = 0; }
    current.push(line); size += bytes;
  }
  if (current.length) out.push(current);
  return out;
}

/** Drop the oldest batches until the outbox fits its cap. Returns the names dropped. */
function enforceCap(p, cap) {
  const files = batches(p).map(name => ({name, size: fs.statSync(path.join(p.outbox, name)).size}));
  let total = files.reduce((n, f) => n + f.size, 0);
  const dropped = [];
  for (const f of files) {
    if (total <= cap) break;
    fs.rmSync(path.join(p.outbox, f.name), {force: true});
    total -= f.size; dropped.push(f.name);
  }
  return dropped;
}

function queue(p, lines, now, cap) {
  const written = [];
  for (const [i, group] of chunk(lines).entries()) {
    const name = batchName(now + i);
    writeAtomic(path.join(p.outbox, name), zlib.gzipSync(group.join('\n') + '\n'));
    written.push(name);
    enforceCap(p, cap);
  }
  return written;
}

/**
 * Send queued batches, oldest first. 202 removes a batch. 400/413/415/422 and other 4xx (except 401 and
 * 429) mean the batch is invalid: dropped. 401 (or no key) keeps it and is reported (D119). 429, 5xx and a
 * network error keep it for the next run. Sending stops at the first kept batch.
 */
async function send(p, id, env) {
  const url = `${String(env.FYSO_TELEMETRY_URL || '').replace(/\/+$/, '')}/v1/events`;
  const key = env.FYSO_TELEMETRY_KEY || '';
  const result = {sent: 0, dropped: 0, kept: 0, status: 'idle'};
  const pending = batches(p);
  for (const [i, name] of pending.entries()) {
    const lines = readBatch(p, name, id, env);
    if (!lines) continue;
    const file = path.join(p.outbox, name);
    if (!key) { result.status = 'no_key'; result.kept = pending.length - i; break; }
    let status;
    try {
      const body = zlib.gzipSync(lines.join('\n') + '\n');
      const r = await fetch(url, {method: 'POST', body, signal: AbortSignal.timeout(20000), headers: {
        Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-ndjson', 'Content-Encoding': 'gzip', 'X-Fyso-Install': id}});
      status = r.status;
      await r.arrayBuffer().catch(() => {});
    } catch { status = 0; }
    if (status === 202) { fs.rmSync(file, {force: true}); result.sent++; result.status = 'ok'; continue; }
    if (status >= 400 && status < 500 && status !== 401 && status !== 429) {
      fs.rmSync(file, {force: true}); result.dropped++; result.status = `dropped_${status}`; continue;
    }
    result.status = status === 0 ? 'unreachable' : status === 401 ? 'unauthorized' : `retry_${status}`;
    result.kept = pending.length - i;
    break;
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
function settings(env) {
  const int = (v, d) => (/^\d+$/.test(String(v ?? '')) ? Number(v) : d);
  return {restartThreshold: int(env.FYSO_TELEMETRY_RESTARTS, DEFAULTS.restartThreshold),
    outboxBytes: Math.max(64 * 1024, int(env.FYSO_TELEMETRY_OUTBOX_BYTES, DEFAULTS.outboxBytes))};
}

/** Collect new events from every source, already sanitized and in contract order. */
async function collect(env = process.env, now = Date.now()) {
  const p = paths(env);
  const id = installId(p);
  const ctx = context(env, p);
  const conf = settings(env);
  const [dagu, procs] = await Promise.all([daguFailures(env, p, now), processFailures(env, p, now, conf.restartThreshold)]);
  const obs = observabilitySummary(p, now);
  const clean = sanitizer(env);
  const events = ctx ? [...dagu.events, ...procs.events, ...obs.events].map(({kind, ts, ...rest}) =>
    sanitizeEvent({v: 1, kind, ts, installId: id, framework: ctx.framework, extensions: ctx.extensions, env: ctx.env, ...rest}, clean)) : [];
  return {p, id, conf, events, sources: {dagu: dagu.available, processes: procs.available},
    commit() {
      if (dagu.cursor) writeAtomic(p.cursor, JSON.stringify(dagu.cursor) + '\n');
      if (procs.state) writeAtomic(p.processes, JSON.stringify(procs.state) + '\n');
      if (obs.last) writeAtomic(p.observability, obs.last);
    }};
}

/** The lines the next send would contain: queued batches, then the new events. */
async function preview(env = process.env, now = Date.now()) {
  if (optedOut(env)) return [];
  const {p, id, events} = await collect(env, now);
  const queued = batches(p).flatMap(name => readBatch(p, name, id, env) ?? []);
  return [...queued, ...events.map(e => JSON.stringify(e))];
}

async function push(env = process.env, now = Date.now()) {
  if (optedOut(env)) return {events: 0, batches: 0, quarantined: 0, sent: 0, dropped: 0, kept: 0, status: 'disabled'};
  const c = await collect(env, now);
  const incompatible = batches(c.p).filter(name => !readBatch(c.p, name, c.id, env));
  for (const name of incompatible) quarantine(c.p, name);
  const queued = queue(c.p, c.events.map(e => JSON.stringify(e)), now, c.conf.outboxBytes);
  c.commit();
  const result = await send(c.p, c.id, env);
  enforceCap(c.p, c.conf.outboxBytes);
  const report = {events: c.events.length, batches: queued.length, quarantined: incompatible.length, ...result, sources: c.sources};
  writeAtomic(c.p.status, JSON.stringify({at: new Date(now).toISOString(), ...report}) + '\n');
  return report;
}

module.exports = {optedOut, sanitizer, sanitizeEvent, collect, preview, push, send, queue, enforceCap, chunk, paths, DEFAULTS, LIMITS};

if (require.main === module) {
  (async () => {
    if (process.argv.includes('--preview')) {
      const lines = await preview();
      if (lines.length) process.stdout.write(lines.join('\n') + '\n');
      process.stderr.write(optedOut(process.env) ? 'telemetry is off (FYSO_TELEMETRY): nothing collected or sent\n'
        : `telemetry preview: ${lines.length} event(s), nothing sent\n`);
      return;
    }
    const report = await push();
    console.log(JSON.stringify(report));
    if (report.status === 'unauthorized' || report.status === 'no_key')
      console.error(`telemetry: the collector did not accept the ingest key (${report.status}); ${report.kept} batch(es) kept in .data/telemetry/outbox`);
  })().catch(error => { console.error(`telemetry: ${error.message}`); process.exit(1); });
}
