// Load the YAML library installed by the project's pinned mise npm tool.
const {execFileSync} = require('node:child_process');
const {realpathSync} = require('node:fs');
const {createRequire} = require('node:module');
const path = require('node:path');

module.exports = function loadYaml() {
  if (process.platform === 'win32') {
    const prefix = execFileSync('mise.exe', ['where', 'npm:yaml'], {encoding: 'utf8'}).trim();
    return require(path.join(prefix, 'node_modules', 'yaml'));
  }
  const cli = execFileSync('which', ['yaml'], {encoding: 'utf8'}).trim();
  return createRequire(realpathSync(cli))('yaml');
};
