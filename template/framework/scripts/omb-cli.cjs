// The openmausbot CLI as a program and its arguments, always on this project's explicit port
// (the caller passes --port). Elsewhere it is the command on PATH. On native Windows that command
// is a .cmd shim, which Node starts only through a shell, so its Node entry runs directly, as the
// Windows stack starts the server (windows-stack.cjs).
const path = require('node:path');
const {execFileSync} = require('node:child_process');

let entry;
function ombCommand(args, {platform = process.platform, where = () => execFileSync('mise.exe', ['where', 'npm:openmausbot'], {encoding: 'utf8', windowsHide: true}).trim()} = {}) {
  if (platform !== 'win32') return ['openmausbot', args];
  entry ??= path.join(where(), 'node_modules', 'openmausbot', 'cli.js');
  return [process.execPath, [entry, ...args]];
}

module.exports = {ombCommand};
