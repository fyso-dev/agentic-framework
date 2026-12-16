const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const {randomBytes} = require('node:crypto');
const {execFileSync} = require('node:child_process');

/**
 * An extension process as native Windows runs it. Its process.yaml names the framework's launcher,
 * `framework/scripts/run-ext.sh <id> -- node <script…>`, a Bash script: the same launcher's Node
 * entry (extensions.cjs run) takes its place, with this Node. A readiness probe becomes the
 * extension's private API health check, the one thing every extension with a process serves on
 * Windows (its exec probes are shell commands).
 */
function extensionProcess(id, name, spec, node, health) {
  const words = String(spec.command || '').trim().split(/\s+/);
  const [launcher, owner, separator, program, ...rest] = words;
  if (launcher !== 'framework/scripts/run-ext.sh' || owner !== id || separator !== '--' || program !== 'node' || !rest.length) {
    throw Error(`Extension ${id}: native Windows runs a process only as "framework/scripts/run-ext.sh ${id} -- node <script>" (${name}).`);
  }
  const keep = ['availability', 'depends_on', 'shutdown'];
  return {
    entrypoint: [node, 'framework/scripts/extensions.cjs', 'run', id, '--', node, ...rest],
    ...Object.fromEntries(keep.filter(key => spec[key] !== undefined).map(key => [key, spec[key]])),
    ...(spec.readiness_probe && {readiness_probe: {
      // Both forms of the private API answer GET /health with 204; process-compose wants 200 unless told.
      http_get: {...health, status_code: 204}, initial_delay_seconds: 2, period_seconds: 3, timeout_seconds: 10, failure_threshold: 40,
    }}),
  };
}

async function privatePorts(projectPorts, inUse, count = 3) {
  const reservations = [];
  async function reserve(port) {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.once('error', reject).listen(port, '127.0.0.1', resolve));
    reservations.push(server);
    return server.address().port;
  }
  try {
    for (const port of projectPorts) {
      try {
        await reserve(port);
      } catch (error) {
        throw Error(`Project port 127.0.0.1:${port} is unavailable (${error.code || error.message}). Choose a different project port block.`);
      }
    }
    const ports = [];
    while (ports.length < count) {
      const port = await reserve(0);
      if (!inUse.has(port)) ports.push(port);
    }
    return ports;
  } finally {
    for (const server of reservations) server.close();
  }
}

/**
 * OpenMausBot's data-directory lease of a server that is gone. On Windows OpenMausBot judges the
 * recorded owner by its PID alone, and Windows hands a dead server's PID to new processes within
 * seconds, so a stop followed by a start (the extension install does one) can find the lease "in
 * use" and OpenMausBot refuses to start. Called only while this project's start lock is held, no
 * supervisor runs and its OpenMausBot ports were just proven free: no server of this data
 * directory can be serving, so the lease is stale and removing it is OpenMausBot's own remedy.
 * What was found goes to logs/omb-lease.log.
 */
function releaseStaleOmbLease(data, alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } }) {
  const found = [];
  for (const file of [path.join(data, 'omb', 'openmausbot-server.lease'), path.join(data, 'omb', '.openmausbot-server-child', 'openmausbot-server.lease')]) {
    let pid = null;
    try {
      pid = JSON.parse(fs.readFileSync(file, 'utf8')).pid ?? null;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
    }
    fs.rmSync(file, {force: true});
    found.push(`${new Date().toISOString()} removed ${path.relative(data, file)} (pid ${pid}, ${Number.isInteger(pid) && alive(pid) ? 'a live process now holds that pid' : 'no such process'})`);
  }
  if (found.length) {
    fs.mkdirSync(path.join(data, 'logs'), {recursive: true});
    fs.appendFileSync(path.join(data, 'logs', 'omb-lease.log'), found.join('\n') + '\n');
  }
  return found.length;
}

/**
 * The restart policy each long-running service has in template/process-compose.yaml (Linux and
 * macOS): a crash right after start is retried instead of leaving the gateway waiting on a service
 * that never becomes ready. One-shot steps (prepare-caddy) keep process-compose's default.
 */
const CORE_AVAILABILITY = {
  'web-auth': {restart: 'always', backoff_seconds: 3},
  dagu: {restart: 'always', backoff_seconds: 3},
  omb: {restart: 'always', backoff_seconds: 5},
  'connector-setup': {restart: 'always', backoff_seconds: 3},
  'mcp-remote': {restart: 'always', backoff_seconds: 3},
};
/**
 * The gateway's policy. Caddy is not a CORE service: a reload renders it fresh, so a reload against a
 * supervisor an older build started (no availability) restarts the gateway once. Accepted.
 */
const GATEWAY_AVAILABILITY = {caddy: {restart: 'always', backoff_seconds: 3}};
const AVAILABILITY = {...CORE_AVAILABILITY, ...GATEWAY_AVAILABILITY};

/** The services a reload keeps exactly as they run: restarting Dagu would end the panel action that asked for the reload. */
const CORE = Object.keys(CORE_AVAILABILITY);

/**
 * The stack a running supervisor reloads (`project update`), as Linux and macOS reload theirs after
 * an extension change: the core services as they run, the extension processes and the gateway's
 * two steps as rendered now. process-compose restarts only what changed, so Dagu keeps running.
 */
function reloaded(previous, fresh) {
  const kept = Object.fromEntries(CORE.filter(name => previous[name]).map(name => [name, previous[name]]));
  return {...kept, ...Object.fromEntries(Object.entries(fresh).filter(([name]) => !CORE.includes(name)))};
}

async function writeStack(env, {reload = false} = {}) {
  const use = names => Object.fromEntries(names.filter(name => env[name]).map(name => [name, env[name]]));
  const base = use(['FYSO_ROOT', 'FYSO_DATA', 'FYSO_PROJECT', 'FYSO_PROJECT_NAME', 'FYSO_WEB_DOMAIN',
    'FYSO_WEB_SCHEME', 'FYSO_AUTH_MODE', 'FYSO_HTTP_PORT', 'FYSO_AUTH_PORT', 'FYSO_AUTH_UPSTREAM', 'FYSO_CADDY_ADMIN_PORT',
    'FYSO_DAGU_PORT', 'FYSO_OMB_PORT', 'FYSO_OMB_WEBHOOK_PORT']);
  const admin = use(['FYSO_ADMIN_USER', 'FYSO_ADMIN_PASSWORD']);
  const secretTools = use(['MISE_DATA_DIR', 'MISE_CACHE_DIR', 'MISE_STATE_DIR', 'SOPS_AGE_KEY_FILE',
    'MISE_SOPS_AGE_KEY_FILE', 'USERPROFILE']);
  const reserved = new Set(Object.entries(env).filter(([key]) => /^FYSO_.*_PORT$/.test(key)).map(([, value]) => Number(value)));
  const portNames = ['HTTP', 'DAGU', 'DAGU_SCHEDULER', 'DAGU_WORKER_HEALTH', 'OMB',
    'OMB_WEBHOOK', 'DAGU_COORDINATOR', 'DAGU_COORDINATOR_HEALTH', 'CADDY_ADMIN', 'AUTH'];
  const projectPorts = portNames.map(name => Number(env[`FYSO_${name}_PORT`]));
  if (projectPorts.some(port => !Number.isInteger(port) || port < 1024 || port > 65535) ||
    new Set(projectPorts).size !== projectPorts.length) {
    throw Error('Configure ten distinct project ports between 1024 and 65535.');
  }
  // Installed extensions with processes: each gets a private API port and token (ext-tcp.caddy).
  const {glob, read, secrets, missing} = require('./extensions.cjs');
  const extensions = glob('extensions/*/process.yaml').map(file => file.split('/')[1])
    .filter(id => fs.existsSync(`.copier-answers.ext-${id}.yml`));
  const yaml = require('./which.cjs').yaml();
  const state = path.join(env.FYSO_DATA, 'windows-supervisor');
  // A reload keeps every private port and token the running services and the gateway already use.
  const previous = reload ? {
    endpoints: JSON.parse(fs.readFileSync(path.join(state, 'endpoints.json'), 'utf8')),
    processes: yaml.parse(fs.readFileSync(path.join(state, 'stack.yaml'), 'utf8')).processes || {},
  } : null;
  const kept = previous ? extensions.filter(id => previous.endpoints.extensions?.[id]) : [];
  const fresh = extensions.filter(id => !kept.includes(id));
  const inUse = new Set([...reserved, ...(previous ? [previous.endpoints.control, previous.endpoints.connector, previous.endpoints.mcp,
    ...Object.values(previous.endpoints.extensions || {}).map(api => api.port)] : [])]);
  const ports = await privatePorts(previous ? [] : projectPorts, inUse, (previous ? 0 : 3) + fresh.length);
  const [control, connector, mcp] = previous ? [previous.endpoints.control, previous.endpoints.connector, previous.endpoints.mcp] : ports.splice(0, 3);
  const extensionApis = Object.fromEntries(extensions.map(id => [id, kept.includes(id) ? previous.endpoints.extensions[id]
    : {port: ports.shift(), token: randomBytes(32).toString('base64url')}]));
  const runningToken = (previous?.processes['mcp-remote']?.environment || []).find(entry => entry.startsWith('FYSO_MCP_PROXY_TOKEN='));
  const privateServices = {FYSO_CONNECTOR_SETUP_PORT: connector, FYSO_MCP_PORT: mcp,
    FYSO_MCP_PROXY_TOKEN: runningToken ? runningToken.slice('FYSO_MCP_PROXY_TOKEN='.length) : randomBytes(32).toString('base64url')};
  const auth = 'Basic ' + Buffer.from(`${admin.FYSO_ADMIN_USER}:${admin.FYSO_ADMIN_PASSWORD}`).toString('base64');
  const root = base.FYSO_ROOT.replaceAll('\\', '/'), data = base.FYSO_DATA.replaceAll('\\', '/');
  base.FYSO_ROOT = root;
  base.FYSO_DATA = data;
  const omb = execFileSync('mise.exe', ['where', 'npm:openmausbot'], {encoding: 'utf8'}).trim().replaceAll('\\', '/');
  // Capture the user's CLI locations before isolating the agent profile. The
  // native agent adds OMB_EXTRA_PATH before its own profile-based fallbacks.
  const home = env.USERPROFILE;
  const roaming = env.APPDATA || (home && path.win32.join(home, 'AppData', 'Roaming'));
  const local = env.LOCALAPPDATA || (home && path.win32.join(home, 'AppData', 'Local'));
  const agentPath = [
    env.OMB_EXTRA_PATH, env.PATH || env.Path,
    home && path.win32.join(home, '.local', 'bin'), home && path.win32.join(home, '.claude', 'local'),
    home && path.win32.join(home, '.codex', 'bin'), roaming && path.win32.join(roaming, 'npm'),
    local && path.win32.join(local, 'Microsoft', 'WinGet', 'Links'),
    local && path.win32.join(local, 'Microsoft', 'WindowsApps'),
  ].filter(Boolean).join(';');
  const ombProfile = `${data}/omb-profile`;
  fs.mkdirSync(ombProfile, {recursive: true});
  const ombHome = Object.fromEntries(['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP'].map(name => [name, ombProfile]));
  const node = process.execPath.replaceAll('\\', '/');
  if (!reload) releaseStaleOmbLease(data);
  const services = {};
  const processEnvironment = values => Object.entries(values).map(([name, value]) => `${name}=${value}`);
  const probe = (port, route, headers) => ({
    host: '127.0.0.1', port: Number(port), path: route, ...(headers && {headers}),
  });
  function service(name, entrypoint, values, health, extra = {}) {
    services[name] = {
      entrypoint, working_dir: root, environment: processEnvironment(values),
      is_template_disabled: true, log_location: `${data}/logs/${name}.log`,
      ...(health && {readiness_probe: {
        http_get: health,
        initial_delay_seconds: name === 'omb' ? 5 : 2,
        period_seconds: 3, timeout_seconds: 10, failure_threshold: name === 'omb' ? 60 : 20,
      }}),
      ...(AVAILABILITY[name] && {availability: {...AVAILABILITY[name]}}),
      ...extra,
    };
  }
  if (!base.FYSO_AUTH_UPSTREAM) {
    const runtime = `${data}/web-auth/runtime`;
    service('web-auth', [`${data}/web-auth/bin/tinyauth.exe`], {...base, TINYAUTH_CONFIGFILE: `${runtime}/config.yaml`},
      probe(base.FYSO_AUTH_PORT, '/api/healthz'), {working_dir: runtime});
  }
  // The supervisor runs with its own LOCALAPPDATA and APPDATA (pc-windows.ps1).
  // Workflow steps run mise (`mise where`, which.cjs's yaml), which needs the person's folders.
  const windowsHome = use(['USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'HOME']);
  service('dagu', ['dagu.exe', 'start-all'], {
    ...base, ...secretTools, ...windowsHome, ...admin, DAGU_HOME: `${data}/dagu`, DAGU_DAGS_DIR: `${root}/project/workflows`,
    DAGU_WIKI_DIR: `${root}/project/wiki`, DAGU_HOST: '127.0.0.1', DAGU_PORT: base.FYSO_DAGU_PORT,
    DAGU_SCHEDULER_PORT: env.FYSO_DAGU_SCHEDULER_PORT,
    DAGU_WORKER_HEALTH_PORT: env.FYSO_DAGU_WORKER_HEALTH_PORT,
    DAGU_COORDINATOR_HOST: '127.0.0.1', DAGU_COORDINATOR_PORT: env.FYSO_DAGU_COORDINATOR_PORT,
    DAGU_COORDINATOR_HEALTH_PORT: env.FYSO_DAGU_COORDINATOR_HEALTH_PORT,
    DAGU_AUTH_MODE: 'basic', DAGU_AUTH_BASIC_USERNAME: admin.FYSO_ADMIN_USER, DAGU_AUTH_BASIC_PASSWORD: admin.FYSO_ADMIN_PASSWORD,
    // What a workflow step receives, as run-dagu.sh passes it on Linux and macOS (Bot Architect
    // needs FYSO_ROOT, FYSO_DATA and FYSO_OMB_PORT), plus what any Windows program needs.
    // FYSO_TELEMETRY: an exported opt-out has to reach the scheduled sender.
    ...use(['OPENMAUSBOT_URL', 'ALLOW_INSECURE_HTTP', 'FYSO_TELEMETRY']),
    // The key panel actions decrypt the project's settings with (ext-install.yaml, dist-update.yaml), as run-dagu.sh sets it.
    FYSO_COMPOSIO_AGE_KEY_FILE: env.MISE_SOPS_AGE_KEY_FILE || env.SOPS_AGE_KEY_FILE || path.join(env.USERPROFILE || '', '.config', 'mise', 'age.txt'),
    DAGU_ENV_PASSTHROUGH_PREFIXES: ['TMPDIR', 'CLAUDE_CODE_TMPDIR', 'FYSO_', 'OPENMAUSBOT_', 'ALLOW_INSECURE_HTTP', 'MISE_DATA_DIR',
      'MISE_CACHE_DIR', 'MISE_STATE_DIR', 'MISE_TRUSTED_CONFIG_PATHS', 'MISE_SOPS_AGE_KEY_FILE', 'SOPS_AGE_KEY_FILE', 'CLAUDE_CONFIG_DIR',
      'CODEX_HOME', 'PI_CODING_AGENT_DIR', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SystemRoot', 'SystemDrive',
      'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'windir'].join(','),
  }, probe(base.FYSO_DAGU_PORT, '/api/v1/health', {Authorization: auth}));
  // Never adopt a personal key from the launcher. Match run-omb.sh's project-only lookup.
  const encrypted = path.join(root, 'secrets.enc.yaml');
  const composioKey = fs.existsSync(encrypted) && /^COMPOSIO_API_KEY:/m.test(fs.readFileSync(encrypted, 'utf8'))
    ? env.COMPOSIO_API_KEY : env.FYSO_COMPOSIO_API_KEY;
  service('omb', [node, `${omb}/node_modules/openmausbot/cli.js`, 'serve', '--port', base.FYSO_OMB_PORT,
    '--data-dir', `${data}/omb`, '--no-pair', '--no-open'], {
    ...base, ...secretTools, ...ombHome, ...Object.fromEntries(Object.entries(env).filter(([name]) => /^BOT_/.test(name))),
    ...(composioKey ? {COMPOSIO_API_KEY: composioKey} : {}),
    OMB_EXTRA_PATH: agentPath, OMB_WEBHOOK_PORT: base.FYSO_OMB_WEBHOOK_PORT, DAGU_MCP_AUTH: auth,
  }, probe(base.FYSO_OMB_WEBHOOK_PORT, '/health'));
  service('connector-setup', [node, 'framework/scripts/composio-setup.cjs'],
    {...base, ...admin, ...secretTools, FYSO_CONNECTOR_SETUP_PORT: connector}, probe(connector, '/health'));
  service('mcp-remote', [node, 'framework/scripts/fyso-mcp.cjs', '--http-port', String(mcp)],
    {...base, ...secretTools, ...admin, ...use(['FYSO_MCP_TOKEN', 'FYSO_MCP_CLIENT_SECRET']),
      FYSO_MCP_PROXY_TOKEN: privateServices.FYSO_MCP_PROXY_TOKEN}, false);
  // Caddy waits for the core services only: an extension that is not ready leaves its routes at 502.
  const depends_on = Object.fromEntries(Object.keys(services).filter(name => name !== 'mcp-remote').map(name => [name, {condition: 'process_healthy'}]));
  // Each extension's processes get the project's FYSO_* settings (what extensions.cjs run passes
  // on), their declared secrets and their private API address and token.
  const projectSettings = Object.fromEntries(Object.entries(env).filter(([name]) => /^FYSO_/.test(name) && !/^FYSO_AUTH_/.test(name) && !/^FYSO_ADMIN_PASSWORD$/.test(name)));
  for (const [id, api] of Object.entries(extensionApis)) {
    const declared = use(secrets(id).map(entry => entry.name));
    const values = {...projectSettings, ...base, ...secretTools, ...windowsHome, ...declared,
      FYSO_EXT_LISTEN: `127.0.0.1:${api.port}`, FYSO_EXT_TOKEN: api.token};
    for (const [name, spec] of Object.entries(read(`extensions/${id}/process.yaml`)?.processes || {})) {
      if (services[name]) throw Error(`Extension ${id}: process name ${name} is taken.`);
      const {entrypoint, ...extra} = extensionProcess(id, name, spec, node, probe(api.port, '/health'));
      // Waiting for a required secret: disabled until it is set (extensions.cjs waitingProcesses).
      service(name, entrypoint, values, false, missing(id, env).length ? {...extra, disabled: true} : extra);
    }
  }
  service('prepare-caddy', ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', 'framework/scripts/prepare-caddy.ps1'],
    {...base, ...admin, ...privateServices, ...Object.fromEntries(Object.entries(env).filter(([name]) => /^FYSO_EXT_[A-Z0-9_]+_PORT$/.test(name)))},
    false, {depends_on});
  service('caddy', ['caddy.exe', 'run', '--config', `${data}/caddy/config.json`],
    {XDG_CONFIG_HOME: `${data}/caddy`, XDG_DATA_HOME: `${data}/caddy`}, false,
    {depends_on: {'prepare-caddy': {condition: 'process_completed_successfully'}}});

  fs.mkdirSync(path.join(data, 'logs'), {recursive: true});
  const flag = reload ? 'w' : 'wx';
  const processes = previous ? reloaded(previous.processes, services) : services;
  fs.writeFileSync(path.join(state, 'stack.yaml'), yaml.stringify({version: '0.5', processes}, {defaultStringType: 'QUOTE_SINGLE'}), {flag});
  fs.writeFileSync(path.join(state, 'endpoints.json'), JSON.stringify({control, connector, mcp, extensions: extensionApis}), {flag});
  // Read by ext-tcp.caddy when prepare-caddy adapts the gateway; empty without extensions.
  fs.mkdirSync(path.join(data, 'caddy'), {recursive: true});
  fs.writeFileSync(path.join(data, 'caddy', 'extensions.map'),
    Object.entries(extensionApis).map(([id, api]) => `${id} 127.0.0.1:${api.port} ${api.token}\n`).join(''));
  return control;
}

module.exports = {AVAILABILITY, extensionProcess, releaseStaleOmbLease, reloaded, writeStack};
if (require.main === module) {
  // `reload`: render again for the running supervisor (ext.cjs, after an extension change).
  writeStack(process.env, {reload: process.argv[2] === 'reload'}).then(port => console.log(port)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
