const {spawn} = require('node:child_process');

const [executable, root, state, ...args] = process.argv.slice(2);
const env = {LOCALAPPDATA: state, APPDATA: state};
for (const name of ['SystemRoot', 'SystemDrive', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) {
  if (process.env[name]) env[name] = process.env[name];
}

// Close the mise task's output pipes when the task exits, even as the supervisor runs.
// Not detached: a detached process has no console, so every console program it starts (Caddy,
// Dagu, Tinyauth, Node) opens its own visible console window. With windowsHide alone the
// supervisor gets a hidden console that those programs share.
const supervisor = spawn(executable, args, {
  cwd: root, env, stdio: 'ignore', windowsHide: true,
});
supervisor.once('spawn', () => {
  console.log(supervisor.pid);
  supervisor.unref();
});
supervisor.once('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
