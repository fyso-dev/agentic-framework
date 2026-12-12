const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const web = require('./web-origin.cjs');
const {loopbackPort} = require('./private-loopback.cjs');

async function gatewayToken(port, expectedId) {
  const origin = `http://127.0.0.1:${loopbackPort(port)}`;
  async function call(route, body) {
    const response = await fetch(origin + route, {
      ...(body && {method: 'POST', body: JSON.stringify(body)}),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {'content-type': 'application/json', 'x-openmausbot-cli': '1'},
    });
    if (response.status !== 200) throw Error(`OpenMausBot gateway setup failed at ${route} (HTTP ${response.status}).`);
    return response.json();
  }
  const environment = await call('/.well-known/openmausbot/environment');
  if (!expectedId || environment.environmentId !== expectedId) {
    throw Error('OpenMausBot environment ID does not match this project.');
  }
  const label = 'Fyso gateway';
  const pairing = await call('/api/auth/pairing', {label});
  if (typeof pairing.code !== 'string' || !pairing.code) throw Error('OpenMausBot did not issue a pairing code.');
  const paired = await call('/api/auth/pair', {code: pairing.code, label});
  if (typeof paired.token !== 'string' || !/^[A-Za-z0-9._~+\/=-]+$/.test(paired.token)) {
    throw Error('OpenMausBot did not issue a gateway session.');
  }
  return paired.token;
}

async function prepare(env = process.env) {
  const names = ['FYSO_ROOT', 'FYSO_DATA', 'FYSO_WEB_DOMAIN', 'FYSO_HTTP_PORT', 'FYSO_CADDY_ADMIN_PORT',
    'FYSO_DAGU_PORT', 'FYSO_OMB_PORT', 'FYSO_ADMIN_USER', 'FYSO_ADMIN_PASSWORD',
    'FYSO_CONNECTOR_SETUP_PORT', 'FYSO_MCP_PORT', 'FYSO_MCP_PROXY_TOKEN'];
  for (const name of names) if (!env[name]) throw Error(`Missing gateway setting: ${name}`);
  if (env.FYSO_BIND && env.FYSO_BIND !== '127.0.0.1') throw Error('The gateway must bind to loopback.');
  if (!env.FYSO_AUTH_UPSTREAM && !env.FYSO_AUTH_PORT) throw Error('Missing gateway login address.');
  if (!/^[A-Za-z0-9_-]{32,}$/.test(env.FYSO_MCP_PROXY_TOKEN)) throw Error('Invalid gateway MCP proxy token.');
  const name = key => env[key].split(path.sep).join('/');
  const root = name('FYSO_ROOT');
  const data = name('FYSO_DATA');
  const panel = fs.existsSync(path.join(root, 'framework/panel/dist')) ? 'panel/dist' : 'panel-placeholder';
  const scheme = web.scheme(env);
  const portSuffix = new URL(web.origin('panel', env)).port;
  const settings = Object.fromEntries(Object.entries(env).filter(([key]) => names.includes(key) ||
    ['SystemRoot', 'SystemDrive', 'Path', 'PATH', 'TEMP', 'TMP'].includes(key) || /^FYSO_EXT_[A-Z0-9_]+_PORT$/.test(key)));
  delete settings.FYSO_ADMIN_PASSWORD;
  delete settings.FYSO_ADMIN_USER;
  Object.assign(settings, {
    FYSO_ROOT: root, FYSO_DATA: data, FYSO_PANEL_ROOT: `${root}/framework/${panel}`,
    FYSO_WEB_SCHEME: scheme, FYSO_AUTH_MODE: web.authMode(env), FYSO_WEB_PORT_SUFFIX: portSuffix ? `:${portSuffix}` : '',
    FYSO_AUTH_UPSTREAM: env.FYSO_AUTH_UPSTREAM || `127.0.0.1:${env.FYSO_AUTH_PORT}`,
    FYSO_MCP_NETWORK: 'tcp',
    // Extension private APIs over authenticated loopback (framework/caddy/ext-tcp.caddy).
    FYSO_EXT_NETWORK: 'tcp',
    FYSO_MCP_SOCKET: `127.0.0.1:${loopbackPort(env.FYSO_MCP_PORT)}`,
    ...(env.FYSO_AUTH_UPSTREAM && {FYSO_MCP_AUTHORIZATION_RESPONSE: 'fyso_mcp_shared_authorization'}),
    FYSO_CONNECTOR_SETUP_NETWORK: 'tcp',
    FYSO_CONNECTOR_SETUP_SOCKET: `127.0.0.1:${loopbackPort(env.FYSO_CONNECTOR_SETUP_PORT)}`,
    FYSO_DAGU_AUTH: 'Basic ' + Buffer.from(`${env.FYSO_ADMIN_USER}:${env.FYSO_ADMIN_PASSWORD}`).toString('base64'),
    FYSO_OMB_TOKEN: await gatewayToken(env.FYSO_OMB_PORT, fs.readFileSync(path.join(data, 'omb/environment-id'), 'utf8').trim()),
  });
  const result = spawnSync('caddy.exe', ['adapt', '--config', 'Caddyfile', '--adapter', 'caddyfile'],
    {cwd: root, env: settings, encoding: 'utf8', windowsHide: true});
  if (result.status !== 0) throw Error('Caddy could not adapt the Windows gateway configuration.');
  const config = require("./gateway-probe.cjs").withGatewayProbe(JSON.parse(result.stdout), settings);
  const target = path.join(data, 'caddy/config.json');
  const temporary = `${target}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(config), {flag: 'wx'});
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}

prepare().catch(error => { console.error(error.message); process.exitCode = 1; });
