// Telemetry sender (D119): contract, sanitization, sources, outbox and preview, against a fake Dagu,
// a fake process-compose and collector. An optional private fixture runs the collector's own validator.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const http = require('node:http');
const zlib = require('node:zlib');
const {execFile, execFileSync} = require('node:child_process');
const run = (args, options) => new Promise((resolve, reject) =>
  execFile(process.execPath, args, options, (error, stdout) => (error ? reject(error) : resolve(stdout))));

const repo = path.join(__dirname, '..');
const script = path.join(repo, 'template/framework/scripts/telemetry-push.cjs');
const telemetry = require(script);
let schema, redact;
const SHARED_FIELDS = ['v', 'kind', 'ts', 'installId', 'framework', 'extensions', 'env'];
const KIND_FIELDS = new Map([
  ['dag_failure', ['dag', 'step', 'exitCode', 'message']],
  ['process_crash', ['process', 'exitCode', 'message', 'restarts']],
  ['observability', ['summary']],
]);

function validateEvent(event, installId) {
  const fields = KIND_FIELDS.get(event.kind);
  assert.ok(fields, 'unknown event kind');
  assert.equal(event.v, 1);
  assert.equal(event.installId, installId);
  assert.ok(Number.isFinite(Date.parse(event.ts)));
  for (const field of [...SHARED_FIELDS, ...fields]) assert.ok(Object.hasOwn(event, field), `missing field ${field}`);
  for (const field of Object.keys(event)) {
    assert.ok(SHARED_FIELDS.includes(field) || fields.includes(field), `unknown field ${field}`);
  }
  return schema ? schema.validateEvent(event, installId, Date.now()) : event;
}

const HOME = os.homedir();
const RUN_ID = 'run-0001';
const TRACE_MARK = 'TRACE-CONVERSATION-7f3a';
const RUN_MARK = 'RUN-ROW-9c2b';
const PROMPT_MARK = 'synthetic requester prompt with ordinary project text';
// Every seeded value that must never leave the machine.
const SEEDED = {
  macHome: path.posix.join('/', 'Users', 'fixture-user', 'projects', 'acme'),
  linuxHome: path.posix.join('/', 'home', 'fixture-user', 'projects', 'acme'),
  windowsHome: path.win32.join('C:\\', 'Users', 'fixture-user', 'projects', 'acme'),
  realHome: path.join(HOME, 'secret-project'),
  rootVariable: '${FYSO_ROOT}/project/workflows/boom.yaml',
  email: 'jane.doe@example.com',
  github: 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8',
  anthropic: 'sk-ant-' + 'api03-abcdefghijklmnopqrstuvwxyz012345',
  aws: 'AKIA' + 'IOSFODNN7EXAMPLE',
  assignment: 'GITHUB_TOKEN=' + 'plainvalue123456',
  json: '"password": "hunter2-very-secret"',
  bearer: 'Authorization: Bearer ' + 'abcdefghijklmnop0123456789',
  jwt: 'eyJhbGciOiJIUzI1NiJ9.' + 'eyJzdWIiOiIxMjM0NTY3ODkwIn0.' + 'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  age: 'AGE-SECRET-KEY-1' + 'QQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQQ',
  url: 'https://admin:' + 'pa55word@example.org/x',
};
// The substring that proves each seeded value leaked.
const LEAKS = ['fixture-user', HOME, '${FYSO_ROOT}', 'jane.doe', 'A1b2C3d4E5f6', 'abcdefghijklmnopqrstuvwxyz012345', 'IOSFODNN7EXAMPLE',
  'plainvalue123456', 'hunter2', 'abcdefghijklmnop0123456789', 'SflKxwRJSMeKKF2QT4', 'QQQQQQQQQQQQ', 'pa55word', TRACE_MARK, RUN_MARK, PROMPT_MARK];

const listen = (server, ...args) => new Promise(resolve => server.listen(...args, resolve));
const close = server => new Promise(resolve => server.close(() => resolve()));

function fakeDagu(state) {
  return http.createServer((req, res) => {
    const send = body => { res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify(body)); };
    const url = new URL(req.url, 'http://x');
    state.calls.push(url.pathname + url.search);
    if (url.pathname === '/api/v1/dag-runs') {
      const offset = Number(url.searchParams.get('cursor') || 0);
      if (offset && state.pageFailure === offset) return res.writeHead(503).end();
      const limit = Number(url.searchParams.get('limit') || state.runs.length);
      const end = offset + limit;
      return send({dagRuns: state.runs.slice(offset, end),
        ...(end < state.runs.length ? {nextCursor: String(end)} : {})});
    }
    if (url.pathname === `/api/v1/dag-runs/boom/${RUN_ID}`) return send({dagRunDetails: {name: 'boom', dagRunId: RUN_ID, statusLabel: 'failed', nodes: [
      {statusLabel: 'succeeded', step: {id: 'prep', name: 'prep'}},
      {statusLabel: 'failed', error: `exit status 3: ${PROMPT_MARK}`, step: {id: 'fail', name: 'fail'}}]}});
    if (state.details?.has(url.pathname)) return send({dagRunDetails: {nodes: state.details.get(url.pathname)}});
    if (url.pathname === '/api/v1/dag-runs/agentic/run-agent') return send({dagRunDetails: {name: 'agentic', dagRunId: 'run-agent', statusLabel: 'failed', nodes: [
      {statusLabel: 'failed', error: 'harness exited with exit status 1', step: {id: 'think', name: 'think', executorConfig: {type: 'harness'}}}]}});
    if (url.pathname.startsWith('/api/v1/dag-runs/agentic/run-agent/steps/')) return send({content: `PROMPT-MARK ${SEEDED.email}`});
    if (url.pathname === `/api/v1/dag-runs/boom/${RUN_ID}/steps/fail/log`) {
      assert.equal(url.searchParams.get('tail'), '50');
      if (url.searchParams.get('stream') === 'stderr') return send({content: `fatal: cannot open ${SEEDED.macHome}/x\n${Object.values(SEEDED).join('\n')}`});
      return send({content: Array.from({length: 120}, (_, i) => `out line ${i} in ${state.root}/project`).join('\n')});
    }
    res.writeHead(404).end();
  });
}

function fakeProcessCompose(state) {
  return http.createServer((req, res) => {
    state.calls.push(req.url);
    const send = body => { res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify(body)); };
    if (req.url === '/processes') return send({data: state.processes});
    const m = /^\/process\/logs\/([^/]+)\/0\/50$/.exec(req.url);
    if (m) return send({logs: ['starting', PROMPT_MARK, `listening on ${state.root}/.data/sock`, `boom ${SEEDED.email} ${SEEDED.assignment}`]});
    res.writeHead(404).end();
  });
}

// The fake collector applies the contract before accepting a batch.
function fakeCollector(state) {
  return http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      state.requests.push({method: req.method, url: req.url, headers: req.headers, body});
      let status = state.statuses.length ? state.statuses.shift() : 202;
      if (status === 202) {
        try {
          const lines = zlib.gunzipSync(body).toString('utf8').split('\n').filter(Boolean);
          for (const line of lines) {
            const event = validateEvent(JSON.parse(line), req.headers['x-fyso-install']);
            if (redact) state.redactions += redact.redactEvent(event).count;
          }
        } catch (error) { state.rejections.push(error.message); status = 422; }
      }
      res.writeHead(status, {'Content-Type': 'application/json'}).end('{}');
    });
  });
}

let tmp, dagu, pc, collector, socket;
const state = {calls: [], runs: [], processes: [], requests: [], statuses: [], rejections: [], redactions: 0};

function project(name) {
  const root = path.join(tmp, name);
  fs.mkdirSync(path.join(root, '.data/panel'), {recursive: true});
  fs.writeFileSync(path.join(root, '.copier-answers.yml'), '_commit: v1.2.3-4-gabc1234\n_src_path: gh:fyso-dev/agentic-framework\n');
  fs.writeFileSync(path.join(root, '.copier-answers.ext-biz.yml'), '_commit: v0.8.13\n');
  fs.writeFileSync(path.join(root, 'mise.toml'), '[tools]\n"aqua:dagucloud/dagu" = "2.24.0"\n"npm:openmausbot" = "0.1.141"\n');
  fs.writeFileSync(path.join(root, '.data/panel/observability.json'), JSON.stringify({
    version: 2, usage: {totals: {turns: 3, input: 100, output: 20, cachedInput: null, missingCost: 1}},
    traces: [{id: TRACE_MARK, title: `chat with ${SEEDED.email}`}], runs: [{id: RUN_MARK, dag: 'boom'}],
    alerts: [{kind: 'failures', value: 1, limit: 1}, {kind: 'longConversation', traceId: TRACE_MARK, value: 900, limit: 600},
      {kind: 'longRun', runId: RUN_MARK, dag: 'boom', value: 700, limit: 600}],
    warnings: ['runDetailsUnavailable', PROMPT_MARK], invalidRows: 2}));
  state.root = root;
  return root;
}

function env(root, extra = {}) {
  return {HOME, FYSO_ROOT: root, FYSO_DATA: path.join(root, '.data'), FYSO_DAGU_PORT: String(dagu.address().port),
    FYSO_ADMIN_USER: 'admin', FYSO_ADMIN_PASSWORD: 'pw', FYSO_PROJECT: `telemetry-test-${process.pid}`, FYSO_HTTP_PORT: '1',
    FYSO_FRAMEWORK_ENGINE: 'claude', FYSO_CONFINE: 'off',
    FYSO_TELEMETRY_URL: `http://127.0.0.1:${collector.address().port}`, FYSO_TELEMETRY_KEY: 'test-ingest-key', ...extra};
}

function reset({runs = true, processes = true} = {}) {
  const now = Date.now();
  state.calls = []; state.requests = []; state.statuses = []; state.rejections = []; state.redactions = 0; state.pageFailure = null; state.details = null;
  state.runs = runs ? [{dagRunId: RUN_ID, name: 'boom', statusLabel: 'failed', status: 2,
    startedAt: new Date(now - 60000).toISOString(), finishedAt: new Date(now - 30000).toISOString()}] : [];
  state.processes = processes ? [
    {name: 'crashy', status: 'Restarting', restarts: 6, exit_code: 7, is_running: false},
    {name: 'once', status: 'Completed', restarts: 0, exit_code: 2, is_running: false, process_end_time: '2026-12-10T10:00:00Z'},
    {name: 'healthy', status: 'Running', restarts: 3, exit_code: 0, is_running: true},
    {name: 'done', status: 'Completed', restarts: 0, exit_code: 0, is_running: false}] : [];
}

test('a failed agent step sends a structured exit status and never reads its log', async () => {
  reset({processes: false});
  const now = Date.now();
  state.runs = [{dagRunId: 'run-agent', name: 'agentic', statusLabel: 'failed', status: 2,
    startedAt: new Date(now - 60000).toISOString(), finishedAt: new Date(now - 30000).toISOString()}];
  const root = project('agent');
  const [event] = (await telemetry.preview(env(root))).map(l => JSON.parse(l)).filter(e => e.kind === 'dag_failure');
  assert.equal(event.dag, 'agentic'); assert.equal(event.step, 'think'); assert.equal(event.exitCode, 1);
  assert.equal(event.message, 'Workflow step exited with code 1');
  assert.ok(!('logTail' in event));
  assert.ok(!state.calls.some(c => c.includes('/steps/')), state.calls.join(' '));
});

const outbox = root => path.join(root, '.data/telemetry/outbox');
const outboxFiles = root => { try { return fs.readdirSync(outbox(root)).sort(); } catch { return []; } };
const outboxText = root => outboxFiles(root).map(f => zlib.gunzipSync(fs.readFileSync(path.join(outbox(root), f))).toString('utf8')).join('');

before(async () => {
  const contract = process.env.FYSO_TEST_TELEMETRY_CONTRACT_DIR;
  if (contract) {
    schema = await import(pathToFileURL(path.resolve(contract, 'schema.mts')));
    redact = await import(pathToFileURL(path.resolve(contract, 'redact.mts')));
  }
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-telemetry-'));
  dagu = fakeDagu(state); await listen(dagu, 0, '127.0.0.1');
  collector = fakeCollector(state); await listen(collector, 0, '127.0.0.1');
  socket = `/tmp/fyso-telemetry-test-${process.pid}-1.sock`;
  fs.rmSync(socket, {force: true});
  pc = fakeProcessCompose(state); await listen(pc, socket);
});

after(async () => {
  await Promise.all([close(dagu), close(collector), close(pc)]);
  fs.rmSync(socket, {force: true});
  fs.rmSync(tmp, {recursive: true, force: true});
});

test('produces the expected structured fields for all three v1 event kinds', async () => {
  reset();
  const root = project('schema');
  const lines = await telemetry.preview(env(root));
  const events = lines.map(l => JSON.parse(l));
  assert.deepEqual([...new Set(events.map(e => e.kind))].sort(), ['dag_failure', 'observability', 'process_crash']);
  const id = fs.readFileSync(path.join(root, '.data/telemetry/install-id'), 'utf8').trim();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  for (const event of events) {
    validateEvent(event, id);
    if (redact) assert.equal(redact.redactEvent(event).count, 0, 'collector would redact the event');
    assert.equal(event.installId, id);
    assert.equal(event.framework, 'v1.2.3-4-gabc1234');
    assert.deepEqual(event.extensions, [{id: 'biz', version: 'v0.8.13'}]);
    assert.ok(['<4', '4-8', '8-16', '16-32', '32-64', '>64'].includes(event.env.ramGb));
    assert.ok(['<5', '5-20', '>20'].includes(event.env.diskFreeGb));
    assert.equal(event.env.dagu, '2.24.0');
    assert.equal(event.env.omb, '0.1.141');
    // No machine identity anywhere, and no grouping fingerprint.
    for (const key of ['hostname', 'host', 'user', 'username', 'ip', 'mac', 'serial', 'fingerprint'])
      assert.ok(!JSON.stringify(event).includes(`"${key}"`), key);
  }
  const dag = events.find(e => e.kind === 'dag_failure');
  assert.equal(dag.dag, 'boom'); assert.equal(dag.step, 'fail'); assert.equal(dag.exitCode, 3);
  assert.ok(!('process' in dag) && !('summary' in dag) && !('restarts' in dag));
  assert.ok(!('logTail' in dag));
  assert.equal(dag.message, 'Workflow step exited with code 3');
  const crashes = events.filter(e => e.kind === 'process_crash');
  assert.deepEqual(crashes.map(e => e.process).sort(), ['crashy', 'once']);
  for (const e of crashes) assert.ok(!('dag' in e) && !('step' in e) && !('summary' in e) && !('logTail' in e));
  assert.ok(!state.calls.some(call => call.includes('/steps/') || call.startsWith('/process/logs/')));
  assert.equal(crashes.find(e => e.process === 'crashy').restarts, 6);
  const obs = events.find(e => e.kind === 'observability');
  assert.deepEqual(Object.keys(obs.summary), ['totals', 'alerts', 'warnings', 'invalidRows']);
  assert.deepEqual(obs.summary.alerts, ['failures 1/1', 'longConversation 900/600', 'longRun 700/600']);
  assert.deepEqual(obs.summary.warnings, ['runDetailsUnavailable']);
  assert.equal(obs.summary.invalidRows, 2);
  assert.ok(!('dag' in obs) && !('process' in obs) && !('message' in obs));
  // The validator is strict: an unknown or cross-kind field is rejected.
  assert.throws(() => validateEvent({...dag, process: 'x'}, id), /unknown field/);
  assert.throws(() => validateEvent({...obs, hostname: 'x'}, id), /unknown field/);
});

test('traces, runs and their IDs never appear in the output', async () => {
  reset();
  const root = project('observability');
  const text = (await telemetry.preview(env(root))).join('\n');
  for (const mark of [TRACE_MARK, RUN_MARK, '"traces"', '"runs"', 'chat with']) assert.ok(!text.includes(mark), mark);
});

test('seeded home paths, emails and secrets never reach the preview or the outbox', async () => {
  reset();
  const root = project('sanitize');
  const snapshot = path.join(root, '.data/panel/observability.json');
  const observation = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
  observation.usage.totals.privateCounter = 1;
  observation.alerts.push({kind: PROMPT_MARK}, {kind: 'budget', value: PROMPT_MARK, engine: PROMPT_MARK});
  fs.writeFileSync(snapshot, JSON.stringify(observation));
  const cli = await run([script, '--preview'], {env: env(root), encoding: 'utf8'});
  assert.ok(cli.includes('"dag_failure"'));
  // Sanitization happens before the outbox: an unreachable collector leaves the batch on disk.
  await telemetry.push(env(root, {FYSO_TELEMETRY_URL: 'http://127.0.0.1:9'}));
  const queued = outboxText(root);
  assert.ok(queued.includes('"dag_failure"'));
  for (const [where, text] of [['preview', cli], ['outbox', queued]]) {
    for (const leak of [...LEAKS, root]) assert.ok(!text.includes(leak), `${where} leaks ${leak}`);
    assert.ok(!text.includes('logTail'), where);
    assert.ok(!text.includes('privateCounter'), where);
  }
  // Unit level: every rule, including Windows paths with forward slashes.
  const clean = telemetry.sanitizer({HOME, FYSO_ROOT: '/srv/fyso/acme'});
  const windowsForward = 'C:' + path.posix.join('/', 'Users', 'fixture-user', 'a');
  assert.equal(clean(`${windowsForward} /srv/fyso/acme/b`), '<home>/a <project>/b');
  assert.equal(clean(SEEDED.windowsHome), '<home>\\projects\\acme');
  const macTemp = path.posix.join('/', 'var', 'folders', '6b', 'abc123', 'T');
  assert.equal(clean(`${macTemp}/x and /private${macTemp}/y`), '<tmp>/T/x and <tmp>/T/y');
  assert.equal(clean('\u001b[90m12:39AM\u001b[0m \u001b[32mINF\u001b[0m done'), '12:39AM INF done');
});

test('preview prints the queued batches and the new events, and contacts no collector', async () => {
  reset();
  const root = project('preview');
  await telemetry.push(env(root, {FYSO_TELEMETRY_URL: 'http://127.0.0.1:9'}));
  const queued = outboxText(root).split('\n').filter(Boolean);
  assert.ok(queued.length >= 3, queued.join('\n'));
  const cursor = fs.readFileSync(path.join(root, '.data/telemetry/cursor'), 'utf8');
  reset({runs: false, processes: false});
  const lines = await telemetry.preview(env(root));
  assert.deepEqual(lines, queued, 'nothing new: exactly the queued events');
  assert.equal(state.requests.length, 0, 'no request reached the collector');
  assert.equal(fs.readFileSync(path.join(root, '.data/telemetry/cursor'), 'utf8'), cursor, 'preview leaves the cursor');
  // What preview shows is what the next send posts.
  await telemetry.push(env(root));
  const posted = state.requests.flatMap(r => zlib.gunzipSync(r.body).toString('utf8').split('\n').filter(Boolean));
  assert.deepEqual(posted, lines);
});

test('older outbox batches cannot bypass structured preview or transmission', async () => {
  reset({runs: false, processes: false});
  const root = project('legacy-outbox');
  const [line] = await telemetry.preview(env(root));
  const event = JSON.parse(line);
  fs.rmSync(path.join(root, '.data/panel/observability.json'));
  fs.mkdirSync(outbox(root), {recursive: true});
  const legacy = Buffer.from(zlib.gzipSync(JSON.stringify({...event,
    summary: {...event.summary, warnings: [PROMPT_MARK]}}) + '\n'));
  const {summary, ...common} = event;
  const legacyFailure = {...common, kind: 'dag_failure', dag: 'fixture', step: 'work', exitCode: 1,
    message: 'Workflow step exited with code 1', logTail: PROMPT_MARK};
  const logs = zlib.gzipSync(line + '\n' + JSON.stringify(legacyFailure) + '\n');
  const oldName = '000000000000001-legacy.jsonl.gz';
  const logsName = '000000000000002-logs.jsonl.gz';
  const safeName = '000000000000003-structured.jsonl.gz';
  fs.writeFileSync(path.join(outbox(root), oldName), legacy);
  fs.writeFileSync(path.join(outbox(root), logsName), logs);
  fs.writeFileSync(path.join(outbox(root), safeName), zlib.gzipSync(line + '\n'));

  assert.deepEqual(await telemetry.preview(env(root)), [line]);
  assert.deepEqual(outboxFiles(root), [oldName, logsName, safeName], 'preview does not move or discard batches');
  assert.equal(state.requests.length, 0);
  const result = await telemetry.push(env(root));
  assert.equal(result.sent, 1);
  assert.equal(result.quarantined, 2);
  assert.deepEqual(state.requests.map(request => zlib.gunzipSync(request.body).toString()), [line + '\n']);
  const archived = path.join(root, '.data/telemetry/quarantine');
  assert.deepEqual(fs.readdirSync(archived).map(name => fs.readFileSync(path.join(archived, name))).sort(Buffer.compare),
    [legacy, logs].sort(Buffer.compare));
  assert.deepEqual(outboxFiles(root), []);
});

function backlog(now, count) {
  return Array.from({length: count}, (_, i) => ({
    name: `fixture-${count - i}`, dagRunId: `run-${count - i}`, statusLabel: 'failed',
    startedAt: new Date(now - 900_000 - i * 1000).toISOString(),
    finishedAt: new Date(now - 600_000 - Math.floor((i + 2) / 5) * 1000).toISOString(),
  }));
}

test('reads Dagu failures beyond the first 100 without skipping equal finish times', async () => {
  reset({processes: false});
  const root = project('dagu-backlog');
  fs.rmSync(path.join(root, '.data/panel/observability.json'));
  const now = Date.now();
  state.runs = backlog(now, 107);
  const result = await telemetry.push(env(root), now);
  const delivered = state.requests.flatMap(request => zlib.gunzipSync(request.body).toString().trim().split('\n').map(JSON.parse));
  assert.equal(result.events, 107);
  assert.deepEqual(new Set(delivered.map(event => event.dag)), new Set(state.runs.map(run => run.name)));
  const listCalls = state.calls.filter(call => call.startsWith('/api/v1/dag-runs?')).map(call => new URL(call, 'http://x').searchParams);
  assert.ok(listCalls.some(query => query.get('cursor') === '100'));
  assert.ok(listCalls.every(query => query.get('toDate') === String(Math.ceil(now / 1000))));
  state.requests = [];
  assert.equal((await telemetry.push(env(root), now + 1000)).events, 0);
  assert.equal(state.requests.length, 0);
});

test('different Dagu workflows can share a custom run ID, including at the cursor timestamp', async () => {
  reset({processes: false});
  const root = project('dagu-shared-run');
  fs.rmSync(path.join(root, '.data/panel/observability.json'));
  const now = Date.now();
  const run = (name, offset) => ({
    name, dagRunId: 'shared-id', statusLabel: 'failed',
    startedAt: new Date(now - 600_000 - offset).toISOString(),
    finishedAt: new Date(now - 300_000 - offset).toISOString(),
  });
  const early = run('earlier', 1000);
  state.runs = [run('first', 0), run('second', 0), early];
  const cursor = path.join(root, '.data/telemetry/cursor');
  fs.mkdirSync(path.dirname(cursor), {recursive: true});
  fs.writeFileSync(cursor, JSON.stringify({since: early.finishedAt, seen: ['shared-id']}) + '\n');

  const delivered = () => state.requests.flatMap(request =>
    zlib.gunzipSync(request.body).toString().trim().split('\n').map(line => JSON.parse(line).dag));
  assert.equal((await telemetry.push(env(root), now)).events, 3);
  assert.deepEqual(delivered().sort(), ['earlier', 'first', 'second']);

  state.requests = [];
  state.runs.unshift(run('late-at-same-boundary', 0));
  assert.equal((await telemetry.push(env(root), now + 1000)).events, 1);
  assert.deepEqual(delivered(), ['late-at-same-boundary']);
  assert.equal((await telemetry.push(env(root), now + 2000)).events, 0);
});

test('an incomplete Dagu page leaves the stored cursor frozen until a full retry', async () => {
  reset({processes: false});
  const root = project('dagu-cursor');
  fs.rmSync(path.join(root, '.data/panel/observability.json'));
  const now = Date.now();
  state.runs = backlog(now, 115);
  const cursor = path.join(root, '.data/telemetry/cursor');
  const initial = JSON.stringify({since: new Date(now - 1_500_000).toISOString(), seen: ['last-known']}) + '\n';
  fs.mkdirSync(path.dirname(cursor), {recursive: true});
  fs.writeFileSync(cursor, initial);
  state.pageFailure = 100;

  const failed = await telemetry.push(env(root), now);
  assert.equal(failed.sources.dagu, false);
  assert.equal(failed.events, 0);
  assert.equal(fs.readFileSync(cursor, 'utf8'), initial);
  assert.equal(state.requests.length, 0);

  state.pageFailure = null;
  const retried = await telemetry.push(env(root), now + 1000);
  assert.equal(retried.events, 115);
  assert.notEqual(fs.readFileSync(cursor, 'utf8'), initial);
});

test('sends with the contract headers; 202 removes the batch and the cursor stops a resend', async () => {
  reset();
  const root = project('send');
  const result = await telemetry.push(env(root));
  assert.equal(result.status, 'ok');
  assert.equal(state.rejections.length, 0, state.rejections.join('; '));
  assert.equal(state.redactions, 0);
  const [r] = state.requests;
  assert.equal(r.method, 'POST'); assert.equal(r.url, '/v1/events');
  assert.equal(r.headers.authorization, 'Bearer test-ingest-key');
  assert.equal(r.headers['content-type'], 'application/x-ndjson');
  assert.equal(r.headers['content-encoding'], 'gzip');
  assert.equal(r.headers['x-fyso-install'], fs.readFileSync(path.join(root, '.data/telemetry/install-id'), 'utf8').trim());
  assert.deepEqual(outboxFiles(root), []);
  // Same Dagu runs, same processes, same summary: nothing new is sent.
  state.requests = [];
  const again = await telemetry.push(env(root));
  assert.equal(again.events, 0); assert.equal(state.requests.length, 0);
});

for (const [status, kept, label] of [[422, false, 'invalid batch'], [400, false, 'bad request'], [403, false, 'other 4xx'],
  [413, false, 'too large'], [401, true, 'wrong key (D119: keep and report)'], [429, true, 'rate limited'], [500, true, 'server error'], [503, true, 'unavailable']]) {
  test(`${status} ${kept ? 'keeps' : 'drops'} the batch: ${label}`, async () => {
    reset();
    const root = project(`status-${status}`);
    state.statuses = [status];
    const result = await telemetry.push(env(root));
    assert.equal(outboxFiles(root).length, kept ? 1 : 0);
    if (status === 401) assert.equal(result.status, 'unauthorized');
    if (kept) {
      // Retried on the next run and removed once accepted.
      const retry = await telemetry.push(env(root));
      assert.equal(retry.sent, 1); assert.deepEqual(outboxFiles(root), []);
    }
  });
}

test('an unreachable collector or a missing key keeps the batch for the next run', async () => {
  reset();
  const root = project('unreachable');
  const off = await telemetry.push(env(root, {FYSO_TELEMETRY_URL: 'http://127.0.0.1:9'}));
  assert.equal(off.status, 'unreachable'); assert.equal(outboxFiles(root).length, 1);
  const noKey = await telemetry.push(env(root, {FYSO_TELEMETRY_KEY: ''}));
  assert.equal(noKey.status, 'no_key'); assert.equal(outboxFiles(root).length, 1);
  assert.equal(state.requests.length, 0);
  assert.equal((await telemetry.push(env(root))).sent, 1);
  assert.deepEqual(outboxFiles(root), []);
});

test('the outbox never exceeds its cap and drops the oldest batches first', async () => {
  reset({runs: false, processes: false});
  const root = project('cap');
  const p = telemetry.paths(env(root));
  const cap = 64 * 1024;
  const noise = i => JSON.stringify({i, pad: require('node:crypto').randomBytes(9000).toString('base64')});
  for (let i = 0; i < 40; i++) {
    telemetry.queue(p, [noise(i), noise(i + 1000)], 1000 + i, cap);
    const total = outboxFiles(root).reduce((n, f) => n + fs.statSync(path.join(outbox(root), f)).size, 0);
    assert.ok(total <= cap, `outbox ${total} > ${cap}`);
  }
  const names = outboxFiles(root);
  assert.ok(names.length > 1 && names.length < 40);
  assert.equal(names.at(-1).slice(0, 15), String(1039).padStart(15, '0'), 'newest kept');
  assert.ok(Number(names[0].slice(0, 15)) > 1000, 'oldest dropped');
  // The run respects the configured cap too.
  const result = await telemetry.push(env(root, {FYSO_TELEMETRY_URL: 'http://127.0.0.1:9', FYSO_TELEMETRY_OUTBOX_BYTES: String(cap)}));
  assert.equal(result.status, 'unreachable');
  assert.ok(outboxFiles(root).reduce((n, f) => n + fs.statSync(path.join(outbox(root), f)).size, 0) <= cap);
});

test(`a process crashes when it restarts more than ${telemetry.DEFAULTS.restartThreshold} times between sends`, async () => {
  reset({runs: false, processes: false});
  const root = project('restarts');
  fs.rmSync(path.join(root, '.data/panel/observability.json'));
  const crashes = async (procs, extra) => {
    state.processes = procs;
    const before = state.requests.length;
    await telemetry.push(env(root, extra));
    return state.requests.slice(before).flatMap(r => zlib.gunzipSync(r.body).toString('utf8').split('\n').filter(Boolean)).map(l => JSON.parse(l));
  };
  const running = restarts => [{name: 'omb', status: 'Running', restarts, exit_code: 0, is_running: true}];
  assert.equal((await crashes(running(3))).length, 0, 'three restarts: under the threshold');
  const [crash] = await crashes(running(4));
  assert.equal(crash.process, 'omb'); assert.equal(crash.restarts, 4);
  assert.equal((await crashes(running(7))).length, 0, 'three more since the last send');
  assert.equal((await crashes(running(8))).length, 1, 'four more since the last send');
  assert.equal((await crashes(running(2))).length, 0, 'process-compose restarted: counters start again');
  assert.equal((await crashes(running(1), {FYSO_TELEMETRY_RESTARTS: '0'})).length, 1, 'configurable threshold');
  const exited = [{name: 'job', status: 'Completed', restarts: 0, exit_code: 1, is_running: false, process_end_time: 't1'}];
  assert.equal((await crashes(exited)).length, 1, 'an exit with an error is reported');
  assert.equal((await crashes(exited)).length, 0, 'once');
});

test('the defaults are explicit and match the generated mise.toml', () => {
  assert.equal(telemetry.DEFAULTS.restartThreshold, 3);
  assert.equal(telemetry.DEFAULTS.outboxBytes, 1024 * 1024);
  const mise = fs.readFileSync(path.join(repo, 'template/mise.toml.jinja'), 'utf8');
  assert.match(mise, /^FYSO_TELEMETRY_URL = "https:\/\/telemetry\.fyso\.dev"$/m);
  assert.doesNotMatch(mise, /^FYSO_TELEMETRY_KEY\s*=/m);
  assert.match(mise, /^FYSO_TELEMETRY_RESTARTS = "3"$/m);
  assert.match(mise, /^FYSO_TELEMETRY_OUTBOX_BYTES = "1048576"$/m);
  assert.match(mise, /^\[tasks\."telemetry:preview"\]\n[^\n]*\nrun = "node framework\/scripts\/telemetry-push\.cjs --preview"$/m);
});

test('the scheduled workflow reloads project telemetry configuration just for the sender', () => {
  const yaml = fs.readFileSync(path.join(repo, 'template/framework/workflows/telemetry-push.yaml'), 'utf8');
  assert.match(yaml, /^name: fyso-telemetry-push$/m);
  assert.match(yaml, /^labels:\n {2}- fyso=system$/m);
  assert.match(yaml, /^schedule: "\*\/15 \* \* \* \*"$/m);
  assert.match(yaml, /^max_active_runs: 1$/m);
  assert.match(yaml, /^env:\n {2}- MISE_SOPS_AGE_KEY_FILE: \$\{FYSO_COMPOSIO_AGE_KEY_FILE\}$/m);
  assert.match(yaml, /^working_dir: \$\{FYSO_ROOT\}$/m);
  assert.match(yaml, /^ {4}run: node framework\/scripts\/run-telemetry\.cjs$/m);
  const daguLauncher = fs.readFileSync(path.join(repo, 'template/framework/scripts/run-dagu.sh'), 'utf8');
  assert.doesNotMatch(daguLauncher, /FYSO_TELEMETRY_KEY/);
  assert.equal(fs.readlinkSync(path.join(repo, 'template/project/workflows/fyso-telemetry-push.yaml')), '../../framework/workflows/telemetry-push.yaml');
  const source = fs.readFileSync(script, 'utf8');
  const requires = [...source.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map(m => m[1]);
  assert.ok(requires.length && requires.every(r => r.startsWith('node:')), requires.join(', '));
});

test('the scheduled sender receives only the telemetry and local source settings it needs', () => {
  const launcher = path.join(repo, 'template/framework/scripts/run-telemetry.cjs');
  const root = project('scheduled-sender');
  const childEnv = env(root, {FYSO_CONFINE: 'strict', FYSO_COMPOSIO_AGE_KEY_FILE: '/project-key',
    FYSO_UNRELATED_SECRET: 'ambient-secret', MISE_SOPS_AGE_KEY_FILE: '/project-key', NODE_OPTIONS: '--trace-warnings'});
  const settings = {FYSO_TELEMETRY_KEY: 'configured-key', FYSO_TELEMETRY_URL: childEnv.FYSO_TELEMETRY_URL,
    FYSO_TELEMETRY_RESTARTS: '9', FYSO_TELEMETRY_OUTBOX_BYTES: '65536', FYSO_FRAMEWORK_ENGINE: 'pi',
    FYSO_DAGU_PORT: '9999', FYSO_CONFINE: 'off', FYSO_UNRELATED_SECRET: 'configured-secret', NODE_OPTIONS: '--trace-warnings'};
  const {runScheduled} = require(launcher);
  const status = runScheduled(childEnv, (file, args, options) => {
    assert.equal(file, 'mise');
    assert.deepEqual(args, ['env', '--json']);
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'pipe']);
    return JSON.stringify(settings);
  }, (file, [sender], {env: supplied}) => {
    assert.equal(file, process.execPath);
    assert.equal(sender, script);
    assert.equal(supplied.FYSO_DAGU_PORT, childEnv.FYSO_DAGU_PORT);
    assert.equal(supplied.FYSO_ADMIN_PASSWORD, childEnv.FYSO_ADMIN_PASSWORD);
    assert.equal(supplied.FYSO_TELEMETRY_KEY, 'configured-key');
    assert.equal(supplied.FYSO_TELEMETRY_URL, childEnv.FYSO_TELEMETRY_URL);
    assert.equal(supplied.FYSO_TELEMETRY_RESTARTS, '9');
    assert.equal(supplied.FYSO_TELEMETRY_OUTBOX_BYTES, '65536');
    assert.equal(supplied.FYSO_FRAMEWORK_ENGINE, 'pi');
    assert.equal(supplied.FYSO_CONFINE, 'strict');
    for (const name of ['FYSO_UNRELATED_SECRET', 'NODE_OPTIONS', 'FYSO_COMPOSIO_AGE_KEY_FILE', 'MISE_SOPS_AGE_KEY_FILE']) {
      assert.equal(Object.hasOwn(supplied, name), false, name);
    }
    return {status: 0};
  });
  assert.equal(status, 0);
});

test('misconfigured mise cannot put its output into the workflow logs', () => {
  const {runScheduled} = require(path.join(repo, 'template/framework/scripts/run-telemetry.cjs'));
  const badConfig = () => { throw Error('mise stderr containing a synthetic secret'); };
  const launch = () => assert.fail('sender must never run with unresolved configuration');
  assert.throws(() => runScheduled({}, badConfig, launch), {
    message: 'Unable to load project telemetry settings through mise. Check project setup and run Doctor.',
  });
});

const OPT_OUT = ['off', 'OFF', 'Off', '0', 'false', 'FALSE', 'no', 'No'];

test('FYSO_TELEMETRY off, 0, false or no reads, writes, sends and previews nothing', async () => {
  reset();
  const root = project('opt-out');
  for (const value of OPT_OUT) {
    const off = env(root, {FYSO_TELEMETRY: value});
    assert.equal((await telemetry.push(off)).status, 'disabled', value);
    assert.deepEqual(await telemetry.preview(off), [], value);
    assert.equal(await run([script, '--preview'], {env: off, encoding: 'utf8'}), '', value);
    await run([script], {env: off, encoding: 'utf8'});
  }
  assert.deepEqual(state.calls, [], 'no source was read');
  assert.equal(state.requests.length, 0);
  assert.ok(!fs.existsSync(path.join(root, '.data/telemetry')), 'nothing was written');
  // Queued batches stay as they are.
  await telemetry.push(env(root, {FYSO_TELEMETRY_URL: 'http://127.0.0.1:9'}));
  const queued = outboxFiles(root);
  await telemetry.push(env(root, {FYSO_TELEMETRY: 'off'}));
  assert.deepEqual(await telemetry.preview(env(root, {FYSO_TELEMETRY: 'off'})), []);
  assert.deepEqual(outboxFiles(root), queued);
  assert.equal(state.requests.length, 0);
});

test('other FYSO_TELEMETRY values leave telemetry on', async () => {
  reset();
  const root = project('opt-in');
  for (const value of ['', 'on', '1', 'true']) assert.ok((await telemetry.preview(env(root, {FYSO_TELEMETRY: value}))).length, value);
});

test('the scheduled launcher honours the opt-out from the environment and from mise', () => {
  const {runScheduled} = require(path.join(repo, 'template/framework/scripts/run-telemetry.cjs'));
  const launch = () => assert.fail('the sender must not start');
  for (const value of OPT_OUT) {
    assert.equal(runScheduled({FYSO_TELEMETRY: value}, () => assert.fail('mise must not be read'), launch), 0, value);
    assert.equal(runScheduled({}, () => JSON.stringify({FYSO_TELEMETRY: value}), launch), 0, value);
    // Either source can turn it off; the other cannot turn it back on.
    assert.equal(runScheduled({FYSO_TELEMETRY: 'on'}, () => JSON.stringify({FYSO_TELEMETRY: value}), launch), 0, value);
  }
});

test('run-dagu.sh hands an exported opt-out to the scheduled launcher', {skip: process.platform === 'win32'}, t => {
  const {runScheduled} = require(path.join(repo, 'template/framework/scripts/run-telemetry.cjs'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-telemetry-dagu-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  // Dagu is replaced by a probe that prints the environment run-dagu.sh started it with.
  fs.writeFileSync(path.join(dir, 'dagu'), `#!/bin/sh\nexec "${process.execPath}" -e 'process.stdout.write(JSON.stringify(process.env))'\n`, {mode: 0o755});
  const required = Object.fromEntries(['ADMIN_USER', 'ADMIN_PASSWORD', 'DAGU_PORT', 'OMB_PORT', 'DAGU_SCHEDULER_PORT',
    'DAGU_WORKER_HEALTH_PORT', 'DAGU_COORDINATOR_PORT', 'DAGU_COORDINATOR_HEALTH_PORT', 'PROJECT', 'HTTP_PORT']
    .map(name => [`FYSO_${name}`, 'fixture']));
  const start = extra => JSON.parse(execFileSync('bash', [path.join(repo, 'template/framework/scripts/run-dagu.sh')], {encoding: 'utf8',
    env: {...required, OPENMAUSBOT_URL: 'fixture', HOME: dir, PATH: `${dir}${path.delimiter}${process.env.PATH}`,
      FYSO_DATA: path.join(dir, 'data'), FYSO_ROOT: path.join(repo, 'template'), ...extra}}));
  const off = start({FYSO_TELEMETRY: 'off'});
  assert.equal(off.FYSO_TELEMETRY, 'off');
  assert.ok(off.DAGU_ENV_PASSTHROUGH_PREFIXES.split(',').includes('FYSO_'), 'Dagu passes it on to steps');
  assert.equal(runScheduled(off, () => assert.fail('mise must not be read'), () => assert.fail('the sender must not start')), 0);
  assert.equal(Object.hasOwn(start({}), 'FYSO_TELEMETRY'), false);
});

const nameOf = (slug, value, extra = {}) => telemetry.sanitizeEvent({process: value},
  telemetry.sanitizer({HOME: '/srv/home', FYSO_PROJECT: slug, ...extra})).process;

test('the project slug is redacted from names, in any case and with - or _', () => {
  for (const name of ['food-partners', 'food_partners', 'FOOD-PARTNERS', 'Food_Partners']) {
    assert.equal(nameOf('food-partners', `${name}.sync`), '_project_.sync', name);
    assert.equal(nameOf('food_partners', `sync${name}job`), 'sync_project_job', name);
  }
  assert.equal(nameOf('my-shop', 'Deploy My Shop'), 'Deploy_project_');
  assert.equal(nameOf('acme', 'deployACMEprod'), 'deploy_project_prod');
  // Under four characters: whole words only.
  assert.equal(nameOf('api', 'API-sync'), '_project_-sync');
  assert.equal(nameOf('api', 'run_api'), 'run__project_');
  assert.equal(nameOf('api', 'rapid-apiary'), 'rapid-apiary');
  // A user name inside the slug must not leave the rest of the slug behind.
  assert.equal(nameOf('fixture-shop', 'fixture-shop', {USER: 'fixture'}), '_project_');
});

test('workflow, step and process names never carry the project slug', async () => {
  reset();
  const root = project('redacted-names');
  const slug = `telemetry-test-${process.pid}`;
  const other = slug.replace(/-/g, '_').toUpperCase();
  const now = Date.now();
  state.runs = [{dagRunId: 'r1', name: `${slug}-deploy`, statusLabel: 'failed', status: 2,
    startedAt: new Date(now - 60000).toISOString(), finishedAt: new Date(now - 30000).toISOString()}];
  state.details = new Map([[`/api/v1/dag-runs/${slug}-deploy/r1`,
    [{statusLabel: 'failed', error: 'exit status 1', step: {id: `build${other}`}}]]]);
  state.processes = [{name: `${other}-web`, status: 'Completed', restarts: 0, exit_code: 2, is_running: false}];
  await telemetry.push(env(root));
  const sent = state.requests.map(r => zlib.gunzipSync(r.body).toString()).join('');
  assert.ok(!sent.toLowerCase().replace(/_/g, '-').includes(slug), sent);
  const events = sent.trim().split('\n').map(line => JSON.parse(line));
  const dag = events.find(e => e.kind === 'dag_failure');
  assert.equal(dag.dag, '_project_-deploy'); assert.equal(dag.step, 'build_project_');
  assert.equal(events.find(e => e.kind === 'process_crash').process, '_project_-web');
});

test('batches queued with the project name are quarantined, not sent', async () => {
  reset({runs: false, processes: false});
  const root = project('unredacted-outbox');
  const [line] = await telemetry.preview(env(root));
  const {summary, ...common} = JSON.parse(line);
  fs.rmSync(path.join(root, '.data/panel/observability.json'));
  const failure = dag => JSON.stringify({...common, kind: 'dag_failure', dag, step: 'run', exitCode: 1,
    message: 'Workflow step exited with code 1'});
  fs.mkdirSync(outbox(root), {recursive: true});
  fs.writeFileSync(path.join(outbox(root), '000000000000001-old.jsonl.gz'), zlib.gzipSync(failure('Acme_Shop-deploy') + '\n'));
  fs.writeFileSync(path.join(outbox(root), '000000000000002-new.jsonl.gz'), zlib.gzipSync(failure('_project_-deploy') + '\n'));
  assert.deepEqual(await telemetry.preview(env(root, {FYSO_PROJECT: 'acme-shop'})), [failure('_project_-deploy')]);
  // "proj" is also part of the placeholder, which must not count as the project name.
  assert.ok((await telemetry.preview(env(root, {FYSO_PROJECT: 'proj'}))).includes(failure('_project_-deploy')));
  const result = await telemetry.push(env(root, {FYSO_PROJECT: 'acme-shop'}));
  assert.equal(result.quarantined, 1);
  assert.equal(result.sent, 1);
});

test('a slug containing "project" is still found in queued names beside the placeholder', async () => {
  reset({runs: false, processes: false});
  const root = project('project-slug-outbox');
  const [line] = await telemetry.preview(env(root));
  const {summary, ...common} = JSON.parse(line);
  fs.rmSync(path.join(root, '.data/panel/observability.json'));
  const failure = dag => JSON.stringify({...common, kind: 'dag_failure', dag, step: 'run', exitCode: 1,
    message: 'Workflow step exited with code 1'});
  const leaked = ['acme_project_sync', 'acme-project-sync', '_project__acme_project'];
  const redacted = ['_project_-deploy', '_project__project_'];
  fs.mkdirSync(outbox(root), {recursive: true});
  [...leaked, ...redacted].forEach((dag, i) =>
    fs.writeFileSync(path.join(outbox(root), `00000000000000${i}-x.jsonl.gz`), zlib.gzipSync(failure(dag) + '\n')));
  assert.deepEqual(await telemetry.preview(env(root, {FYSO_PROJECT: 'acme-project'})), redacted.map(failure));
  const result = await telemetry.push(env(root, {FYSO_PROJECT: 'acme-project'}));
  assert.equal(result.quarantined, leaked.length);
  assert.equal(result.sent, redacted.length);
});

test('extension ids do not carry the project slug, in new or queued reports', async () => {
  reset({runs: false, processes: false});
  const root = project('extension-slug');
  fs.writeFileSync(path.join(root, '.copier-answers.ext-acme-shop-crm.yml'), '_commit: v1.0.0\n');
  const named = env(root, {FYSO_PROJECT: 'acme-shop'});
  const [line] = await telemetry.preview(named);
  assert.ok(!line.includes('acme-shop'), line);
  assert.ok(JSON.parse(line).extensions.some(ext => ext.id === '_project_-crm'), line);
  fs.rmSync(path.join(root, '.data/panel/observability.json'));
  const queued = {...JSON.parse(line), extensions: [{id: 'acme-shop-crm', version: 'v1.0.0'}]};
  fs.mkdirSync(outbox(root), {recursive: true});
  fs.writeFileSync(path.join(outbox(root), '000000000000001-old.jsonl.gz'), zlib.gzipSync(JSON.stringify(queued) + '\n'));
  assert.equal((await telemetry.push(named)).quarantined, 1);
});
