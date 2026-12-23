const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');

const reference = /^\.\.\/\.\.\/framework\/workflows\/([a-z0-9][a-z0-9-]*\.ya?ml)\r?\n?$/;
const generated = /^# Fyso Windows workflow: ([a-z0-9][a-z0-9-]*\.ya?ml) ([0-9a-f]{64})\r?\n/;
const digest = contents => createHash('sha256').update(contents.replace(/\r\n/g, '\n')).digest('hex');
// Dagu 2.24.0 on Windows does not expand a variable in `working_dir` (a run of fyso-bot-architect
// started in `<project>\${FYSO_ROOT}`) and resolves a relative one from the workflow file's folder
// (`.` ran in `project\workflows`), so the Windows copy names the project root `../..`.
// 2.25.2 changes how path fields are expanded (upstream #3464) and was not run on Windows (D122):
// keep the workaround until a Windows run shows it is unneeded.
// Steps run in PowerShell, which cannot start a Bash script: the ones with a Node form use it.
const forWindows = contents => contents
  .replace(/^working_dir: \$\{(?:FYSO_ROOT|ROOT)\}[ \t]*$/m, 'working_dir: ../..')
  .replace(/\bframework\/scripts\/snapshot\.sh\b/g, 'node framework/scripts/snapshot.cjs')
  .replace(/\bframework\/scripts\/panel-actions\.sh (plan|apply)\b/g, 'node framework/scripts/panel-actions.cjs $1');

const root = process.env.FYSO_ROOT || process.cwd();
const project = path.join(root, 'project', 'workflows');
const framework = path.join(root, 'framework', 'workflows');

const files = new Map(fs.readdirSync(project, {withFileTypes: true}).map(file => [file.name.toLowerCase(), file]));
// Copier can omit workflow symlinks on Windows. Restore the missing framework entries.
const defaults = new Map(fs.readdirSync(framework, {withFileTypes: true})
  .filter(file => file.isFile() && /^[a-z0-9][a-z0-9-]*\.ya?ml$/.test(file.name))
  .map(file => [`fyso-${file.name}`, file.name]));

for (const key of new Set([...files.keys(), ...defaults.keys()])) {
  const file = files.get(key);
  if (file && ((!file.isFile() && !file.isSymbolicLink()) || !/\.ya?ml$/i.test(file.name))) continue;
  const destination = path.join(project, file?.name ?? key);
  const current = file?.isSymbolicLink()
    ? fs.readlinkSync(destination).replaceAll('\\', '/')
    : file ? fs.readFileSync(destination, 'utf8') : '';
  const link = reference.exec(current);
  const marker = generated.exec(current);
  if (file && !link && (!marker || digest(current.slice(marker[0].length)) !== marker[2])) continue;

  const name = link?.[1] ?? marker?.[1] ?? defaults.get(key);
  const source = path.join(framework, name);
  if (marker && !fs.existsSync(source)) continue;
  const contents = forWindows(fs.readFileSync(source, 'utf8'));
  if (marker?.[2] === digest(contents)) continue;
  const temporary = path.join(project, `.${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, `# Fyso Windows workflow: ${name} ${digest(contents)}\n${contents}`, {flag: 'wx'});
    if (file?.isSymbolicLink()) fs.rmSync(destination);
    if (file) fs.renameSync(temporary, destination);
    else fs.linkSync(temporary, destination);
  } finally {
    fs.rmSync(temporary, {force: true});
  }
}
