const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');

const reference = /^\.\.\/\.\.\/framework\/workflows\/([a-z0-9][a-z0-9-]*\.ya?ml)\r?\n?$/;
const generated = /^# Fyso Windows workflow: ([a-z0-9][a-z0-9-]*\.ya?ml) ([0-9a-f]{64})\r?\n/;
const digest = contents => createHash('sha256').update(contents.replace(/\r\n/g, '\n')).digest('hex');
// Dagu 2.24.0 on Windows does not expand a variable in `working_dir` (a run of fyso-bot-architect
// started in `<project>\${FYSO_ROOT}`) and resolves a relative one from the workflow file's folder
// (`.` ran in `project\workflows`), so the Windows copy names the project root `../..`.
// Steps run in PowerShell, which cannot start a Bash script: the ones with a Node form use it.
const forWindows = contents => contents
  .replace(/^working_dir: \$\{(?:FYSO_ROOT|ROOT)\}[ \t]*$/m, 'working_dir: ../..')
  .replace(/\bframework\/scripts\/snapshot\.sh\b/g, 'node framework/scripts/snapshot.cjs')
  .replace(/\bframework\/scripts\/panel-actions\.sh (plan|apply)\b/g, 'node framework/scripts/panel-actions.cjs $1');

const root = process.env.FYSO_ROOT || process.cwd();
const project = path.join(root, 'project', 'workflows');
const framework = path.join(root, 'framework', 'workflows');

for (const file of fs.readdirSync(project, {withFileTypes: true})) {
  if (!(file.isFile() || file.isSymbolicLink()) || !/\.ya?ml$/i.test(file.name)) continue;
  const destination = path.join(project, file.name);
  // A checkout made with symbolic links (Git with core.symlinks) has real links, which Dagu
  // refuses ("external DAG file symlinks are disabled"): they become generated copies too.
  const current = file.isSymbolicLink() ? `${fs.readlinkSync(destination).split(path.sep).join('/')}\n` : fs.readFileSync(destination, 'utf8');
  const link = reference.exec(current);
  const marker = generated.exec(current);
  if (!link && (!marker || digest(current.slice(marker[0].length)) !== marker[2])) continue;

  const name = link?.[1] || marker[1];
  const source = path.join(framework, name);
  if (marker && !fs.existsSync(source)) continue;
  const contents = forWindows(fs.readFileSync(source, 'utf8'));
  if (marker?.[2] === digest(contents)) continue;
  const temporary = path.join(project, `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, `# Fyso Windows workflow: ${name} ${digest(contents)}\n${contents}`, {flag: 'wx'});
    if (file.isSymbolicLink()) fs.rmSync(destination);
    fs.renameSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}
