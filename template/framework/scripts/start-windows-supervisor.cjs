const {spawn} = require('node:child_process');
const {realpathSync} = require('node:fs');

const [executable, state, ...args] = process.argv.slice(2);
const resolvedExecutable = realpathSync(executable);
const env = {LOCALAPPDATA: state, APPDATA: state};
for (const name of ['SystemRoot', 'SystemDrive', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) {
  if (process.env[name]) env[name] = process.env[name];
}

// Close the mise task's output pipes when the task exits, even as the supervisor runs.
const supervisor = spawn(resolvedExecutable, args, {
  env, detached: true, stdio: 'ignore', windowsHide: true,
});
supervisor.once('spawn', () => {
  console.log(supervisor.pid);
  supervisor.unref();
});
supervisor.once('error', error => {
  console.error(`${error.message} (working directory: ${process.cwd()})`);
  process.exitCode = 1;
});
