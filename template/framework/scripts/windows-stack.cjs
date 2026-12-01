const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const {randomBytes} = require('node:crypto');
const {execFileSync} = require('node:child_process');

async function privatePorts(projectPorts, inUse) {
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
    while (ports.length < 3) {
      const port = await reserve(0);
      if (!inUse.has(port)) ports.push(port);
    }
    return ports;
  } finally {
    for (const server of reservations) server.close();
  }
}

async function writeStack(env) {
  const use = names => Object.fromEntries(names.filter(name => env[name]).map(name => [name, env[name]]));
  const base = use(['FYSO_ROOT', 'FYSO_DATA', 'FYSO_PROJECT', 'FYSO_PROJECT_NAME', 'FYSO_WEB_DOMAIN',
    'FYSO_WEB_SCHEME', 'FYSO_HTTP_PORT', 'FYSO_AUTH_PORT', 'FYSO_AUTH_UPSTREAM', 'FYSO_CADDY_ADMIN_PORT',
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
  const [control, connector, mcp] = await privatePorts(projectPorts, reserved);
  const privateServices = {FYSO_CONNECTOR_SETUP_PORT: connector, FYSO_MCP_PORT: mcp,
    FYSO_MCP_PROXY_TOKEN: randomBytes(32).toString('base64url')};
  const auth = 'Basic ' + Buffer.from(`${admin.FYSO_ADMIN_USER}:${admin.FYSO_ADMIN_PASSWORD}`).toString('base64');
  const root = base.FYSO_ROOT.replaceAll('\\', '/'), data = base.FYSO_DATA.replaceAll('\\', '/');
  base.FYSO_ROOT = root;
  base.FYSO_DATA = data;
  const omb = execFileSync('mise.exe', ['where', 'npm:openmausbot'], {encoding: 'utf8'}).trim().replaceAll('\\', '/');
  const ombProfile = `${data}/omb-profile`;
  fs.mkdirSync(ombProfile, {recursive: true});
  const ombHome = Object.fromEntries(['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP'].map(name => [name, ombProfile]));
  const node = process.execPath.replaceAll('\\', '/');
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
      ...extra,
    };
  }
  if (!base.FYSO_AUTH_UPSTREAM) {
    const runtime = `${data}/web-auth/runtime`;
    service('web-auth', [`${data}/web-auth/bin/tinyauth.exe`], {...base, TINYAUTH_CONFIGFILE: `${runtime}/config.yaml`},
      probe(base.FYSO_AUTH_PORT, '/api/healthz'), {working_dir: runtime});
  }
  service('dagu', ['dagu.exe', 'start-all'], {
    ...base, ...secretTools, ...admin, DAGU_HOME: `${data}/dagu`, DAGU_DAGS_DIR: `${root}/project/workflows`,
    DAGU_WIKI_DIR: `${root}/project/wiki`, DAGU_HOST: '127.0.0.1', DAGU_PORT: base.FYSO_DAGU_PORT,
    DAGU_SCHEDULER_PORT: env.FYSO_DAGU_SCHEDULER_PORT,
    DAGU_WORKER_HEALTH_PORT: env.FYSO_DAGU_WORKER_HEALTH_PORT,
    DAGU_COORDINATOR_HOST: '127.0.0.1', DAGU_COORDINATOR_PORT: env.FYSO_DAGU_COORDINATOR_PORT,
    DAGU_COORDINATOR_HEALTH_PORT: env.FYSO_DAGU_COORDINATOR_HEALTH_PORT,
    DAGU_AUTH_MODE: 'basic', DAGU_AUTH_BASIC_USERNAME: admin.FYSO_ADMIN_USER, DAGU_AUTH_BASIC_PASSWORD: admin.FYSO_ADMIN_PASSWORD,
  }, probe(base.FYSO_DAGU_PORT, '/api/v1/health', {Authorization: auth}));
  service('omb', [node, `${omb}/node_modules/openmausbot/cli.js`, 'serve', '--port', base.FYSO_OMB_PORT,
    '--data-dir', `${data}/omb`, '--no-pair', '--no-open'], {
    ...base, ...secretTools, ...ombHome, ...Object.fromEntries(Object.entries(env).filter(([name]) => /^BOT_/.test(name))),
    OMB_WEBHOOK_PORT: base.FYSO_OMB_WEBHOOK_PORT, DAGU_MCP_AUTH: auth,
  }, probe(base.FYSO_OMB_WEBHOOK_PORT, '/health'));
  service('connector-setup', [node, 'framework/scripts/composio-setup.cjs'],
    {...base, ...admin, ...secretTools, FYSO_CONNECTOR_SETUP_PORT: connector}, probe(connector, '/health'));
  service('mcp-remote', [node, 'framework/scripts/fyso-mcp.cjs', '--http-port', String(mcp)],
    {...base, ...secretTools, ...admin, ...use(['FYSO_MCP_TOKEN', 'FYSO_MCP_CLIENT_SECRET']),
      FYSO_MCP_PROXY_TOKEN: privateServices.FYSO_MCP_PROXY_TOKEN}, false);
  const depends_on = Object.fromEntries(Object.keys(services).filter(name => name !== 'mcp-remote').map(name => [name, {condition: 'process_healthy'}]));
  service('prepare-caddy', ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', 'framework/scripts/prepare-caddy.ps1'],
    {...base, ...admin, ...privateServices, ...Object.fromEntries(Object.entries(env).filter(([name]) => /^FYSO_EXT_[A-Z0-9_]+_PORT$/.test(name)))},
    false, {depends_on});
  service('caddy', ['caddy.exe', 'run', '--config', `${data}/caddy/config.json`],
    {XDG_CONFIG_HOME: `${data}/caddy`, XDG_DATA_HOME: `${data}/caddy`}, false,
    {depends_on: {'prepare-caddy': {condition: 'process_completed_successfully'}}});

  const state = path.join(data, 'windows-supervisor');
  fs.mkdirSync(path.join(data, 'logs'), {recursive: true});
  const yaml = require('./which.cjs').yaml();
  fs.writeFileSync(path.join(state, 'stack.yaml'), yaml.stringify({version: '0.5', processes: services}, {defaultStringType: 'QUOTE_SINGLE'}), {flag: 'wx'});
  fs.writeFileSync(path.join(state, 'endpoints.json'), JSON.stringify({control, connector, mcp}), {flag: 'wx'});
  return control;
}

writeStack(process.env).then(port => console.log(port)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
