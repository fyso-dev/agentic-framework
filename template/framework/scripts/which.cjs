// Find a command on PATH without starting a process. Inside the project's sandbox
// (confine.cjs) a spawn stops at the first PATH folder the sandbox denies (EPERM), so
// `which` itself could not start; here a folder that cannot be read is skipped.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const {createRequire} = require('node:module');

/** The real path of `command` as found on PATH; throws ENOENT when no folder has it. */
function which(command, env = process.env) {
  // Windows names programs with their extension (process-compose.exe) and spells PATH as Path.
  const names = process.platform === 'win32' ? [`${command}.exe`, command] : [command];
  for (const dir of String(env.PATH || env.Path || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        fs.accessSync(file, fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return fs.realpathSync(file);
      } catch {}
    }
  }
  throw Object.assign(new Error(`${command}: not found on PATH`), {code: 'ENOENT'});
}

// The yaml library ships with the pinned mise `yaml` CLI: load it from beside that command.
/** The `yaml` library: on Windows from mise's npm:yaml install, elsewhere from beside the `yaml` command on PATH. */
function yaml(env = process.env) {
  if (process.platform === 'win32') {
    const prefix = require('node:child_process').execFileSync('mise.exe', ['where', 'npm:yaml'], {encoding: 'utf8', env}).trim();
    return require(path.join(prefix, 'node_modules', 'yaml'));
  }
  return createRequire(which('yaml', env))('yaml');
}

module.exports = {which, yaml};
