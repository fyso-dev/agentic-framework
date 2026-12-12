// Expose the project's existing stdio launchers to engines that use OMB's native MCP list.
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {loopbackPort} = require('./private-loopback.cjs');
const {which} = require('./which.cjs');

const NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const EXTENSION_ID = /^[a-z][a-z0-9-]{1,30}$/;
const SCRIPT_SEGMENT = /^[A-Za-z0-9_ .-]+$/;
const RESERVED = new Set([
  'fyso', 'dagu', 'ogb', 'computer', 'agents', 'composio', 'data', 'browser',
  'phone', 'dweb', 'openmausbot_connectors', 'openmausbot_phone',
]);
const FYSO_SCRIPT = 'framework/scripts/fyso-mcp.cjs';
const EXT_RUNNER = 'framework/scripts/extensions.cjs';
const SOURCE_KEYS = new Set(['type', 'command', 'args']);
const MISE_DIRS = ['MISE_DATA_DIR', 'MISE_STATE_DIR', 'MISE_CACHE_DIR', 'MISE_CONFIG_DIR'];
const MISE_AGE_FILE = 'MISE_SOPS_AGE_KEY_FILE';
const MISE_LAUNCH_KEYS = new Set([...MISE_DIRS, MISE_AGE_FILE]);
const SERVERS = '/api/mcp/servers';

function readServers(file, optional = false) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (optional && error.code === 'ENOENT') return {};
    throw Error('Could not read project MCP sources.');
  }
  let servers;
  try { servers = JSON.parse(raw)?.mcpServers; } catch { /* Never echo the source. */ }
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
    throw Error('Invalid project MCP source.');
  }
  return servers;
}

// The root is canonical. A symlink must not turn an extension slot into another executable.
function localFile(file) {
  try {
    return fs.realpathSync(file) === file && fs.statSync(file).isFile();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw Error('Could not validate project MCP launcher.');
  }
}

function sourceArgs(name, definition, file) {
  if (!definition || Object.keys(definition).some(key => !SOURCE_KEYS.has(key)) ||
      (definition.type !== undefined && definition.type !== 'stdio') || !Array.isArray(definition.args)) return;
  const {command, args} = definition;
  if (file === 'framework/mcp.json' && name === 'fyso' && command === 'mise' &&
      JSON.stringify(args) === JSON.stringify(['exec', '--', 'node', FYSO_SCRIPT, '--no-dagu'])) {
    return {script: FYSO_SCRIPT, args: ['--no-dagu']};
  }
  if (RESERVED.has(name) || command !== 'framework/scripts/run-ext.sh' || args.length !== 4) return;
  const [id, separator, program, script] = args;
  if (typeof id !== 'string' || !EXTENSION_ID.test(id) || file !== `extensions/${id}/mcp.json` ||
      separator !== '--' || program !== 'node' || typeof script !== 'string' ||
      !script.startsWith(`extensions/${id}/`) || !/\.[cm]?js$/.test(script) ||
      !script.split('/').every(segment => SCRIPT_SEGMENT.test(segment) && segment !== '.' && segment !== '..')) return;
  return {script, args: [], id};
}

function projectSources(root) {
  const framework = 'framework/mcp.json';
  const files = [framework, 'project/mcp.json',
    ...fs.globSync('extensions/*/mcp.json', {cwd: root}).map(file => file.replaceAll('\\', '/')).sort()];
  const declarations = new Map();
  for (const file of files) {
    const source = path.join(root, file);
    for (const [name, definition] of Object.entries(readServers(source, file !== framework))) {
      if (declarations.has(name)) throw Error('Duplicate project MCP declaration.');
      const spec = NAME.test(name) && sourceArgs(name, definition, file);
      declarations.set(name, spec && localFile(source) && localFile(path.join(root, spec.script)) &&
        (!spec.id || localFile(path.join(root, EXT_RUNNER))) ? spec : null);
    }
  }
  for (const name of Object.keys(readServers(path.join(root, 'project/omb-mcp.json'), true))) {
    declarations.set(name, null); // The native definition belongs to the existing managed-MCP path.
  }
  return declarations;
}

function nativeArgs(root, spec, paths = path) {
  const script = paths.join(root, spec.script);
  const target = spec.id ? [paths.join(root, EXT_RUNNER), 'run', spec.id, '--', 'node', script] : [script, ...spec.args];
  // OMB's strict stdio schema has no cwd. mise's global -C also selects this project's env.
  return ['-C', root, 'exec', '--', 'node', ...target];
}

function absoluteSetting(value) {
  if (typeof value !== 'string' || value !== value.trim() || value.length > 16384 ||
      /[\x00-\x1f\x7f]|\$\{/.test(value) || !path.isAbsolute(value) || value.includes(path.delimiter)) return;
  // On Windows a rooted path may lack a drive, or refer to a network share, device or alternate stream.
  if (process.platform === 'win32' && !/^[a-z]:[\\/][^:]*$/i.test(value)) return;
  return value;
}

function miseLaunchEnv(env, root, data) {
  const confined = Boolean(env.FYSO_CONFINED || (env.FYSO_CONFINE && env.FYSO_CONFINE !== 'off'));
  const settings = {};
  for (const name of MISE_DIRS) {
    const value = absoluteSetting(env[name]);
    if (!value) continue;
    const relative = path.relative(root, value);
    // Confinement deliberately permits shared mise installations. State, cache and config stay private.
    if (confined && name !== 'MISE_DATA_DIR' &&
        (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))) continue;
    settings[name] = value;
  }
  const projectKey = path.join(data, 'confine/age.txt');
  const ageFile = confined
    ? (absoluteSetting(projectKey) && localFile(projectKey) ? projectKey : undefined)
    : absoluteSetting(env[MISE_AGE_FILE]) || absoluteSetting(env.SOPS_AGE_KEY_FILE);
  if (ageFile) settings[MISE_AGE_FILE] = ageFile;
  return settings;
}

function ownershipKey(environmentId, {name, command, args}, paths) {
  const fields = [environmentId, name, command, args];
  // Keep the marker format used by registrations created before mise paths were forwarded.
  if (paths.length) fields.push([...paths].sort());
  const digest = createHash('sha256').update(JSON.stringify(fields)).digest('hex');
  return `FYSO_PROJECT_MCP_${digest.toUpperCase()}`;
}

function ownedKey(server, environmentId) {
  // The native listing returns sorted envKeys only, without their values.
  if (server.scope !== 'team' || server.apps !== true || server.bot || server.runsOn ||
      server.resultBudget !== undefined || typeof server.command !== 'string' ||
      !Array.isArray(server.args) || !Array.isArray(server.envKeys)) return;
  const paths = server.envKeys.filter(name => MISE_LAUNCH_KEYS.has(name));
  if (paths.length !== server.envKeys.length - 1) return;
  const key = ownershipKey(environmentId, server, paths);
  if (server.envKeys.includes(key)) return key;
}

async function reconcile({root = process.cwd(), env = process.env, request = fetch, find = which} = {}) {
  const port = loopbackPort(env.FYSO_OMB_PORT);
  if ([8799, 18799, 28799].includes(port)) throw Error('Expected a project OpenMausBot port.');
  let data;
  try {
    root = fs.realpathSync(root);
    if (env.FYSO_ROOT && fs.realpathSync(env.FYSO_ROOT) !== root) throw Error();
    data = fs.realpathSync(path.resolve(root, env.FYSO_DATA || '.data'));
  } catch { throw Error('Run from the configured project root with its OpenMausBot data directory.'); }
  const relativeData = path.relative(root, data);
  if (!relativeData || relativeData === '..' || relativeData.startsWith(`..${path.sep}`) || path.isAbsolute(relativeData)) {
    throw Error('Expected the data directory inside this project.');
  }
  const declarations = projectSources(root);
  let environmentId;
  try {
    const file = path.join(data, 'omb/environment-id');
    if (localFile(file)) environmentId = fs.readFileSync(file, 'utf8').trim();
  } catch { throw Error('Missing project OpenMausBot environment ID.'); }
  if (!environmentId || !/^[\w-]{1,128}$/.test(environmentId)) throw Error('Invalid project OpenMausBot environment ID.');

  async function api(route, method = 'GET', body, accepted = []) {
    let response;
    try {
      response = await request(`http://127.0.0.1:${port}${route}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(10000),
        ...(body && {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)}),
      });
    } catch { throw Error(`OpenMausBot MCP reconciliation could not reach the project API (${method}).`); }
    if (accepted.includes(response.status)) return null;
    if (!response.ok) throw Error(`OpenMausBot MCP reconciliation failed (${method}, HTTP ${response.status}).`);
    try { return await response.json(); } catch { throw Error('Invalid response from the project OpenMausBot API.'); }
  }
  function inventory(listing) {
    if (!Array.isArray(listing?.servers) ||
        listing.servers.some(server => typeof server?.name !== 'string' || !NAME.test(server.name))) {
      throw Error('Invalid OpenMausBot MCP inventory.');
    }
    return listing.servers;
  }

  const identity = await api('/.well-known/openmausbot/environment');
  if (identity?.environmentId !== environmentId) throw Error('OpenMausBot environment ID does not match this project.');
  const existing = inventory(await api(SERVERS));
  const names = new Set(existing.map(server => server.name));
  const result = {added: 0, removed: 0};

  for (const server of existing) {
    // OMB caches a failed startup for 30 minutes. A manual test does not clear it.
    // Re-applying the enabled state schedules the native health check once per up.
    if (declarations.get(server.name) && server.enabled === true && server.offFor?.length) {
      const key = ownedKey(server, environmentId);
      if (!key) continue;
      const current = inventory(await api(SERVERS)).find(entry => entry.name === server.name);
      if (current?.enabled === true && current.offFor?.length && ownedKey(current, environmentId) === key) {
        await api(`${SERVERS}/${server.name}`, 'PATCH', {enabled: true});
      }
      continue;
    }
    // Keep disabled entries as the person's opt-out, including across removal and reinstall.
    if (server.name === 'fyso' || server.enabled !== true || declarations.has(server.name)) continue;
    const key = ownedKey(server, environmentId);
    if (!key) continue;
    // OMB 0.1.141 has no conditional delete. Recheck both the source and the native row before removing it.
    const current = inventory(await api(SERVERS)).find(entry => entry.name === server.name);
    if (!current || current.enabled !== true || ownedKey(current, environmentId) !== key ||
        projectSources(root).has(server.name)) continue;
    if (await api(`${SERVERS}/${server.name}`, 'DELETE', undefined, [404])) result.removed++;
  }

  let command, miseEnv;
  for (const [name, spec] of declarations) {
    if (!spec || names.has(name)) continue;
    try { command ||= find('mise', env); } catch { throw Error('Could not find mise for project MCP launchers.'); }
    const args = nativeArgs(root, spec);
    if (!path.isAbsolute(command) || command !== command.trim() || command.length > 1024 || /[\r\n\0]|\$\{/.test(command) ||
        args.some(arg => arg.length > 4096 || /[\r\n\0]|\$\{/.test(arg))) {
      throw Error('Invalid path for project MCP launcher.');
    }
    const launcher = {name, command, args};
    miseEnv ||= miseLaunchEnv(env, root, data);
    const key = ownershipKey(environmentId, launcher, Object.keys(miseEnv));
    const created = await api(SERVERS, 'POST', {...launcher, env: {[key]: '1', ...miseEnv}}, [409]);
    if (!created) {
      // A 409 means either a concurrent name collision or OMB's configuration lock.
      if (inventory(await api(SERVERS)).some(server => server.name === name)) continue;
      throw Error('OpenMausBot MCP configuration is busy.');
    }
    const saved = inventory(created).find(server => server.name === name);
    if (!saved || saved.enabled !== false || ownedKey(saved, environmentId) !== key) {
      throw Error('Could not verify the new project MCP registration.');
    }
    // Native POST deliberately creates disabled entries. Check it has not been replaced before enabling it.
    const current = inventory(await api(SERVERS)).find(server => server.name === name);
    if (!current || current.enabled !== false || ownedKey(current, environmentId) !== key) continue;
    await api(`${SERVERS}/${name}`, 'PATCH', {enabled: true});
    result.added++;
  }
  return result;
}

module.exports = {reconcile, nativeArgs};
if (require.main === module) {
  reconcile().catch(error => {
    console.error(`project-mcp: ${error.message}`);
    process.exitCode = 1;
  });
}
