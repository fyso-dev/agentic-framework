// Read-only adapter over native OMB/Dagu records. No prompts or transcripts leave the sources.
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const numeric = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const knownSum = values => values.some(v => numeric(v) !== null) ? values.reduce((n, v) => n + (numeric(v) ?? 0), 0) : null;
const kinds = {claude:'subscription', codex:'subscription', chatgpt:'subscription', claudeApi:'api', openai:'api', openrouter:'api', xaiApi:'api'};
const pick = (value, keys) => Object.fromEntries(keys.filter(k => value[k] !== undefined).map(k => [k, value[k]]));
const isDevTask = name => ['fyso-dev-task','dev-task'].includes(name);
const maxRunDetails = 50;
const harnessProvider = text => /\"type\"\s*:\s*\"result\"/.test(text) ? 'claude' : /\"type\"\s*:\s*\"(?:thread.started|turn.completed)\"/.test(text) ? 'codex' : 'unknown';

// Usage artifact contract (docs/observability.md): <artifacts dir>/usage/<step>.jsonl, one model call per line.
function usageRow(line) {
  const r = JSON.parse(line);
  const nullable = (v, valid) => v === undefined || v === null || valid(v);
  const count = v => Number.isInteger(v) && v >= 0;
  if (!r || r.v !== 1 || typeof r.step !== 'string' || !r.step || typeof r.provider !== 'string' || !r.provider
    || !nullable(r.model, v => typeof v === 'string' && v !== '') || !['input','output','cachedInput'].every(k => nullable(r[k], count))
    || !nullable(r.costUsd, v => numeric(v) !== null)) throw new Error('invalid usage row');
  return {provider:r.provider, model:r.model ?? null, input:r.input ?? null, output:r.output ?? null, cachedInput:r.cachedInput ?? null, costUsd:r.costUsd ?? null};
}

function readUsageFiles(dir) {
  let entries;
  try { entries = fs.readdirSync(path.join(dir, 'usage'), {withFileTypes:true}); } catch { return {present:false, rows:[], invalid:0}; }
  // Regular files only: symlinks never lead the collector outside the artifact store.
  const files = entries.filter(e => e.isFile() && e.name.endsWith('.jsonl')).map(e => e.name).sort();
  const rows = []; let invalid = 0;
  for (const file of files) {
    fs.readFileSync(path.join(dir, 'usage', file), 'utf8').split('\n').forEach((line, i) => {
      if (!line.trim()) return;
      try { rows.push({...usageRow(line), file, line:i + 1}); } catch { invalid++; }
    });
  }
  return {present:files.length > 0, rows, invalid};
}

function normalizeHarness(text, provider) {
  let events;
  try { events = [JSON.parse(text)]; }
  catch { events = text.split('\n').flatMap(line => {try {return [JSON.parse(line)];} catch {return [];}}); }
  const completed = events.filter(e => provider === 'codex' ? e.type === 'turn.completed' : e.type === 'result');
  if (!completed.length) return {input:null, output:null, cachedInput:null, costUsd:null};
  const usage = completed.map(e => {
    const u = e.usage || {};
    const cache = provider === 'codex' ? numeric(u.cached_input_tokens) : numeric(u.cache_read_input_tokens);
    const input = numeric(u.input_tokens);
    return {input:input === null ? null : input + (provider === 'claude' ? (cache ?? 0) + (numeric(u.cache_creation_input_tokens) ?? 0) : 0),
      output:numeric(u.output_tokens), cachedInput:cache, costUsd:numeric(e.total_cost_usd)};
  });
  return Object.fromEntries(['input','output','cachedInput','costUsd'].map(k => [k,knownSum(usage.map(u => u[k]))]));
}

const GROUP_KEY = ['bot','model','engine','billingKind','source'];
function aggregate(records, keyFields = GROUP_KEY) {
  const seen = new Set();
  const groups = new Map();
  const empty = () => ({turns:0,input:null,output:null,cachedInput:null,reasoning:null,apiReportedUsd:null,subscriptionEquivalentUsd:null,estimatedApiUsd:null,unclassifiedUsd:null,missingCost:0,missingTokens:0});
  const totals = empty();
  const add = (to, row) => {
    to.turns++;
    for (const k of ['input','output','cachedInput','reasoning']) to[k] = knownSum([to[k],row[k]]);
    if (row.input === null || row.output === null) to.missingTokens++;
    if (numeric(row.costUsd) === null) {to.missingCost++; return;}
    const bucket = row.billingKind === 'subscription' ? 'subscriptionEquivalentUsd' : row.billingKind === 'api' ? (row.costSource === 'estimated' ? 'estimatedApiUsd' : row.costSource === 'reported' ? 'apiReportedUsd' : 'unclassifiedUsd') : 'unclassifiedUsd';
    to[bucket] = knownSum([to[bucket],row.costUsd]);
  };
  for (const row of records) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const key = JSON.stringify(keyFields.map(k => row[k] ?? null));
    if (!groups.has(key)) groups.set(key,{...empty(),...Object.fromEntries(keyFields.map(k => [k,row[k] ?? null]))});
    add(totals,row); add(groups.get(key),row);
  }
  return {totals,groups:[...groups.values()]};
}

// D84: subscription windows as OMB reports them (GET /api/plan-usage, its 45 s cache). Only the percentage, reset
// and check time leave OMB; no account, token or error text. A missing or closed window is `null` (unknown), never 0.
const accountsLib = require('./accounts.cjs');
const WINDOWS = ['fiveHour','weekly'];
const SUBSCRIPTION_MAX_AGE_MS = 5*60*1000;
function normalizePlanUsage(report) {
  if (!report || typeof report !== 'object' || !Array.isArray(report.providers)) throw new Error('invalid plan usage');
  const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  const checkedAt = iso(report.fetchedAt);
  const text = value => typeof value === 'string' && value.length <= 80 ? value : null;
  return report.providers.filter(p => p && typeof p === 'object' && typeof p.id === 'string').flatMap(p => WINDOWS.map(window => {
    const w = p.ok === true && p[window] && p[window].available === true ? p[window] : null;
    const usedPercent = w && numeric(w.usedPercent) !== null && w.usedPercent <= 100 ? w.usedPercent : null;
    return {instanceId:p.id,engine:text(p.driver),plan:text(p.plan),window,usedPercent,resetsAt:usedPercent === null ? null : iso(w.resetsAt),checkedAt};
  }));
}

// D88: list prices (USD per million tokens) for turns whose engine reports no amount, such as Codex.
// framework/pricing.json is the default; project/pricing.json overrides or adds models. Unknown model: no amount.
const RATE_KEYS = ['input','cachedInput','output'];
function validRates(rates) {
  return rates && typeof rates === 'object' && RATE_KEYS.every(k => numeric(rates[k]) !== null);
}
function loadPricing(root, warnings = []) {
  const read = (file, optional) => {
    try {
      const table = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!table || typeof table !== 'object' || !table.models || typeof table.models !== 'object') throw new Error('invalid pricing');
      return table;
    } catch (e) { if (!(optional && e.code === 'ENOENT')) warnings.push('invalidPricing'); return null; }
  };
  const base = read(path.join(__dirname, '../pricing.json'), false), local = read(path.join(root, 'project/pricing.json'), true);
  const models = {};
  for (const table of [base, local]) for (const [id, rates] of Object.entries(table?.models || {}))
    if (validRates(rates)) models[id.toLowerCase()] = pick(rates, RATE_KEYS); else warnings.push('invalidPricing');
  const tables = [base, local].filter(Boolean);
  const sources = [...new Set(tables.flatMap(t => Object.values(t.sources || {})).filter(u => typeof u === 'string' && /^https:\/\//.test(u)))];
  const dates = tables.map(t => t.checkedAt).filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return {models, info:{checkedAt:dates.at(-1) || null, sources, project:!!local, priced:0}};
}
// Cached input is a subset of input; reasoning is a subset of output (D26).
function estimateUsd(row, models) {
  const rates = typeof row.model === 'string' ? models[row.model.toLowerCase()] : null;
  if (!rates || numeric(row.input) === null || numeric(row.output) === null) return null;
  const cached = Math.min(numeric(row.cachedInput) ?? 0, row.input);
  return ((row.input - cached) * rates.input + cached * rates.cachedInput + row.output * rates.output) / 1e6;
}
function applyPricing(records, pricing) {
  for (const row of records) {
    if (numeric(row.costUsd) !== null) continue;
    const usd = estimateUsd(row, pricing.models);
    if (usd === null) continue;
    row.costUsd = usd; row.costSource = 'estimated'; pricing.info.priced++;
  }
  return records;
}

// `pool` (optional, account pool): {capOf(instanceId, window) -> percent|null, apiBudgets:[{account,value,limit}],
// allOverCap:[engine]}. An account's own window cap wins over settings.subscriptionPercent; no pool = today's behavior.
function makeAlerts(settings, usage, runs, traces, now, subscription = [], pool = null) {
  const alerts = [];
  const own = w => pool && pool.capOf ? numeric(pool.capOf(w.instanceId, w.window)) : null;
  for (const w of subscription) {
    const cap = own(w);
    if (cap !== null && numeric(w.usedPercent) !== null && w.usedPercent >= cap)
      alerts.push({kind:'subscription',value:w.usedPercent,limit:cap,engine:w.engine || w.instanceId,window:w.window,account:pool.accountOf(w.instanceId)});
  }
  // D88: optional advisory on the account's subscription window; warning only, never a stop.
  if (numeric(settings.subscriptionPercent) !== null && settings.subscriptionPercent <= 100)
    for (const w of subscription) if (own(w) === null && numeric(w.usedPercent) !== null && w.usedPercent >= settings.subscriptionPercent)
      alerts.push({kind:'subscription',value:w.usedPercent,limit:settings.subscriptionPercent,engine:w.engine || w.instanceId,window:w.window});
  if (pool) {
    for (const b of pool.apiBudgets || []) alerts.push({kind:'accountApiBudget',account:b.account,value:b.value,limit:b.limit});
    for (const engine of pool.allOverCap || []) alerts.push({kind:'accountsAllOverCap',engine});
  }
  if (numeric(settings.monthlyApiUsd) !== null && usage.apiReportedUsd !== null && usage.apiReportedUsd >= settings.monthlyApiUsd)
    alerts.push({kind:'budget',value:usage.apiReportedUsd,limit:settings.monthlyApiUsd});
  const failures = runs.filter(r=>['failed','aborted','rejected','partially_succeeded'].includes(r.statusLabel)).length;
  if (numeric(settings.maxRecentFailures) !== null && failures >= settings.maxRecentFailures)
    alerts.push({kind:'failures',value:failures,limit:settings.maxRecentFailures});
  if (numeric(settings.longRunSeconds) !== null) {
    for (const run of runs) if (['running','waiting'].includes(run.statusLabel) && Number.isFinite(Date.parse(run.startedAt)) && (now-Date.parse(run.startedAt))/1000 >= settings.longRunSeconds)
      alerts.push({kind:'longRun',runId:run.id,dag:run.dag,value:Math.round((now-Date.parse(run.startedAt))/1000),limit:settings.longRunSeconds});
    for (const trace of traces) if (trace.running && trace.durationMs/1000 >= settings.longRunSeconds)
      alerts.push({kind:'longConversation',traceId:trace.id,value:Math.round(trace.durationMs/1000),limit:settings.longRunSeconds});
  }
  return alerts;
}

// Account pool view (docs/account-pool-design.md, Monitoring). The collector runs in a workflow, so it never decrypts
// secrets: the list is project/accounts.yaml (local + default accounts, secrets provider without names) plus Biz
// accounts discovered only from ids that state.json mentions and the file does not; those are origin 'biz' with
// unknown kind/priority/cap. Only ids, engines, kinds, priorities, caps, percents and resets are read or emitted.
function readPoolState(data) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(data,'accounts','state.json'),'utf8'));
    return s && typeof s === 'object' && s.usage && typeof s.usage === 'object' ? s : null;
  } catch { return null; }
}
function poolAccounts(root, state) {
  let declared = [];
  try { declared = accountsLib.load({root}).accounts; } catch {}
  if (!declared.length) return [];
  const list = declared.map(a => ({id:a.id,engine:a.engine,kind:a.kind,origin:a.origin,priority:a.priority,cap:a.cap || {}}));
  const known = new Set(list.map(a => a.id));
  const orderOf = id => ['claude','codex'].find(e => Array.isArray(state?.order?.[e]) && state.order[e].includes(id)) || null;
  const mentioned = [...Object.keys(state?.usage || {}), ...['claude','codex'].flatMap(e => Array.isArray(state?.order?.[e]) ? state.order[e] : [])];
  for (const id of mentioned) if (typeof id === 'string' && !known.has(id)) {
    known.add(id);
    // Biz accounts: the watcher persists their non-secret facts in state.meta; without it they stay unknown.
    const m = state?.meta?.[id], isObj = v => v && typeof v === 'object';
    list.push({id,engine:['claude','codex'].includes(m?.engine) ? m.engine : orderOf(id),kind:['subscription','api'].includes(m?.kind) ? m.kind : null,
      origin:'biz',priority:numeric(m?.priority),cap:isObj(m?.cap) ? pick(m.cap,['fiveHour','weekly','monthlyUsd']) : {}});
  }
  return list;
}
function windowView(w) {
  const used = w && numeric(w.usedPercent) !== null && w.usedPercent <= 100 ? w.usedPercent : null;
  return used === null ? null : {usedPercent:used,resetsAt:typeof w.resetsAt === 'string' && Number.isFinite(Date.parse(w.resetsAt)) ? new Date(w.resetsAt).toISOString() : null};
}
function accountView(a, state) {
  const u = state?.usage?.[a.id] || null;
  const fiveHour = windowView(u?.fiveHour), weekly = windowView(u?.weekly);
  const alerts = Array.isArray(state?.alerts) ? state.alerts.filter(x => x && x.account === a.id) : [];
  const order = a.engine && Array.isArray(state?.order?.[a.engine]) ? state.order[a.engine] : [];
  let status = 'unknown';
  if (state) {
    if (u?.signedIn === false || alerts.some(x => x.kind === 'signedOut')) status = 'signedOut';
    else if (alerts.some(x => x.kind === 'overCap') || u?.held === true) status = 'overCap';
    else if (order[0] === a.id) status = 'active';
    else if (order.includes(a.id)) status = 'backup';
  }
  const resets = [fiveHour,weekly].map(w => w && w.resetsAt ? Date.parse(w.resetsAt) : null).filter(t => t !== null);
  return {id:a.id,engine:a.engine,kind:a.kind,origin:a.origin,priority:a.priority,status,fiveHour,weekly,
    monthUsd:numeric(u?.monthUsd),cap:a.cap,resetsAt:resets.length ? new Date(Math.min(...resets)).toISOString() : null};
}

// accounts/<step>.json (account-exec.cjs): {v:1,step,account,engine,model?}. Ids `known` rejects and malformed files
// map to null. Returns step -> {account, model} (a lone artifact also answers for the dev-task `agent` step).
function readAccountArtifacts(dir, known) {
  const byStep = new Map();
  try {
    for (const f of fs.readdirSync(path.join(dir,'accounts')).filter(f => f.endsWith('.json'))) {
      try {
        const a = JSON.parse(fs.readFileSync(path.join(dir,'accounts',f),'utf8'));
        if (a && a.v === 1 && typeof a.account === 'string' && known(a.account))
          byStep.set(typeof a.step === 'string' && a.step ? a.step : f.slice(0,-5), {account:a.account,model:typeof a.model === 'string' && a.model ? a.model : null});
      } catch {}
    }
  } catch {}
  return step => byStep.get(step) ?? (step === 'agent' && byStep.size === 1 ? [...byStep.values()][0] : null);
}

// This month's workflow-step spend per pool account (API caps count it with the OMB ledger), unpriced: rows
// {id: account, model, input, output, cachedInput, costUsd}. Only attempts that recorded an account are read.
function accountStepRows(artifacts, now, ids) {
  const month = now.toISOString().slice(0,7), rows = [], seen = new Set();
  let metas = [];
  try { metas = fs.globSync('**/*.meta',{cwd:artifacts}); } catch { return rows; }
  for (const file of metas) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(artifacts,file),'utf8'));
      const started = Date.parse(meta.startedAt);
      if (typeof meta.name !== 'string' || !meta.dagRunId || !Number.isFinite(started) || new Date(started).toISOString().slice(0,7) !== month || started > now.getTime()) continue;
      const key = `${meta.name}/${meta.dagRunId}/${meta.attemptId}`;
      if (seen.has(key)) continue; seen.add(key);
      const dir = path.join(artifacts,file.slice(0,-5)), accountOf = readAccountArtifacts(dir,id => ids.has(id));
      const usage = readUsageFiles(dir);
      if (usage.present) {
        for (const r of usage.rows) {
          const step = accountOf(r.file.replace(/\.jsonl$/,''));
          if (step) rows.push({id:step.account,model:r.model ?? step.model,input:r.input,output:r.output,cachedInput:r.cachedInput,costUsd:r.costUsd});
        }
        continue;
      }
      const step = accountOf('agent');
      if (!step) continue;
      let text = '';
      try { text = fs.readFileSync(path.join(dir,'agent.txt'),'utf8'); } catch {}
      const provider = harnessProvider(text);
      if (provider !== 'unknown') rows.push({id:step.account,model:step.model,...normalizeHarness(text,provider)});
    } catch {}
  }
  return rows;
}

async function collect(env = process.env, now = new Date()) {
  const root = env.FYSO_ROOT, data = env.FYSO_DATA;
  if (!root || !data || !env.FYSO_DAGU_PORT || !env.FYSO_OMB_PORT) throw new Error('missing project environment');
  const month = now.toISOString().slice(0,7), from = `${month}-01`;
  const warnings = [], sources = {};
  const settingsPath = path.join(root,'project/observability.json');
  let settings = {monthlyApiUsd:null,longRunSeconds:600,maxRecentFailures:1,subscriptionPercent:null,billingKinds:{}};
  try {settings={...settings,...JSON.parse(fs.readFileSync(settingsPath,'utf8'))};} catch (e) {if (e.code !== 'ENOENT') warnings.push('invalidSettings');}
  const billing = {...kinds,...settings.billingKinds};
  const poolState = readPoolState(data), accounts = poolAccounts(root, poolState), pooled = accounts.length > 0;
  const accountById = new Map(accounts.map(a => [a.id, a]));
  const map = accountsLib.instanceMap(data);
  const records = [], ledger = path.join(data,'omb/usage',`${month}.jsonl`);
  let invalidRows=0;
  try {
    for (const line of fs.readFileSync(ledger,'utf8').split('\n').filter(Boolean)) {
      try {
        const r = JSON.parse(line);
        if (!r.botId || !r.threadId || !r.at || !r.model || numeric(r.input) === null || numeric(r.output) === null) throw new Error('invalid row');
        if (r.at.slice(0,7) !== month || Date.parse(r.at) > now.getTime()) continue;
        // Pool instances have generated ids, unknown to `billing`: their account's kind classifies them.
        const account = pooled ? map.accountOf(r.instanceId) : null;
        const kind = billing[r.instanceId] ?? accountById.get(account)?.kind;
        records.push({id:`omb:${r.at}|${r.threadId}|${r.botId}`,source:'omb',day:r.at.slice(0,10),engine:typeof r.instanceId === 'string' ? r.instanceId : 'unknown',reasoning:numeric(r.reasoning),threadId:r.threadId,turnId:r.turnId,parent:r.parent,bot:r.botName || r.botId,model:r.model,
          billingKind:['api','subscription'].includes(kind) ? kind : 'unknown',account,
          input:(r.usageStatus==='unavailable'||(!r.usageStatus&&!r.input&&!r.output))?null:numeric(r.input),output:(r.usageStatus==='unavailable'||(!r.usageStatus&&!r.input&&!r.output))?null:numeric(r.output),cachedInput:numeric(r.cachedInput),costUsd:numeric(r.costUsd),costSource:r.costSource || 'reported'});
      } catch {invalidRows++;}
    }
    sources.ledger='ok';
  } catch(e) {sources.ledger=e.code==='ENOENT'?'empty':'unavailable';}
  if (invalidRows) warnings.push('invalidLedgerRows');

  async function get(port, endpoint, auth) {
    const res = await fetch(`http://127.0.0.1:${port}${endpoint}`,{headers:auth?{Authorization:auth}:{},signal:AbortSignal.timeout(10000)});
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
  let traces = [], tracesTruncated=false;
  try {
    let offset=0;
    for (let page=0;page<5;page++) {
      const res=await get(env.FYSO_OMB_PORT,`/api/usage/traces?from=${from}&limit=100&offset=${offset}`);
      if (!Array.isArray(res.roots)) throw new Error('invalid traces');
      traces.push(...res.roots.map(r=>pick(r,['id','source','startedAt','endedAt','running','bots','usageStatus','durationMs','steps','tools','errors'])));
      if (res.next === undefined) break;
      offset=res.next; if(page===4) tracesTruncated=true;
    }
    sources.traces='ok';
  } catch {sources.traces='unavailable';}
  // OMB reports every Claude/Codex/Grok instance; an API-key engine has no subscription window of its own.
  const subscribed=r=>billing[r.instanceId]!=='api';
  // The provider endpoints behind plan-usage are rate limited: reuse a check younger than SUBSCRIPTION_MAX_AGE_MS.
  let subscription=[];
  try {
    const previous=JSON.parse(fs.readFileSync(path.join(data,'panel/observability.json'),'utf8')).subscription;
    const fresh=Array.isArray(previous) && previous.length>0 && previous.every(r=>now.getTime()-Date.parse(r.checkedAt)<SUBSCRIPTION_MAX_AGE_MS && Date.parse(r.checkedAt)<=now.getTime());
    if (fresh) subscription=previous.map(r=>pick(r,['instanceId','engine','plan','window','usedPercent','resetsAt','checkedAt']));
    subscription=subscription.filter(subscribed);
  } catch {}
  if (subscription.length) sources.subscription='ok';
  else try {subscription=normalizePlanUsage(await get(env.FYSO_OMB_PORT,'/api/plan-usage')).filter(subscribed); sources.subscription=subscription.length?'ok':'empty';}
  catch {sources.subscription='unavailable';}
  let runs=[],runsTruncated=false;
  const auth='Basic '+Buffer.from(`${env.FYSO_ADMIN_USER}:${env.FYSO_ADMIN_PASSWORD}`).toString('base64');
  const runShape = r => ({id:r.dagRunId,dag:r.name,statusLabel:r.statusLabel,startedAt:r.startedAt,finishedAt:r.finishedAt,retries:r.autoRetryCount ?? 0,sourceThread:null,sourceTurn:null});
  async function origin(run) {
    try {
      const outputs=(await get(env.FYSO_DAGU_PORT,`/api/v1/dag-runs/${encodeURIComponent(run.dag)}/${encodeURIComponent(run.id)}/outputs`,auth)).outputs || {};
      const context=typeof outputs.origin==='string' ? JSON.parse(outputs.origin) : outputs.origin || {};
      run.sourceThread=context.thread || null; run.sourceTurn=context.turn || null;
      run.provider=context.provider || null; run.model=context.model || null;
    } catch {warnings.push('runDetailsUnavailable');}
  }
  try {
    const res=await get(env.FYSO_DAGU_PORT,'/api/v1/dag-runs?limit=100',auth);
    if (!Array.isArray(res.dagRuns)) throw new Error('invalid runs');
    runsTruncated=!!res.nextCursor;
    runs=res.dagRuns.map(runShape);
    for (const run of runs.filter(r=>isDevTask(r.dag))) await origin(run);
    sources.runs='ok';
  } catch {sources.runs='unavailable';}
  let artifactFailures=0,invalidUsageRows=0;
  const artifacts=path.join(data,'dagu/data/artifacts');
  const accountKind = id => id && accountById.get(id)?.kind === 'api' ? 'api' : null;
  const engineKind = provider => ['api','subscription'].includes(billing[provider]) ? billing[provider] : 'unknown';
  try {
    const attempts=[],identities=new Set();
    for (const file of fs.globSync('**/*.meta',{cwd:artifacts})) {
      try {
        const meta=JSON.parse(fs.readFileSync(path.join(artifacts,file),'utf8'));
        if (typeof meta.name!=='string' || !meta.dagRunId || !meta.startedAt || new Date(meta.startedAt).toISOString().slice(0,7)!==month) continue;
        const id=`harness:${meta.name}/${meta.dagRunId}/${meta.attemptId}`;
        if (identities.has(id)) continue; identities.add(id);
        // Derive the artifact directory from the metadata FILE, never trust meta.dir.
        const dir=path.join(artifacts,file.slice(0,-5));
        const usage=readUsageFiles(dir); invalidUsageRows+=usage.invalid;
        let text='',provider='unknown';
        if (!usage.present) {
          try {text=fs.readFileSync(path.join(dir,'agent.txt'),'utf8');} catch {}
          provider=harnessProvider(text);
        }
        // Workflows outside dev-task count only when they publish usage; dev-task keeps an explicit unknown attempt.
        if (!usage.present && provider==='unknown' && !isDevTask(meta.name)) continue;
        attempts.push({id,meta,usage,text,provider,accountOf:pooled ? readAccountArtifacts(dir,a=>accountById.has(a)) : null});
      } catch {artifactFailures++;}
    }
    // Runs with usage stay listed even when the bounded recent list no longer contains them.
    const missing=[...new Map(attempts.filter(a=>!runs.some(r=>r.id===a.meta.dagRunId && r.dag===a.meta.name))
      .sort((a,b)=>Date.parse(b.meta.startedAt)-Date.parse(a.meta.startedAt))
      .map(a=>[`${a.meta.name}/${a.meta.dagRunId}`,a.meta])).values()];
    if (missing.length>maxRunDetails) runsTruncated=true;
    for (const meta of missing.slice(0,maxRunDetails)) {
      try {
        const detail=await get(env.FYSO_DAGU_PORT,`/api/v1/dag-runs/${encodeURIComponent(meta.name)}/${encodeURIComponent(meta.dagRunId)}`,auth);
        const run=runShape(detail.dagRunDetails); if (isDevTask(run.dag)) await origin(run); runs.push(run);
      } catch {warnings.push('runDetailsUnavailable');}
    }
    for (const {id,meta,usage,text,provider,accountOf} of attempts) {
      const bot=isDevTask(meta.name) ? 'Builder' : meta.name;
      const day=new Date(meta.startedAt).toISOString().slice(0,10);
      if (usage.present) {
        for (const r of usage.rows) {
          const account = accountOf ? accountOf(r.file.replace(/\.jsonl$/,''))?.account ?? null : null;
          records.push({id:`${id}/${r.file}:${r.line}`,source:'harness',day,engine:r.provider,reasoning:null,bot,model:r.model ?? r.provider,billingKind:accountKind(account) ?? engineKind(r.provider),account,
          input:r.input,output:r.output,cachedInput:r.cachedInput,costUsd:r.costUsd,costSource:'reported',runId:meta.dagRunId});
        }
        continue;
      }
      const step = accountOf ? accountOf('agent') : null, account = step?.account ?? null;
      records.push({id,source:'harness',day,engine:provider,reasoning:null,bot,model:runs.find(r=>r.id===meta.dagRunId && r.dag===meta.name)?.model || step?.model || provider,billingKind:provider === 'unknown' ? 'unknown' : accountKind(account) ?? 'subscription',account,...normalizeHarness(text,provider),costSource:'reported',runId:meta.dagRunId});
    }
    sources.harness='ok';
  } catch {sources.harness='unavailable';}
  if (artifactFailures) warnings.push('invalidArtifacts');
  if (invalidUsageRows) warnings.push('invalidUsageRows');
  // Runs without any usage artifact still have an explicitly unknown consumption record.
  for (const run of runs.filter(r=>isDevTask(r.dag) && r.startedAt?.startsWith(month))) {
    if (!records.some(r=>r.source==='harness' && r.runId===run.id)) records.push({id:`uncovered:${run.dag}/${run.id}`,source:'harness',day:run.startedAt.slice(0,10),engine:'unknown',reasoning:null,bot:'Builder',model:'unknown',billingKind:'unknown',input:null,output:null,cachedInput:null,costUsd:null,costSource:null,runId:run.id});
  }
  const pricing=loadPricing(root,warnings);
  applyPricing(records,pricing);
  const turns=new Map(records.filter(r=>r.source==='omb' && r.turnId).map(r=>[`${r.threadId}~${r.turnId}`,r]));
  const rootOf = row => {
    let current=row;
    const seen=new Set();
    while (current.parent) {
      const key=`${current.parent.threadId}~${current.parent.turnId}`;
      if (seen.has(key) || !turns.has(key)) return key;
      seen.add(key); current=turns.get(key);
    }
    return current.turnId ? `${current.threadId}~${current.turnId}` : `row:${current.id.slice(4)}`;
  };
  for (const trace of traces) {
    const key=trace.id.startsWith('row~') ? 'row:'+decodeURIComponent(trace.id.slice(4)) : trace.id.split('~').map(decodeURIComponent).join('~');
    trace.usage=aggregate(records.filter(r=>r.source==='omb' && rootOf(r)===key)).totals;
  }
  for (const run of runs) {
    run.usage=aggregate(records.filter(r=>r.source==='harness' && r.runId===run.id)).totals;
    const turn=turns.get(`${run.sourceThread}~${run.sourceTurn}`);
    const key=turn ? rootOf(turn) : `${run.sourceThread}~${run.sourceTurn}`;
    run.traceId=traces.find(t=>t.id.split('~').map(decodeURIComponent).join('~')===key)?.id || null;
  }
  runs.sort((a,b)=>Date.parse(b.startedAt)-Date.parse(a.startedAt));
  const usage=aggregate(records);
  let poolOut=null;
  if (pooled) {
    usage.byAccount=Object.fromEntries(accounts.map(a=>[a.id,aggregate(records.filter(r=>r.account===a.id)).totals]));
    const views=accounts.map(a=>accountView(a,poolState));
    const budgets=views.filter(v=>v.kind==='api' && numeric(v.cap.monthlyUsd)!==null && v.monthUsd!==null && v.monthUsd>=v.cap.monthlyUsd).map(v=>({account:v.id,value:v.monthUsd,limit:v.cap.monthlyUsd}));
    const allOverCap=[...new Set((Array.isArray(poolState?.alerts)?poolState.alerts:[]).filter(x=>x && x.kind==='allOverCap').map(x=>accountById.get(x.account)?.engine).filter(Boolean))];
    poolOut={views,pool:{apiBudgets:budgets,allOverCap,
      accountOf:id=>map.accountOf(id),
      capOf:(instanceId,window)=>{const a=accountById.get(map.accountOf(instanceId)); return a && a.kind!=='api' ? numeric(a.cap[window]) : null;}}};
  }
  const daily=aggregate(records,['day','bot','model','engine']).groups;
  return {version:2,collectedAt:now.toISOString(),from,to:now.toISOString().slice(0,10),sources,warnings:[...new Set(warnings)],invalidRows,
    coverage:{tracesTruncated,runsTruncated},usage,daily,subscription,pricing:pricing.info,traces,runs,alerts:makeAlerts(settings,usage.totals,runs,traces,now.getTime(),subscription,poolOut?.pool),...(poolOut?{accounts:poolOut.views}:{})};
}

if (require.main === module) {
  const started=performance.now();
  collect().then(result=>{
    require("./bot-versioning.cjs").write();
    const target=path.join(process.env.FYSO_DATA,'panel/observability.json');
    fs.mkdirSync(path.dirname(target),{recursive:true});
    const temp=target+`.${process.pid}.tmp`;
    fs.writeFileSync(temp,JSON.stringify(result),{mode:0o600}); fs.renameSync(temp,target);
    console.log(JSON.stringify({collectedAt:result.collectedAt,sources:result.sources,records:result.usage.totals.turns,durationMs:Math.round(performance.now()-started)}));
  }).catch(()=>{console.error('observability collection failed; previous snapshot retained');process.exitCode=1;});
}
module.exports={accountStepRows,normalizeHarness,readUsageFiles,normalizePlanUsage,aggregate,makeAlerts,loadPricing,estimateUsd,applyPricing,collect};
