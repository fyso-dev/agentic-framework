// Optional trusted extension connection hooks; project-owned bots remain intact. An extension's
// hook is `extensions/<id>/connect.cjs` (Node, every system) or `connect.sh` (Bash; not on native
// Windows, which has none). Each one runs once its extension's secrets are set and its processes
// are ready, with only its declared environment, read fresh from the project's mise config (a
// hook may follow `ext:add`, whose variables the caller's environment does not have yet). The
// first hook that fails stops the rest, and the exit code says so.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {glob, missing, launcher, PENDING_SECRETS, TIMED_OUT} = require('./extensions.cjs');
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

/**
 * Optional `extensions/<id>/bots.cjs`, after the project's bots changed (D123), through the same
 * launcher. The change is already made: a hook never fails it, it only returns warnings. No
 * process gating, so the change does not wait on a service; a hook copes with its own being
 * down. Its output goes to stderr (stdout is the caller's result), and a change it makes itself
 * does not run the hooks again.
 */
function botHooks({env = process.env, timeoutMs = 60000, graceMs = 5000, log = console.error} = {}) {
  if (env.FYSO_BOTS_HOOK) return [];
  const warnings = [];
  for (const file of glob('extensions/*/bots.cjs')) {
    const id = file.split('/')[1];
    let failure;
    try {
      const [command, args] = launcher(id, 'node', file);
      // The launcher enforces the deadline on the hook's process tree; this later forced stop only
      // covers a launcher that is itself stuck.
      const result = spawnSync(command, args, {stdio: ['ignore', 2, 2], timeout: timeoutMs + graceMs + 30000, killSignal: 'SIGKILL', windowsHide: true,
        env: {...env, FYSO_BOTS_HOOK: '1', FYSO_HOOK_TIMEOUT_MS: String(timeoutMs), FYSO_HOOK_GRACE_MS: String(graceMs)}});
      if (result.error?.code === 'ETIMEDOUT' || result.status === TIMED_OUT) failure = 'timed out';
      else if (result.error) failure = `could not start (${result.error.code})`;
      // The caller's environment need not hold the secrets; the launcher reads them and says so.
      else if (result.status === PENDING_SECRETS) log(`${id}: bots hook pending required secrets`);
      else if (result.status !== 0) failure = `failed (${result.signal ?? `exit ${result.status}`})`;
    } catch (error) { failure = `failed (${error.message})`; }
    if (failure) {
      warnings.push(`${id}: bots hook ${failure}; it runs again after the next bot change`);
      log(warnings.at(-1));
    }
  }
  return warnings;
}

async function main() {
  try {
    await require('./project-mcp.cjs').reconcile();
  } catch {
    console.error('Project MCP registration pending. Run mise run up to retry.');
  }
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

module.exports = {hooks, launcher, botHooks};
if (require.main === module) {
  if (process.argv[2] === 'bots') botHooks();
  else main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
