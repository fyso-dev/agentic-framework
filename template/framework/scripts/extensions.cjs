// Fixed extension slots; no registry or secret values on disk.
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');
const yaml = require('./which.cjs').yaml();
const read = file => yaml.parse(fs.readFileSync(file, 'utf8'));
const parse = text => yaml.parse(text);
function setSource(file, source) {
  const answers = yaml.parseDocument(fs.readFileSync(file, 'utf8'));
  answers.set('_src_path', source);
  fs.writeFileSync(file, answers.toString());
}
const glob = pattern => fs.globSync(pattern).map(file => file.split(path.sep).join('/')).sort();
const validId = id => /^[a-z][a-z0-9-]{1,30}$/.test(id);
function secrets(id) {
  const file = `extensions/${id}/secrets.yaml`;
  const entries = fs.existsSync(file) ? read(file) : [];
  if (!Array.isArray(entries)) throw Error(`${file}: expected a list`);
  for (const entry of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.name)) throw Error(`${file}: invalid secret name`);
  }
  return entries;
}
function missing(id, env = process.env) {
  return secrets(id).filter(s => s.required === true && !env[s.name]).map(s => s.name);
}
const installed = () => glob('.copier-answers.ext-*.yml').map(f => f.slice('.copier-answers.ext-'.length, -4));
// `ext-<id>-*.yaml`, minus files of installed extensions whose id extends <id> (`sample` vs `sample-other`).
function workflows(id) {
  const longer = installed().filter(o => o !== id && o.startsWith(`${id}-`));
  return glob(`project/workflows/ext-${id}-*.yaml`).filter(f => !longer.some(o => f.startsWith(`project/workflows/ext-${o}-`)));
}
// A page may declare a counter: Dagu runs in one state carrying every listed
// label. The panel runs the query; nothing from the extension is evaluated.
const badgeLabel = value => typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9_.=-]{0,63}$/.test(value);
function badge(file, data) {
  const runs=data?.dagu_runs, extra=data && Object.keys(data).filter(key=>!['dagu_runs','warn_labels','attention'].includes(key));
  if(!data || typeof data!=='object' || Array.isArray(data) || extra.length || !runs || typeof runs!=='object' || Array.isArray(runs) || Object.keys(runs).some(key=>!['status','labels'].includes(key)) || runs.status!=='waiting' ||
    !Array.isArray(runs.labels) || !runs.labels.length || runs.labels.length>5 || !runs.labels.every(badgeLabel) ||
    (data.warn_labels!==undefined && (!Array.isArray(data.warn_labels) || !data.warn_labels.length || data.warn_labels.length>5 || !data.warn_labels.every(badgeLabel))) ||
    (data.attention!==undefined && typeof data.attention!=='boolean'))throw new Error(`${file}: invalid page badge`);
  return {dagu_runs:{status:'waiting',labels:runs.labels},...(data.warn_labels&&{warn_labels:data.warn_labels}),...(data.attention===true&&{attention:true})};
}
// `{api, field}` names one top-level field of GET /api/ext/<ext>/<api>, the extension's own API (D79). Data only.
function apiField(id, data, options = []) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).some(key => !['api','field',...options].includes(key)) ||
    typeof data.api !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,40}(\/[a-z0-9][a-z0-9_-]{0,40}){0,3}$/.test(data.api) ||
    typeof data.field !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,39}$/.test(data.field)) return null;
  return {url:`/api/ext/${id}/${data.api}`, field:data.field};
}
// A page may be listed only while its own extension API says so: shown when that field is true (D95).
function visibility(file, id, data) {
  const source = apiField(id, data);
  if (!source) throw new Error(`${file}: invalid page visibility`);
  return source;
}
// A page may count what its own extension API says: a whole number, shown while above zero (D125).
function counter(file, id, data) {
  const source = apiField(id, data, ['attention']);
  if (!source || (data.attention !== undefined && typeof data.attention !== 'boolean')) throw new Error(`${file}: invalid page counter`);
  return {...source, ...(data.attention === true && {attention:true})};
}
function pages(id) {
  return glob(`extensions/${id}/pages/*.yaml`).map(file=>{
    const pageId=file.split('/').pop().slice(0,-5),data=read(file);
    if(!validId(pageId) || !data?.name || typeof data.url!=='string' || !data.url.startsWith(`/extensions/${id}/panel/`) || !/^\/extensions\/[a-z][a-z0-9-]{1,30}\/panel\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.html$/.test(data.url))throw new Error(`${file}: invalid extension page`);
    if(!fs.existsSync('.'+data.url))throw new Error(`${file}: missing page entry`);
    if(typeof data.name!=='string' && (!data.name || typeof data.name!=='object' || Array.isArray(data.name) || !Object.values(data.name).length || Object.values(data.name).some(v=>typeof v!=='string')))throw new Error(`${file}: invalid page name`);
    const name=typeof data.name==='string'?{name:data.name}:{name:data.name.es||data.name.en||Object.values(data.name)[0],name_i18n:data.name};
    const icon=data.icon||'apps';
    if(typeof icon!=='string')throw new Error(`${file}: invalid page icon`);
    if(icon.includes('/') && (!icon.startsWith(`/extensions/${id}/panel/`) || !/^\/extensions\/[a-z][a-z0-9-]{1,30}\/panel\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:png|webp)$/.test(icon) || !fs.existsSync('.'+icon))) {
      throw new Error(`${file}: invalid page icon asset`);
    }
    if(data.herdr!==undefined && (data.herdr!==`herdr/${pageId}` || !fs.existsSync(`extensions/${id}/${data.herdr}/mod.json`) || !fs.existsSync(`extensions/${id}/${data.herdr}/main.js`)))throw new Error(`${file}: invalid herdr view`);
    if(data.topbar!==undefined && (data.topbar!==true || !data.visible))throw new Error(`${file}: a topbar page requires visibility`);
    if(data.badge!==undefined && data.counter!==undefined)throw new Error(`${file}: a page declares badge or counter, not both`);
    if(data.beside!==undefined && data.beside!=='agent')throw new Error(`${file}: invalid page placement: beside accepts only agent`);
    return {id:pageId,...name,url:data.url,icon,...(data.herdr!==undefined&&{herdr:data.herdr}),...(data.topbar===true&&{topbar:true}),...(data.beside!==undefined&&{beside:data.beside}),...(data.badge!==undefined&&{badge:badge(file,data.badge)}),...(data.counter!==undefined&&{counter:counter(file,id,data.counter)}),...(data.visible!==undefined&&{visible:visibility(file,id,data.visible)})};
  });
}
/** Optional Setup step an extension adds (D51): `extensions/<ext>/setup.yaml` with a title and description. */
function setup(id) {
  const file = `extensions/${id}/setup.yaml`;
  if (!fs.existsSync(file)) return null;
  const data = read(file) || {};
  const text = (key, value) => typeof value === 'string' ? {[key]:value} :
    value && typeof value === 'object' ? {[key]:value.es || value.en || Object.values(value)[0], [`${key}_i18n`]:value} : {};
  const step = {...text('title', data.title), ...text('description', data.description)};
  if (!step.title) throw Error(`${file}: a title is required`);
  return step;
}
/**
 * Optional instance switcher (D94): `extensions/<ext>/switcher.yaml` names one URL that
 * returns `{items: [{name, url}]}`. The panel fetches it and lists the items under the
 * brand in the top bar; nothing from the extension is evaluated.
 */
function switcher(id) {
  const file = `extensions/${id}/switcher.yaml`;
  if (!fs.existsSync(file)) return null;
  const data = read(file);
  const extra = data && typeof data === 'object' && !Array.isArray(data) ? Object.keys(data).filter(key => key !== 'url') : ['?'];
  let ok = !extra.length && typeof data.url === 'string';
  if (ok && data.url.startsWith('/')) ok = /^\/(?!\/)[^\s\\]*$/.test(data.url);
  else if (ok) {
    try { const url = new URL(data.url); ok = ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password; } catch { ok = false; }
  }
  if (!ok) throw Error(`${file}: invalid switcher (expected url: an http(s) URL or a path)`);
  return {url:data.url};
}
function inventory(apps, env = process.env) {
  return glob('.copier-answers.ext-*.yml').map(file => {
    const id = file.slice('.copier-answers.ext-'.length, -4);
    if (!validId(id)) throw Error(`Invalid extension id in ${file}`);
    const answers = read(file);
    const base = `extensions/${id}`;
    return {id, pages:pages(id), src:answers._src_path, version:answers._commit || null,
      apps:apps.filter(a => a.file === `${base}/app.yaml`).map(a => a.id),
      secrets:secrets(id).map(s => {
        const description = typeof s.description === 'string' ? {description:s.description} :
          s.description ? {description:s.description.es || s.description.en || Object.values(s.description)[0], description_i18n:s.description} : {};
        // Optional page where the value is obtained; HTTPS only (D50).
        const url = typeof s.url === 'string' && /^https:\/\/[^\s]+$/.test(s.url) ? {url:s.url} : {};
        return {name:s.name, ...description, ...url, required:s.required === true, set:!!env[s.name]};
      }),
      mcpServers:fs.existsSync(`${base}/mcp.json`) ? Object.keys(JSON.parse(fs.readFileSync(`${base}/mcp.json`)).mcpServers || {}) : [],
      workflows:workflows(id).map(f => f.split('/').pop().slice(0,-5)),
      skills:glob(`${base}/skills/*/SKILL.md`).map(f => f.split('/').at(-2)),
      // Department templates (D82): adding one is the person's action through fyso-bot-architect OP=team-import.
      teams:glob(`${base}/teams/*/team.yaml`).map(f => f.split('/').at(-2)),
      ...(setup(id) && {setup:setup(id)}),
      ...(switcher(id) && {switcher:switcher(id)})};
  });
}
function check(env = process.env) {
  const errors = [], ports = new Map(), base = Number(env.FYSO_HTTP_PORT);
  for (const [name, value] of Object.entries(env).filter(([name]) => /^FYSO_EXT_.*_PORT$/.test(name))) {
    const port = Number(value);
    if (!/^\d+$/.test(value) || !Number.isInteger(base) || port < base+10 || port > base+19 || port > 65535) errors.push(`${name} must be in extension port block ${base+10}..${Math.min(base+19,65535)}`);
    if (ports.has(port)) errors.push(`Port collision: ${name} and ${ports.get(port)}`);
    ports.set(port,name);
  }
  for (const id of installed()) {try {pages(id);} catch(error) {errors.push(error.message);}}
  const switchers = installed().filter(id => fs.existsSync(`extensions/${id}/switcher.yaml`));
  for (const id of switchers) {try {switcher(id);} catch(error) {errors.push(error.message);}}
  if (switchers.length > 1) errors.push(`Only one extension may declare a switcher: ${switchers.join(', ')}`);
  return errors;
}
/**
 * Extensions waiting for a required secret. Never a start failure: the stack runs, the extension's
 * processes stay idle, and saving the secret (ext.cjs configured) restarts them.
 */
function pending(env = process.env) {
  return glob('extensions/*/secrets.yaml').map(file => file.split('/')[1])
    .flatMap(id => missing(id,env).map(name => `${id}: required secret ${name} is empty; the extension stays stopped until it is set`));
}
/**
 * The supervisor's processes of extensions waiting for a required secret. They start disabled
 * (process-compose `disabled`), so neither a restart policy loops them nor the stack reads as
 * starting; saving the secret starts them (ext.cjs configured). run() itself still refuses, so a
 * workflow, a check or a probe never reports work it did not do.
 */
function waitingProcesses(env = process.env) {
  return glob('extensions/*/secrets.yaml').map(file => file.split('/')[1]).filter(id => missing(id,env).length)
    .filter(id => fs.existsSync(`extensions/${id}/process.yaml`))
    .flatMap(id => Object.keys(read(`extensions/${id}/process.yaml`)?.processes || {}));
}
/** A process-compose override that disables the waiting processes (JSON is YAML). */
function waitingOverride(file, env = process.env) {
  const processes = Object.fromEntries(waitingProcesses(env).map(name => [name, {disabled: true}]));
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify({version: '0.5', processes}) + '\n');
  return file;
}
/** Same short /tmp convention as the framework's other sockets (macOS caps paths at 104 bytes). */
function extensionSocket(id, port = process.env.FYSO_HTTP_PORT) {
  if (!validId(id) || !/^[0-9]+$/.test(String(port || ''))) throw Error('extension socket needs a valid id and FYSO_HTTP_PORT');
  return `/tmp/fyso-ext-${id}-${port}.sock`;
}
const PENDING_SECRETS = 75;
// A command that outlived FYSO_HOOK_TIMEOUT_MS (as timeout(1) reports it).
const TIMED_OUT = 124;
const WINDOWS_BASICS = ['SystemRoot','SystemDrive','ComSpec','PATHEXT','TEMP','TMP','USERPROFILE','APPDATA','LOCALAPPDATA',
  'HOMEDRIVE','HOMEPATH','ProgramData','ProgramFiles','windir','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE',
  'MISE_DATA_DIR','MISE_CACHE_DIR','MISE_STATE_DIR','MISE_SOPS_ROPS'];
function run(id, command) {
  if (!validId(id) || command.shift() !== '--' || !command.length) throw Error('Usage: run-ext.sh <ext> -- <cmd…>');
  const absent = missing(id);
  // A bots hook's caller may lack the secrets itself (a Dagu step), so it learns this from the exit code.
  if (absent.length) throw Object.assign(Error(`${id}: required secret(s) empty: ${absent.join(', ')}`), {exitCode: process.env.FYSO_BOTS_HOOK ? PENDING_SECRETS : 1});
  const windows = process.platform === 'win32';
  // The engine's limit on MCP instructions (run-omb.sh): an extension's MCP server sizes its own by it.
  const names = new Set(['PATH','HOME','SOPS_AGE_KEY_FILE','MISE_SOPS_AGE_KEY_FILE','CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH',...secrets(id).map(s => s.name),
    // What any program needs to start on Windows (variable names are case-insensitive there).
    ...(windows ? WINDOWS_BASICS : [])].map(name => windows ? name.toUpperCase() : name));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FYSO_AUTH_') && (names.has(windows ? k.toUpperCase() : k) || k.startsWith('FYSO_'))));
  // Which conversation this server works for (turn-origin.cjs), without the token file's path.
  delete env.FYSO_TURN_KEY;
  // This launcher's own deadline (bots hooks); a launcher the command starts does not inherit it.
  delete env.FYSO_HOOK_TIMEOUT_MS; delete env.FYSO_HOOK_GRACE_MS;
  const key = require('./turn-origin.cjs').turnKey();
  if (key) env.FYSO_TURN_KEY = key;
  // The private socket behind /api/ext/<id>/ (D79); the extension creates it with mode 0600.
  // Native Windows has none: its supervisor gives the extension FYSO_EXT_LISTEN and FYSO_EXT_TOKEN.
  if (!windows && /^[0-9]+$/.test(process.env.FYSO_HTTP_PORT || '')) env.FYSO_EXT_SOCKET = extensionSocket(id);
  // The child leads its own process group so a signal reaches intermediate shells and their
  // children too. Never block the event loop (spawnSync): a SIGTERM to this wrapper would kill
  // it without reaching the service, which keeps running with the supervisor's pipes open.
  // Windows has no process groups (and a detached child gets a console window): the supervisor
  // stops the whole process tree there.
  const child = spawn(command[0],command.slice(1),{env,stdio:'inherit',detached:!windows,windowsHide:true});
  const forward = signal => {
    try {if (windows) throw Error('no process groups'); process.kill(-child.pid,signal);} catch {try {child.kill(signal);} catch {/* already gone */}}
  };
  for (const signal of ['SIGTERM','SIGINT','SIGHUP']) process.on(signal,() => forward(signal));
  // Only this launcher holds the group, so it enforces the deadline: SIGTERM, then a forced stop
  // of the whole tree for a command that does not exit.
  let timedOut = false;
  const timeoutMs = Number(process.env.FYSO_HOOK_TIMEOUT_MS);
  if (timeoutMs > 0) setTimeout(() => {
    timedOut = true;
    if (windows) return require('node:child_process').spawnSync('taskkill',['/pid',String(child.pid),'/T','/F'],{stdio:'ignore',windowsHide:true});
    forward('SIGTERM');
    setTimeout(() => forward('SIGKILL'),Number(process.env.FYSO_HOOK_GRACE_MS) || 5000);
  },timeoutMs);
  child.on('error',error => {console.error(error.message); process.exit(1);});
  child.on('exit',(code,signal) => {
    if (timedOut) {
      // What the command left behind in its group goes too.
      if (!windows) forward('SIGKILL');
      process.exit(TIMED_OUT);
    }
    // Mirror the child's status: re-raise its terminating signal, or exit with its code.
    if (signal) {
      for (const name of ['SIGTERM','SIGINT','SIGHUP']) process.removeAllListeners(name);
      process.kill(process.pid,signal);
    } else process.exit(code ?? 1);
  });
}
/** `run-ext.sh <id> -- <program> <file>`, or its Node entry under `mise exec` where there is no Bash. */
function launcher(id, program, file, windows = process.platform === 'win32') {
  return windows
    ? ['mise', ['exec', '--', 'node', 'framework/scripts/extensions.cjs', 'run', id, '--', program, file]]
    : ['framework/scripts/run-ext.sh', [id, '--', program, file]];
}
/**
 * An extension's health check: `doctor.cjs` (Node, every system) wins over `doctor.sh` (Bash, which
 * native Windows does not have), as connection hooks do. [program, file], or null when there is
 * none to run here.
 */
function doctorScript(id, {root = '.', windows = process.platform === 'win32'} = {}) {
  if (fs.existsSync(path.join(root, `extensions/${id}/doctor.cjs`))) return ['node', `extensions/${id}/doctor.cjs`];
  if (!windows && fs.existsSync(path.join(root, `extensions/${id}/doctor.sh`))) return ['bash', `extensions/${id}/doctor.sh`];
  return null;
}
/**
 * Run one extension's check through its launcher: 'ok', 'failed', 'none' (it has none to run here)
 * or 'pending' (a required secret is empty: the check cannot run yet, and that is not a failure).
 */
function doctor(id, {windows = process.platform === 'win32', stdio = 'ignore', spawn = require('node:child_process').spawnSync} = {}) {
  const script = doctorScript(id, {windows});
  if (!script) return 'none';
  if (missing(id).length) return 'pending';
  const [command, args] = launcher(id, ...script, windows);
  const result = spawn(command, args, {stdio, windowsHide: true});
  return !result.error && result.status === 0 ? 'ok' : 'failed';
}
module.exports = {PENDING_SECRETS, TIMED_OUT,read, parse, setSource, glob, validId, pages, secrets, missing, setup, switcher, workflows, inventory, check, pending, waitingProcesses, waitingOverride, extensionSocket, launcher, doctorScript, doctor};
if (require.main === module) {
  try {
    if (process.argv[2] === 'run') run(process.argv[3],process.argv.slice(4));
    else if (process.argv[2] === 'check') {
      const errors = check(); errors.forEach(e => console.error(e)); process.exitCode = errors.length ? 1 : 0;
    } else if (process.argv[2] === 'pending') {
      pending().forEach(line => console.log(line));
    } else if (process.argv[2] === 'waiting-override') {
      console.log(waitingOverride(process.argv[3]));
    } else if (process.argv[2] === 'doctors') {
      // `mise run doctor`: one line per check, `<ok|failed> <file>`; the checks' own output goes to stderr.
      for (const id of installed().filter(validId)) {
        const script = doctorScript(id);
        if (!script) continue;
        const state = doctor(id, {stdio: ['ignore', 2, 2]});
        // Waiting for a secret: `pending` already reports it as a warning.
        if (state === 'pending') continue;
        console.log(`${state} ${script[1]}`);
        if (state === 'failed') process.exitCode = 1;
      }
    } else throw Error('Unknown extension operation');
  } catch (error) { console.error(error.message); process.exitCode = error.exitCode || 1; }
}
