// The openmausbot CLI, always on this project's explicit port (the caller passes --port).
// Elsewhere it is the command on PATH. On native Windows that command is a .cmd shim, which Node
// starts only through a shell, so its Node entry runs directly, as the Windows stack starts the
// server (windows-stack.cjs). The pinned CLI also aborts in libuv's shutdown on Windows after it
// has done its work and written its answer (docs/windows-native.md); `ombRun` reads such a run by
// its answer, and a JSON answer that names an error stays a failure.
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');

const ABORTED_AT_EXIT = /^Assertion failed: !\(handle->flags & UV_HANDLE_CLOSING\), file src\\win\\async\.c, line \d+\r?$/m;

let entry;
function ombCommand(args, {platform = process.platform, where = () => execFileSync('mise.exe', ['where', 'npm:openmausbot'], {encoding: 'utf8', windowsHide: true}).trim()} = {}) {
  if (platform !== 'win32') return ['openmausbot', args];
  entry ??= path.join(where(), 'node_modules', 'openmausbot', 'cli.js');
  return [process.execPath, [entry, ...args]];
}

/** The last JSON object the CLI printed, or null. */
function answer(stdout) {
  const text = String(stdout || '').trim(), at = text.lastIndexOf('\n{');
  try { return JSON.parse(at < 0 ? text : text.slice(at + 1)); } catch { return null; }
}

/** Whether a failed run is only the Windows shutdown abort after a clean answer. */
function abortedAfterAnswer({status, stdout, stderr}, platform = process.platform) {
  if (platform !== 'win32' || status === 0 || !ABORTED_AT_EXIT.test(String(stderr || ''))) return false;
  const said = answer(stdout);
  return !(said && typeof said === 'object' && (said.error || said.ok === false));
}

/** Run the CLI to its end: {status, stdout, stderr}, with the Windows shutdown abort read as success. */
function ombRun(args, {timeout, maxBuffer = 8 * 1024 * 1024, platform = process.platform, command = ombCommand} = {}) {
  const [file, argv] = command(args, {platform});
  const result = spawnSync(file, argv, {encoding: 'utf8', timeout, maxBuffer, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  if (result.error) throw result.error;
  const run = {status: result.status ?? 1, stdout: result.stdout, stderr: result.stderr};
  return abortedAfterAnswer(run, platform) ? {...run, status: 0, stderr: run.stderr.replace(ABORTED_AT_EXIT, '').trim()} : run;
}

/** Like execFileSync: its stdout, or an error carrying status, stdout and stderr. */
function ombExec(args, options) {
  const run = ombRun(args, options);
  if (run.status !== 0) throw Object.assign(Error(`openmausbot ${args[0] ?? ''} failed (exit ${run.status})`), run);
  return run.stdout;
}

module.exports = {ombCommand, ombRun, ombExec, abortedAfterAnswer};
