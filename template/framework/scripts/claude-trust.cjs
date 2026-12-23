#!/usr/bin/env node
'use strict';
// Claude Code ignores permissions.allow of a project folder until a person accepts its trust dialog
// there, and only says so on stderr. This prints one line for doctor when that is the case, and nothing
// otherwise or when it cannot tell. Read-only: accepting trust is the person's security decision.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const git = (cwd, ...args) => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.replace(/\r?\n$/, '') : null;
};
const real = (dir) => fs.realpathSync.native(dir);
// Claude Code writes keys with forward slashes; Windows paths are case-insensitive.
const comparable = (dir) => {
  const normal = path.resolve(dir).normalize('NFC');
  return process.platform === 'win32' ? normal.replace(/\\/g, '/').toLowerCase() : normal;
};

function allowFiles(root) {
  return ['.claude/settings.json', '.claude/settings.local.json'].filter((file) => {
    try {
      if (!json(path.join(root, file)).permissions.allow.length) return false;
    } catch { return false; }
    // An untracked local file is the person's own, and applies without trust.
    return !file.endsWith('.local.json') || git(root, 'ls-files', '--error-unmatch', file) !== null;
  });
}

// The folder Claude Code records trust for: the repository root (the main one from a linked worktree),
// or the folder itself outside git. A trusted parent does not count. null when it cannot be told.
function trustFolder(root) {
  const found = git(root, 'rev-parse', '--git-dir', '--git-common-dir', '--show-toplevel');
  if (found === null) {
    for (let dir = root; ; dir = path.dirname(dir)) {
      if (fs.existsSync(path.join(dir, '.git'))) return null;
      if (dir === path.dirname(dir)) return root;
    }
  }
  const [own, common, top] = found.split(/\r?\n/).map((dir) => real(path.resolve(root, dir)));
  if (own === common) return top;
  if (path.basename(common) === '.git') return path.dirname(common);
  return git(common, 'config', '--bool', 'core.bare') === 'true' ? common : null;
}

function claudeConfig(home) {
  const custom = process.env.CLAUDE_CONFIG_DIR;
  const legacy = path.join(custom || path.join(home, '.claude'), '.config.json');
  return fs.existsSync(legacy) ? legacy : path.join(custom || home, '.claude.json');
}

function main() {
  const root = real(process.env.FYSO_ROOT || path.resolve(__dirname, '../..'));
  const files = allowFiles(root);
  if (!files.length) return;
  const folder = trustFolder(root);
  const home = os.homedir();
  // Trust of the home folder is never recorded, so there is nothing to look up.
  if (!folder || comparable(folder) === comparable(real(home))) return;
  let projects = {};
  try {
    projects = json(claudeConfig(home)).projects || {};
  } catch (error) {
    if (error.code !== 'ENOENT') return; // no file means nothing was ever accepted
  }
  const wanted = comparable(folder);
  if (Object.entries(projects).some(([dir, entry]) => entry?.hasTrustDialogAccepted === true && comparable(dir) === wanted)) return;
  console.log(`Claude Code ignores the permissions.allow rules in ${files.join(' and ')}: this folder is not trusted. `
    + "A person has to run 'claude' once in the project folder and accept the trust dialog");
}

// A hint must never break doctor, and its errors could quote the person's Claude Code config.
try { main(); } catch {}
