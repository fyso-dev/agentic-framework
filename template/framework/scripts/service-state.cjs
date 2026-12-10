// Which framework processes still run older code than the project holds (fyso-update).
// Each run script records, when it starts, a fingerprint of what it loads: its block of
// process-compose.yaml, the run script, the shared scripts it sources or calls and the Node
// modules those require. A process is stale when the files on disk no longer match its
// record, which works the same whether framework/ is versioned or an installed archive.
//
//   service-state.cjs started <name>     record the running fingerprint (run scripts)
//   service-state.cjs stale              stale processes, one per line
//   service-state.cjs pending [name…]    record the processes left for a manual restart
//   service-state.cjs status             pending processes still stale, as JSON
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

/** Framework processes whose code this tracks. Caddy is restarted on every update. */
const PROCESSES = ['web-auth', 'connector-setup', 'mcp-remote', 'dagu', 'omb'];
/** Processes the panel may restart: the tracked ones plus the gateway. */
const RESTARTABLE = [...PROCESSES, 'caddy'];
// lib.sh is sourced by every run script: it counts as one file, plus what a function it uses runs.
const LIB_FUNCTIONS = {confined_exec: ['framework/scripts/confine.cjs']};

/** The process's own block of process-compose.yaml, as text ('' when absent). */
function block(root, name) {
  let text = '';
  try { text = fs.readFileSync(path.join(root, 'process-compose.yaml'), 'utf8'); } catch { return ''; }
  const lines = text.split('\n'), start = lines.indexOf(`  ${name}:`);
  if (start < 0) return '';
  let end = start + 1;
  while (end < lines.length && !/^ {0,2}\S/.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}

/** Files a process loads, relative to the project root, sorted. */
function files(root, name) {
  const command = /^\s+command:\s*(\S+)/m.exec(block(root, name));
  const seen = new Set(), queue = command ? [command[1]] : [];
  const add = file => { if (!seen.has(file)) { seen.add(file); queue.push(file); } };
  while (queue.length) {
    const file = queue.shift();
    seen.add(file);
    const full = path.join(root, file);
    if (file === 'framework/bin') {
      let entries = [];
      try { entries = fs.readdirSync(full); } catch {}
      seen.delete(file);
      for (const entry of entries) seen.add(`${file}/${entry}`);
      continue;
    }
    let text;
    try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
    const dir = path.posix.dirname(file);
    if (file.endsWith('.sh')) {
      if (path.posix.basename(file) === 'lib.sh') continue;
      for (const match of text.matchAll(/\$\(dirname "\$0"\)\/([\w.-]+\.(?:sh|cjs))/g)) add(`${dir}/${match[1]}`);
      for (const match of text.matchAll(/framework\/scripts\/([\w.-]+\.(?:sh|cjs|js))/g)) add(`framework/scripts/${match[1]}`);
      if (/(^|[\s"'])(\$FYSO_ROOT\/)?framework\/bin\b/m.test(text)) add('framework/bin');
      for (const [fn, used] of Object.entries(LIB_FUNCTIONS)) if (new RegExp(`\\b${fn}\\b`).test(text)) used.forEach(add);
    } else {
      for (const match of text.matchAll(/require\(\s*['"](\.\.?\/[\w./-]+)['"]\s*\)/g)) {
        const target = path.posix.normalize(`${dir}/${match[1]}`);
        add(/\.(c?js|json)$/.test(target) ? target : `${target}.cjs`);
      }
    }
  }
  return [...seen].sort();
}

function fingerprint(root, name) {
  const hash = crypto.createHash('sha256').update(`block\0${block(root, name)}\0`);
  for (const file of files(root, name)) {
    let content = 'missing';
    try { content = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex'); } catch {}
    hash.update(`${file}\0${content}\0`);
  }
  return hash.digest('hex');
}

const dir = (root, env) => path.join(env.FYSO_DATA || path.join(root, '.data'), 'services');
const pendingFile = (root, env) => path.join(dir(root, env), 'restart-pending.json');
const known = name => PROCESSES.includes(name);

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify(value)}\n`);
  fs.renameSync(temporary, file);
}

function started(name, root = process.cwd(), env = process.env) {
  if (!known(name)) throw new Error(`unknown framework process: ${name}`);
  writeJson(path.join(dir(root, env), `${name}.json`), {fingerprint: fingerprint(root, name)});
}

/** A process without a record started before this tracking existed: it runs older code. */
function stale(root = process.cwd(), env = process.env) {
  return PROCESSES.filter(name => {
    try { return JSON.parse(fs.readFileSync(path.join(dir(root, env), `${name}.json`), 'utf8')).fingerprint !== fingerprint(root, name); }
    catch { return true; }
  });
}

function setPending(names, root = process.cwd(), env = process.env) {
  const unknown = names.filter(name => !known(name));
  if (unknown.length) throw new Error(`unknown framework process: ${unknown.join(', ')}`);
  const file = pendingFile(root, env);
  if (names.length) writeJson(file, {processes: [...new Set(names)]});
  else fs.rmSync(file, {force: true});
}

/** The recorded processes still running older code; cleared once each has restarted. */
function status(root = process.cwd(), env = process.env) {
  let recorded = [];
  try { recorded = JSON.parse(fs.readFileSync(pendingFile(root, env), 'utf8')).processes; } catch {}
  if (!Array.isArray(recorded)) recorded = [];
  const current = stale(root, env), processes = recorded.filter(name => known(name) && current.includes(name));
  if (processes.length !== recorded.length) setPending(processes, root, env);
  return {processes};
}

module.exports = {PROCESSES, RESTARTABLE, files, fingerprint, started, stale, setPending, status};
if (require.main === module) {
  const [operation, ...names] = process.argv.slice(2);
  try {
    if (operation === 'started' && names.length === 1) started(names[0]);
    else if (operation === 'stale' && !names.length) for (const name of stale()) console.log(name);
    else if (operation === 'pending') setPending(names);
    else if (operation === 'status' && !names.length) console.log(JSON.stringify(status()));
    else throw new Error('usage: service-state.cjs <started name|stale|pending [name…]|status>');
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}
