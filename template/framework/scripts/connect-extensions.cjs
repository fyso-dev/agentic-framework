// Optional trusted extension connection hooks; project-owned bots remain intact. An extension's
// hook is `extensions/<id>/connect.cjs` (Node, every system) or `connect.sh` (Bash; not on native
// Windows, which has none). Each one runs once its extension's secrets are set and its processes
// are ready, with only its declared environment, read fresh from the project's mise config (a
// hook may follow `ext:add`, whose variables the caller's environment does not have yet). The
// first hook that fails stops the rest, and the exit code says so.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {glob, missing} = require('./extensions.cjs');
const ready = require('./extension-ready.cjs');

/** The hooks to run, in extension order: [id, program, file]. */
function hooks({root = process.cwd(), windows = process.platform === 'win32'} = {}) {
  const ids = [...new Set([...glob('extensions/*/connect.cjs'), ...glob('extensions/*/connect.sh')].map(file => file.split('/')[1]))].sort();
  return ids.map(id => {
    const node = `extensions/${id}/connect.cjs`;
    if (fs.existsSync(path.join(root, node))) return [id, 'node', node];
    return [id, windows ? null : 'bash', `extensions/${id}/connect.sh`];
  });
}

/** `run-ext.sh <id> -- <program> <file>`, or its Node entry under `mise exec` where there is no Bash. */
function launcher(id, program, file, windows = process.platform === 'win32') {
  return windows
    ? ['mise', ['exec', '--', 'node', 'framework/scripts/extensions.cjs', 'run', id, '--', program, file]]
    : ['framework/scripts/run-ext.sh', [id, '--', program, file]];
}

async function main() {
  for (const [id, program, file] of hooks()) {
    if (!program) {
      console.log(`${id}: its connection hook needs Bash, which native Windows does not have; skipped`);
      continue;
    }
    if (missing(id).length) {
      console.log(`${id}: connection pending required secrets`);
      continue;
    }
    const {names, states} = ready.supervisor(id);
    await ready.waitFor(names, {states});
    const [command, args] = launcher(id, program, file);
    const result = spawnSync(command, args, {stdio: 'inherit', windowsHide: true});
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status || 1;
      return;
    }
  }
}

module.exports = {hooks, launcher};
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
