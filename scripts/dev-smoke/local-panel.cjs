// Swap only the panel files needed to preview the pending-publication UI.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const frameworkFiles = [
  'framework/panel/dist/assets/index.js',
  'framework/panel/dist/assets/botRoster.js',
  'framework/panel/dist/assets/extension-sdk.js',
  'framework/panel/dist/assets/panel.css',
  'framework/scripts/extensions.cjs',
  'framework/scripts/dist.cjs',
  'framework/scripts/dist.sh',
  'framework/scripts/bot-appearance.cjs',
  'framework/scripts/bots.sh',
  'framework/scripts/team-template.cjs',
  'framework/scripts/render-team.cjs',
  'framework/scripts/panel-actions.cjs',
  'framework/scripts/panel-bot-removal.cjs',
  'framework/scripts/export-bots.cjs',
  'framework/scripts/restore.sh',
];
const bizFiles = [
  'extensions/biz/bot-model.cjs',
  'extensions/biz/managed-setup.cjs',
  'extensions/biz/managed-teams.cjs',
  'extensions/biz/teams-sync.cjs',
  'extensions/biz/profile-session.cjs',
  'extensions/biz/project-access.cjs',
  'extensions/biz/project-policy.cjs',
  'extensions/biz/pages/publication.yaml',
  'extensions/biz/panel/index.css',
  'extensions/biz/panel/main.js',
];

const digest = data => data === null ? null : createHash('sha256').update(data).digest('hex');
function read(file) {
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return null;
  assert.ok(stat.isFile(), `Expected a regular file: ${file}`);
  return fs.readFileSync(file);
}

function applyLocalPanel(project, framework, biz) {
  const journal = path.join(project, '.data/dev-smoke/local-panel.json');
  const saved = read(journal);
  const prior = saved === null ? {} : JSON.parse(saved);
  const next = {};
  const writes = [];
  for (const [files, source] of [[frameworkFiles, framework && path.join(framework, 'template')], [bizFiles, biz]]) {
    for (const file of files) {
      const dest = path.join(project, file);
      const current = read(dest);
      const previous = prior[file];
      if (previous) {
        assert.ok([previous.installed, previous.pending, previous.original].includes(digest(current)),
          `Local preview file changed outside the smoke launcher: ${dest}`);
      }
      if (!source && !previous) continue;
      const baseline = previous
        ? (previous.backup === null ? null : Buffer.from(previous.backup, 'base64'))
        : current;
      const sourceFile = source && path.join(source, file);
      const replacement = sourceFile ? read(sourceFile) : baseline;
      assert.ok(!source || replacement !== null, `Missing local preview file: ${path.join(source || '', file)}`);
      const mode = current && (fs.statSync(dest).mode & 0o777);
      const originalMode = previous?.originalMode ?? mode;
      const replacementMode = sourceFile ? 0o600 | (fs.statSync(sourceFile).mode & 0o100) : originalMode;
      next[file] = {
        originalMode,
        backup: baseline?.toString('base64') ?? null,
        original: digest(baseline),
        installed: digest(replacement),
        pending: digest(current),
      };
      if (digest(current) !== digest(replacement) || (replacement && mode !== replacementMode)) {
        writes.push({dest, replacement, mode: replacementMode});
      }
    }
  }
  if (Object.keys(next).length === 0) return;
  // Save both accepted hashes before changing files so a partial run can be resumed.
  fs.writeFileSync(journal + '.tmp', JSON.stringify(next), {mode: 0o600});
  fs.renameSync(journal + '.tmp', journal);
  for (const {dest, replacement, mode} of writes) {
    if (replacement === null) fs.unlinkSync(dest);
    else {
      fs.mkdirSync(path.dirname(dest), {recursive: true});
      fs.writeFileSync(dest + '.smoke-tmp', replacement, {mode: mode ?? 0o600});
      fs.renameSync(dest + '.smoke-tmp', dest);
    }
  }
  if (framework) {
    for (const entry of Object.values(next)) delete entry.pending;
    fs.writeFileSync(journal + '.tmp', JSON.stringify(next), {mode: 0o600});
    fs.renameSync(journal + '.tmp', journal);
  } else fs.unlinkSync(journal);
}

if (require.main === module) {
  const [, , mode, project, framework, biz] = process.argv;
  assert.ok(['local', 'published'].includes(mode), 'Expected local or published');
  applyLocalPanel(project, mode === 'local' ? framework : null, mode === 'local' ? biz : null);
}

module.exports = {applyLocalPanel, frameworkFiles, bizFiles};
