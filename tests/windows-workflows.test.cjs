const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('Windows restores setup-check when Copier omitted the workflow symlink', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-windows-missing-workflow-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const project = path.join(root, 'project', 'workflows');
  const framework = path.join(root, 'framework', 'workflows');
  for (const folder of [project, framework]) fs.mkdirSync(folder, {recursive: true});
  const source = path.join(__dirname, '../template/framework/workflows/setup-check.yaml');
  fs.copyFileSync(source, path.join(framework, 'setup-check.yaml'));
  const workflow = path.join(project, 'fyso-setup-check.yaml');
  const refresh = () => execFileSync(process.execPath,
    [path.join(__dirname, '../template/framework/scripts/windows-workflows.cjs')],
    {env: {...process.env, FYSO_ROOT: root}});

  refresh();
  const copy = fs.readFileSync(workflow, 'utf8');
  assert.match(copy, /\nname: fyso-setup-check\r?\n/);
  assert.match(copy, /\nworking_dir: \.\.\/\.\.\r?\n/);
  refresh();
  assert.equal(fs.readFileSync(workflow, 'utf8'), copy);
});

test('Windows refreshes framework workflow copies and preserves project edits', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-windows-workflows-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const project = path.join(root, 'project', 'workflows');
  const framework = path.join(root, 'framework', 'workflows');
  for (const folder of [project, framework]) fs.mkdirSync(folder, {recursive: true});
  const source = path.join(framework, 'example.yaml');
  const workflow = path.join(project, 'fyso-example.yaml');
  const custom = path.join(project, 'custom.yaml');
  const original = 'name: initial\n';
  fs.writeFileSync(source, original);
  fs.writeFileSync(workflow, '../../framework/workflows/example.yaml\r\n');
  fs.writeFileSync(custom, 'name: custom\n');
  const refresh = () => execFileSync(process.execPath,
    [path.join(__dirname, '../template/framework/scripts/windows-workflows.cjs')],
    {env: {...process.env, FYSO_ROOT: root}});

  refresh();
  assert.match(fs.readFileSync(workflow, 'utf8'), /\nname: initial\n$/);
  const refreshed = 'name: refreshed\n';
  fs.writeFileSync(source, refreshed);
  fs.writeFileSync(workflow, fs.readFileSync(workflow, 'utf8').replaceAll('\n', '\r\n'));
  refresh();
  assert.match(fs.readFileSync(workflow, 'utf8'), /\nname: refreshed\n$/);
  const current = fs.readFileSync(workflow, 'utf8');
  fs.unlinkSync(source);
  refresh();
  assert.equal(fs.readFileSync(workflow, 'utf8'), current);
  const userEdit = fs.readFileSync(workflow, 'utf8').replace('name: refreshed', 'name: edited');
  fs.writeFileSync(workflow, userEdit);
  fs.writeFileSync(source, original);
  refresh();
  assert.equal(fs.readFileSync(workflow, 'utf8'), userEdit);
  assert.equal(fs.readFileSync(custom, 'utf8'), 'name: custom\n');
});

test('a real symbolic link to a framework workflow becomes a generated copy, which Dagu accepts', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-windows-symlinks-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const project = path.join(root, 'project', 'workflows');
  const framework = path.join(root, 'framework', 'workflows');
  for (const folder of [project, framework]) fs.mkdirSync(folder, {recursive: true});
  fs.writeFileSync(path.join(framework, 'bot-architect.yaml'), 'name: fyso-bot-architect\nworking_dir: ${FYSO_ROOT}\n');
  const workflow = path.join(project, 'fyso-bot-architect.yaml');
  try { fs.symlinkSync('../../framework/workflows/bot-architect.yaml', workflow); } catch { t.skip('symbolic links need Developer Mode here'); return; }
  execFileSync(process.execPath, [path.join(__dirname, '../template/framework/scripts/windows-workflows.cjs')], {env: {...process.env, FYSO_ROOT: root}});
  assert.equal(fs.lstatSync(workflow).isSymbolicLink(), false);
  assert.match(fs.readFileSync(workflow, 'utf8'), /^# Fyso Windows workflow: bot-architect\.yaml [0-9a-f]{64}\nname: fyso-bot-architect\nworking_dir: \.\.\/\.\.\n$/);
});

test('Windows copies start the Node form of a step that has one', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-windows-steps-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const project = path.join(root, 'project', 'workflows');
  const framework = path.join(root, 'framework', 'workflows');
  for (const folder of [project, framework]) fs.mkdirSync(folder, {recursive: true});
  fs.writeFileSync(path.join(framework, 'bots-apply.yaml'), 'steps:\n  - command: framework/scripts/snapshot.sh bots\n  - command: framework/scripts/panel-actions.sh apply\n  - command: framework/scripts/panel-actions.sh check\n');
  fs.writeFileSync(path.join(project, 'fyso-bots-apply.yaml'), '../../framework/workflows/bots-apply.yaml\n');
  execFileSync(process.execPath, [path.join(__dirname, '../template/framework/scripts/windows-workflows.cjs')], {env: {...process.env, FYSO_ROOT: root}});
  const copy = fs.readFileSync(path.join(project, 'fyso-bots-apply.yaml'), 'utf8');
  assert.match(copy, /command: node framework\/scripts\/snapshot\.cjs bots\n/);
  assert.match(copy, /command: node framework\/scripts\/panel-actions\.cjs apply\n/);
  assert.match(copy, /command: framework\/scripts\/panel-actions\.sh check\n/);
});
