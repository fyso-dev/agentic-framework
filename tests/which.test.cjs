// which.cjs finds commands on PATH without starting a process, so it works inside the
// sandbox where a spawn stops at the first PATH folder it may not read (EPERM).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {which, yaml} = require('../template/framework/scripts/which.cjs');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'which-')));
const tool = (dir, name, mode = 0o755) => {
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, name), '#!/bin/sh\n', {mode});
  return path.join(dir, name);
};
const env = (...dirs) => ({PATH: dirs.join(path.delimiter)});

test('finds a command in the first folder that has it', () => {
  const root = tmp(), a = path.join(root, 'a'), b = path.join(root, 'b');
  fs.mkdirSync(a); tool(b, 'cmd');
  const shadow = tool(path.join(root, 'c'), 'cmd');
  assert.equal(which('cmd', env(a, b, path.dirname(shadow))), path.join(b, 'cmd'));
});

test('throws ENOENT when no folder has it', () => {
  const root = tmp();
  assert.throws(() => which('missing', env(root, '', path.join(root, 'gone'))), e => e.code === 'ENOENT' && /missing: not found on PATH/.test(e.message));
  assert.throws(() => which('missing', {}), {code: 'ENOENT'});
});

test('skips a file that is not executable and a folder with the same name', () => {
  const root = tmp();
  tool(path.join(root, 'plain'), 'cmd', 0o644);
  fs.mkdirSync(path.join(root, 'dir/cmd'), {recursive: true});
  const real = tool(path.join(root, 'bin'), 'cmd');
  assert.equal(which('cmd', env(path.join(root, 'plain'), path.join(root, 'dir'), path.join(root, 'bin'))), real);
});

test('returns where a link leads', () => {
  const root = tmp(), real = tool(path.join(root, 'pkg/bin'), 'cmd');
  fs.mkdirSync(path.join(root, 'links'));
  fs.symlinkSync(real, path.join(root, 'links/cmd'));
  fs.symlinkSync(path.join(root, 'pkg/bin'), path.join(root, 'linked-dir'));
  assert.equal(which('cmd', env(path.join(root, 'links'))), real);
  assert.equal(which('cmd', env(path.join(root, 'linked-dir'))), real);
  fs.symlinkSync(path.join(root, 'nowhere'), path.join(root, 'pkg/broken'));
  assert.throws(() => which('broken', env(path.join(root, 'pkg'))), {code: 'ENOENT'});
});

test('skips a folder it may not read and keeps looking', {skip: process.getuid?.() === 0 && 'root reads every folder'}, () => {
  const root = tmp(), locked = path.join(root, 'locked');
  tool(locked, 'cmd');
  const real = tool(path.join(root, 'bin'), 'cmd');
  fs.chmodSync(locked, 0);
  try { assert.equal(which('cmd', env(locked, path.join(root, 'bin'))), real); }
  finally { fs.chmodSync(locked, 0o755); }
});

test('yaml() loads the library that ships beside the yaml command', () => {
  const root = tmp(), pkg = path.join(root, 'yaml-cli');
  fs.mkdirSync(path.join(pkg, 'node_modules/yaml'), {recursive: true});
  fs.writeFileSync(path.join(pkg, 'node_modules/yaml/index.js'), 'module.exports = {from: __filename};');
  tool(path.join(pkg, 'bin'), 'yaml');
  fs.symlinkSync(path.join(pkg, 'bin/yaml'), path.join(root, 'yaml'));
  assert.equal(yaml(env(root)).from, path.join(pkg, 'node_modules/yaml/index.js'));
  assert.throws(() => yaml(env(path.join(root, 'empty'))), {code: 'ENOENT'});
});

test('no framework script starts `which` to find a command', () => {
  const top = path.join(__dirname, '../template');
  const offenders = [];
  const walk = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
      if (/\.(cjs|js|sh)$/.test(entry.name) && /execFileSync\(\s*["']which["']/.test(fs.readFileSync(full, 'utf8'))) offenders.push(path.relative(top, full));
    }
  };
  walk(top);
  assert.deepEqual(offenders, []);
});
