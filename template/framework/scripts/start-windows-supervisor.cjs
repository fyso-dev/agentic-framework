// Start this project's process-compose on Windows with no window anywhere, and print the PID that
// lives exactly as long as it does (pc-windows.ps1 watches it while the supervisor comes up).
//
//   node start-windows-supervisor.cjs <process-compose.exe> <state folder> <args…>   (cwd: project root)
//
// Two constraints meet here (libuv, src/win/process.c):
// - A child started detached gets DETACHED_PROCESS: no console at all. Every console program the
//   supervisor then starts (Caddy, Dagu, Tinyauth, Node, taskkill) gets a console of its own, and
//   Windows shows it (Windows Terminal titled caddy.exe, measured on the x64 runner).
// - A child started attached gets CREATE_NO_WINDOW, a console without a window that the programs
//   it starts share, but joins this Node's job, which kills it when this Node exits: the supervisor
//   would stop as soon as the mise task returned.
// So this script starts a copy of itself detached (no console, outside any job of ours), the
// keeper, and the keeper starts process-compose attached with a hidden console and stays until it
// exits. The supervisor's output and what the keeper could not start go to <state>/startup.log.
const {spawn} = require('node:child_process');
const {appendFileSync, closeSync, openSync, realpathSync} = require('node:fs');
const {join} = require('node:path');

const KEEP = '--keep';
const keeping = process.argv[2] === KEEP;
const [executable, state, ...args] = process.argv.slice(keeping ? 3 : 2);
const startupLog = join(state, 'startup.log');

if (keeping) {
  const env = {LOCALAPPDATA: state, APPDATA: state};
  for (const name of ['SystemRoot', 'SystemDrive', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const output = openSync(startupLog, 'a');
  let supervisor;
  try {
    supervisor = spawn(executable, args, {env, stdio: ['ignore', output, output], windowsHide: true});
  } finally {
    closeSync(output);
  }
  supervisor.once('error', error => {
    appendFileSync(startupLog, `${error.message} (working directory: ${process.cwd()})\n`);
    process.exit(1);
  });
  supervisor.once('exit', code => process.exit(code ?? 1));
} else {
  // Detached, with no output handle of the mise task: `up` returns while the supervisor runs.
  const keeper = spawn(process.execPath, [__filename, KEEP, realpathSync(executable), state, ...args], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  keeper.once('spawn', () => {
    console.log(keeper.pid);
    keeper.unref();
  });
  keeper.once('error', error => {
    console.error(`${error.message} (working directory: ${process.cwd()})`);
    process.exitCode = 1;
  });
}
