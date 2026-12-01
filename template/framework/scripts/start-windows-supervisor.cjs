// Start this project's process-compose on Windows with no window anywhere, and print the PID that
// lives exactly as long as it does (pc-windows.ps1 watches it while the supervisor comes up).
//
//   node start-windows-supervisor.cjs <process-compose.exe> <project root> <state folder> <args…>
//
// Two constraints meet here (libuv, src/win/process.c):
// - A child started detached gets DETACHED_PROCESS: no console at all. Every console program the
//   supervisor then starts (Caddy, Dagu, Tinyauth, Node, taskkill) gets a console of its own, and
//   Windows shows it (Windows Terminal titled caddy.exe, measured on the x64 runner).
// - A child started attached gets CREATE_NO_WINDOW, a console without a window that the programs
//   it starts share, but joins this Node's job, which kills it when this Node exits: the supervisor
//   then stopped as soon as the mise task returned (run 46534581757).
// So this script starts a copy of itself detached (no console, outside any job of ours), the
// keeper, and the keeper starts process-compose attached with a hidden console and stays until it
// exits. What the keeper could not start goes to <state>/keeper.log.
const fs = require('node:fs');
const path = require('node:path');
const {spawn} = require('node:child_process');

const KEEP = '--keep';
const keeping = process.argv[2] === KEEP;
const [executable, root, state, ...args] = process.argv.slice(keeping ? 3 : 2);

if (keeping) {
  const env = {LOCALAPPDATA: state, APPDATA: state};
  for (const name of ['SystemRoot', 'SystemDrive', 'ComSpec', 'PATH', 'PATHEXT', 'TEMP', 'TMP']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const supervisor = spawn(executable, args, {cwd: root, env, stdio: 'ignore', windowsHide: true});
  supervisor.once('error', error => {
    fs.appendFileSync(path.join(state, 'keeper.log'), `${new Date().toISOString()} ${error.message}\n`);
    process.exit(1);
  });
  supervisor.once('exit', code => process.exit(code ?? 1));
} else {
  // Detached, with no output handle of the mise task: `up` returns while the supervisor runs.
  const keeper = spawn(process.execPath, [__filename, KEEP, executable, root, state, ...args], {
    cwd: root, detached: true, stdio: 'ignore', windowsHide: true,
  });
  keeper.once('spawn', () => {
    console.log(keeper.pid);
    keeper.unref();
  });
  keeper.once('error', error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
