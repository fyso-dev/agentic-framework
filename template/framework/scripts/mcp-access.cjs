// Remote MCP authorization from trusted installed extensions over their private sockets.
// An extension may also relay MCP calls to this machine (D130): off unless the local switch
// names it, and then limited to the Operate tools. The core enforces both before asking it.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');

const ID = /^[a-z][a-z0-9-]{1,30}$/;
const SWITCH = 'project/mcp-relay.json';
// Operate: see the project, talk to its agents, read Dagu and answer a waiting step.
const OPERATE_TOOLS = ['fyso_context', 'fyso_project', 'fyso_status', 'fyso_bots_list', 'fyso_bot_run', 'fyso_bot_wait', 'dagu_read', 'dagu_execute'];
const OPERATE_METHODS = ['initialize', 'ping', 'tools/list', 'tools/call'];
// Everything else dagu_execute takes (inline specs, run parameters, a queue) stays closed.
const DECISION_ARGUMENTS = ['action', 'name', 'dagRunId', 'subDAGRunId', 'stepName', 'attemptId', 'inputs', 'reason'];

const marked = (root, id, marker) => ID.test(id) && fs.existsSync(path.join(root, 'extensions', id, marker));

// Read on every request, so switching off applies without a restart. Anything unexpected is off.
function relaySwitch(root) {
  const broken = reason => ({state: 'misconfigured', reason});
  let value;
  try { value = JSON.parse(fs.readFileSync(path.join(root, SWITCH), 'utf8')); }
  catch (e) { return e.code === 'ENOENT' ? {state: 'off'} : broken(`${SWITCH} is not readable JSON`); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join() !== 'extension,level') {
    return broken(`${SWITCH} must hold exactly "extension" and "level"`);
  }
  if (value.level !== 'operate') return broken(`${SWITCH} accepts only the level "operate"`);
  if (typeof value.extension !== 'string' || !marked(root, value.extension, 'mcp-relay')) {
    return broken(`${SWITCH} names no installed extension that declares mcp-relay`);
  }
  return {state: 'enabled', extension: value.extension};
}

const relayExtensions = root => {
  const directory = path.join(root, 'extensions');
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter(id => marked(root, id, 'mcp-relay')).sort();
};

// Replaced in one step: the MCP server reads the switch on every request.
function enableRelay(root, extension) {
  if (!relayExtensions(root).includes(extension)) throw Error('No installed extension with that name declares mcp-relay.');
  const file = path.join(root, SWITCH), temporary = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(file), {recursive: true});
  try {
    fs.writeFileSync(temporary, `${JSON.stringify({extension, level: 'operate'})}\n`, {flag: 'wx'});
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, {force: true}); }
}

// Also removes a malformed switch.
const disableRelay = root => fs.rmSync(path.join(root, SWITCH), {force: true});

const auditFile = (root, env) => path.join(env.FYSO_DATA || path.join(root, '.data'), 'logs/mcp-relay.jsonl');

const TOOL = /^[a-z][a-z0-9_]{0,63}$/;
const AUDIT_FIELDS = {
  time: value => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value),
  extension: value => ID.test(value),
  credential: value => /^[0-9a-f]{12}$/.test(value),
  tool: value => TOOL.test(value),
  outcome: value => ['ok', 'error', 'refused'].includes(value),
};
const AUDIT_TAIL = 64 * 1024;

// The newest relayed calls, newest first. Only the end of the log is read, and only the
// documented fields of well-formed lines leave it.
function relayCalls(file, limit = 20) {
  let text, start;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return [];
    start = Math.max(0, stat.size - AUDIT_TAIL);
    const buffer = Buffer.alloc(stat.size - start);
    const handle = fs.openSync(file, 'r');
    try { text = buffer.toString('utf8', 0, fs.readSync(handle, buffer, 0, buffer.length, start)); }
    finally { fs.closeSync(handle); }
  } catch { return []; }
  const calls = [];
  // A tail that starts mid-file starts mid-line.
  for (const line of text.split('\n').slice(start ? 1 : 0).reverse()) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!Object.entries(AUDIT_FIELDS).every(([key, valid]) => typeof entry?.[key] === 'string' && valid(entry[key]))) continue;
    calls.push(Object.fromEntries(Object.keys(AUDIT_FIELDS).map(key => [key, entry[key]])));
    if (calls.length === limit) break;
  }
  return calls;
}

function operateAllows({method, tool}) {
  if (typeof method === 'string' && method.startsWith('notifications/')) return true;
  return OPERATE_METHODS.includes(method) && (method !== 'tools/call' || OPERATE_TOOLS.includes(tool));
}

// Arguments are checked here and never sent to an extension.
function operateArguments(tool, args = {}) {
  if (tool !== 'dagu_execute') return true;
  return !!args && typeof args === 'object' && ['approve', 'reject'].includes(args.action) &&
    typeof args.name === 'string' && !!args.name && Object.keys(args).every(key => DECISION_ARGUMENTS.includes(key));
}

function provider(env, id) {
  if (!/^[0-9]+$/.test(env.FYSO_HTTP_PORT || '')) throw Error('Remote MCP policy requires the project port.');
  return {id, socket: `/tmp/fyso-ext-${id}-${env.FYSO_HTTP_PORT}.sock`};
}

function policies(root, env) {
  const directory = path.join(root, 'extensions');
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter(id => marked(root, id, 'mcp-authorize')).map(id => provider(env, id));
}

function decide(socketPath, operation) {
  return new Promise(resolve => {
    const request = http.request({
      socketPath, method: 'POST', path: '/mcp-access/check',
      headers: {'Content-Type': 'application/json'}, signal: AbortSignal.timeout(10000),
    }, response => {
      response.resume();
      resolve(response.statusCode === 204);
    });
    request.on('error', () => resolve(false));
    request.end(JSON.stringify(operation));
  });
}

// `relaySupported` is false where the extension sockets do not exist (the Windows loopback).
function remoteAccess(root, env, {relaySupported = true} = {}) {
  const checks = () => policies(root, env);
  const relayAllowed = extension => {
    const state = relaySwitch(root);
    return relaySupported && state.state === 'enabled' && state.extension === extension;
  };
  return {
    enabled: () => checks().length > 0,
    // A credential of an extension that declares mcp-relay is a relay credential.
    isRelay: extension => marked(root, extension, 'mcp-relay'),
    relayAllowed,
    async authenticate(extension, digest, {relayed = false} = {}) {
      if (relayed && !relayAllowed(extension)) return false;
      const issuer = relayed ? provider(env, extension) : checks().find(({id}) => id === extension);
      return !!issuer && decide(issuer.socket, {
        principal: {kind: 'delegated', extension, digest}, method: 'authenticate',
      });
    },
    async authorize(operation, {relayed = false} = {}) {
      const {principal} = operation;
      const asked = checks();
      if (relayed) {
        if (!relayAllowed(principal.extension) || !operateAllows(operation)) return false;
        if (!asked.some(({id}) => id === principal.extension)) asked.push(provider(env, principal.extension));
      }
      return (await Promise.all(asked.map(({id, socket}) => {
        const scoped = principal.kind === 'delegated' && principal.extension !== id
          ? {...operation, principal: {kind: 'delegated', extension: principal.extension}}
          : operation;
        return decide(socket, scoped);
      }))).every(Boolean);
    },
  };
}

module.exports = {remoteAccess, relaySwitch, relayExtensions, enableRelay, disableRelay, relayCalls, auditFile, operateArguments, TOOL, SWITCH};

// For the doctor: one line, "<off|enabled|misconfigured> <text>".
if (require.main === module) {
  const state = relaySwitch(path.resolve(__dirname, '../..'));
  console.log(`${state.state} ${state.state === 'off' ? 'MCP relay is off'
    : state.state === 'enabled' ? `MCP relay is enabled for the ${state.extension} extension (Operate tools only)`
    : `MCP relay is refused: ${state.reason}`}`);
}
