import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';

const windows = process.platform === 'win32';
const powershell = windows ? 'powershell.exe' : 'pwsh';
const shell = spawnSync(powershell, ['-NoProfile', '-Command', 'exit 0']);
const launcher = new URL('../../scripts/workbench.ps1', import.meta.url);

test('all documented Windows Workbench commands set a process-scoped execution policy', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const commands = readme.match(/powershell\.exe [^`\n]+workbench\.ps1[^`\n]*/g) ?? [];
  assert.ok(commands.length > 0);
  for (const command of commands) assert.match(command, /-ExecutionPolicy RemoteSigned -File /);
});

test('Workbench reports the Node prerequisite and forwards options and the exit code', { skip: !!shell.error }, t => {
  const root = mkdtempSync(join(tmpdir(), 'fyso-workbench-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scripts = join(root, 'scripts');
  const workbench = join(root, 'workbench');
  mkdirSync(scripts);
  mkdirSync(workbench);
  const script = join(scripts, basename(launcher.pathname));
  copyFileSync(launcher, script);
  writeFileSync(join(workbench, 'launch.ts'), 'console.log(JSON.stringify(process.argv.slice(2))); process.exit(17);');
  const shellPath = spawnSync(powershell, ['-NoProfile','-Command','(Get-Process -Id $PID).Path'], { encoding: 'utf8' }).stdout.trim();
  const args = ['-NoProfile', ...(windows ? ['-ExecutionPolicy', 'RemoteSigned'] : []), '-File', script, '--grep', '@biz'];
  const run = (path: string) => spawnSync(shellPath, args, {
    encoding: 'utf8', env: { ...process.env, PATH: path },
  });
  const missing = run(join(root, 'empty'));
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /pinned Node\.js version.*mise\.toml/i);
  const forwarded = run([dirname(process.execPath), process.env.PATH].join(delimiter));
  assert.equal(forwarded.status, 17, forwarded.stderr);
  assert.deepEqual(JSON.parse(forwarded.stdout.trim()), ['--grep', '@biz']);
});
