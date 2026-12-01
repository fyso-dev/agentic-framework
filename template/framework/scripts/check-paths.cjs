// Fail if tracked (or staged) files contain machine-specific absolute paths. Paths must be derived
// (script location, git root, mise config_root) or come from env vars. Runs on the git checkout of
// the current directory, so `dev-task` uses it on its worktree. Optional pathspecs limit the scan
// to what a caller commits (the snapshot commits only its own paths; a template source recorded
// elsewhere must not block it). Node, so native Windows runs it; check-paths.sh hands over.
const {spawnSync} = require('node:child_process');

const PATTERN = String.raw`/Users/[A-Za-z0-9._-]+|/home/[A-Za-z0-9._-]+/|/private/tmp/|/var/folders/|/opt/homebrew/|C:\\Users\\`;
const SELF = ['scripts/check-paths.sh', 'framework/scripts/check-paths.sh', 'template/framework/scripts/check-paths.sh',
  'framework/scripts/check-paths.cjs', 'template/framework/scripts/check-paths.cjs'].map(file => `:!${file}`);

function checkPaths(pathspecs) {
  const top = spawnSync('git', ['rev-parse', '--show-toplevel'], {encoding: 'utf8', windowsHide: true});
  if (top.status !== 0) throw Error('not a git checkout');
  const found = spawnSync('git', ['grep', '--cached', '-nIE', PATTERN, '--', ...(pathspecs.length ? pathspecs : ['.']), ...SELF],
    {cwd: top.stdout.trim(), stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true});
  if (found.status === 0) {
    console.error('error: machine-specific absolute paths found (see above).');
    return 1;
  }
  console.log('No machine-specific paths.');
  return 0;
}

module.exports = {PATTERN, checkPaths};
if (require.main === module) {
  try { process.exitCode = checkPaths(process.argv.slice(2)); } catch (error) { console.error(`error: ${error.message}`); process.exitCode = 1; }
}
