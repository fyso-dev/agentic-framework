const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { portable } = require('../template/framework/scripts/portable-state.cjs');

const real = os.userInfo().homedir;

test('the real account home is normalized when HOME is confined', () => {
  const root = `${real}/Fyso/demo`;
  const confined = `${root}/.data/confine/home`;
  const out = portable(`see ${real}/Fyso/portal and ${confined}/x and ${root}/state`, root, confined);
  assert.equal(out, 'see ${HOME}/Fyso/portal and ${FYSO_ROOT}/.data/confine/home/x and ${FYSO_ROOT}/state');
});

test('a root inside the home becomes FYSO_ROOT, not HOME', () => {
  const root = `${real}/proj`;
  assert.equal(portable(`${root}/a ${real}/b`, root, real), '${FYSO_ROOT}/a ${HOME}/b');
});

test('empty or undefined values do not corrupt the text', () => {
  assert.equal(portable('plain text', undefined, undefined), 'plain text');
  assert.equal(portable('plain text', '', ''), 'plain text');
});

test('residual host paths of other accounts and temp dirs get stable markers', () => {
  const { PATTERN } = require('../template/framework/scripts/check-paths.cjs');
  // Split so this file passes check-paths itself.
  const U = '/' + 'Users', H = '/' + 'home', P = '/' + 'private', V = '/' + 'var/folders';
  const log = [
    `opened ${U}/otro/Fyso/demo/state/x.md`,
    `ran in ${H}/otro/proj/`,
    `wrote ${P}/tmp/fyso-123/out.json`,
    `cache ${V}/ab/cd1234_xyz/T/fyso/run.log`,
    `brew ${'/' + 'opt/homebrew'}/bin/node`,
    `win C:\\Users\\otro\\Fyso\\demo`,
    `mixed C:\\Users\\otro/Fyso/demo/run.log`,
    `spaced "C:\\Users\\Jane Doe/Fyso/demo/run.log"`,
    `spaced-win 'C:\\Users\\Jane Doe\\Fyso\\demo'`,
    `free C:\\Users\\Jane Doe/Fyso/demo/run.log`,
    `bare C:\\Users\\otro done`,
    'md `C:\\Users\\Jane Doe` then `/api/status`',
    'link [p](C:\\Users\\Jane Doe) and (/api/status)',
    `nested ${H}/build${H}/app/data`,
    'copied C:\\Users\\Sam and opened /api/status',
    'copied C:\\Users\\Sam and opened \\\\srv\\share',
    'copied C:\\Users\\Sam and edited docs/PLAN.md',
    '(C:\\Users\\Sam and edited docs/PLAN.md)',
    '[C:\\Users\\Sam and edited docs\\PLAN.md]',
    '(C:\\Users\\otro\\Fyso)',
    '"C:\\Users\\Sam and edited docs/PLAN.md"',
    '"C:\\Users\\Sam and edited docs\\PLAN.md"',
    '(C:\\Users\\Sam was removed after migration.)',
    '"C:\\Users\\Sam was removed after migration."',
    '"C:\\Users\\Jane Doe"',
    '"C:\\Users\\Sam was removed after migration"',
  ].join('\n');
  const out = portable(log, '/nowhere/root', '/nowhere/home', { residual: true });
  assert.doesNotMatch(out, new RegExp(PATTERN));
  assert.equal(out, [
    'opened ${HOME}/Fyso/demo/state/x.md',
    'ran in ${HOME}/proj/',
    'wrote ${TMPDIR}/fyso-123/out.json',
    'cache ${TMPDIR}/fyso/run.log',
    'brew ${HOMEBREW_PREFIX}/bin/node',
    'win ${HOME}\\Fyso\\demo',
    'mixed ${HOME}/Fyso/demo/run.log',
    // Any suffix after a spaced name is ambiguous with prose: the name stops at the first space.
    'spaced "${HOME} Doe/Fyso/demo/run.log"',
    "spaced-win '${HOME} Doe\\Fyso\\demo'",
    // Undelimited, the name stops at the first space: the rest of the text is kept as is.
    'free ${HOME} Doe/Fyso/demo/run.log',
    'bare ${HOME} done',
    // Quoted or bracketed, the name still stops at the first space: a later path is never joined.
    'md `${HOME} Doe` then `/api/status`',
    'link [p](${HOME} Doe) and (/api/status)',
    'nested ${HOME}${HOME}/data',
    // Prose before a later path is never taken as a spaced profile name.
    'copied ${HOME} and opened /api/status',
    'copied ${HOME} and opened \\\\srv\\share',
    'copied ${HOME} and edited docs/PLAN.md',
    // Brackets around prose: the name stops at the first space and the prose survives.
    '(${HOME} and edited docs/PLAN.md)',
    '[${HOME} and edited docs\\PLAN.md]',
    '(${HOME}\\Fyso)',
    // Any suffix or a sentence inside quotes or brackets is ambiguous: the prose survives.
    '"${HOME} and edited docs/PLAN.md"',
    '"${HOME} and edited docs\\PLAN.md"',
    '(${HOME} was removed after migration.)',
    '"${HOME} was removed after migration."',
    // No delimiter proves where a spaced name ends, so even a whole quoted sentence survives.
    '"${HOME} Doe"',
    '"${HOME} was removed after migration"',
  ].join('\n'));
});

test('residual markers stay off unless requested (team.yaml values are applied on restore)', () => {
  const brew = '/' + 'opt/homebrew/var/bot-project';
  assert.equal(portable(`cwd: ${brew}`, '/nowhere/root', '/nowhere/home'), `cwd: ${brew}`);
});

test('known root and home still win over the residual markers', () => {
  const root = '/' + 'Users/otro/Fyso/demo';
  assert.equal(portable(`${root}/state ${'/' + 'Users/otro'}/notes`, root, '/' + 'Users/otro', { residual: true }), '${FYSO_ROOT}/state ${HOME}/notes');
});

test('the CLI never follows a symlink out of the copy into live data', () => {
  const fs = require('node:fs'), path = require('node:path'), { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-portable-'));
  try {
    const live = path.join(dir, 'live/memory/log'), copy = path.join(dir, 'copy/memory');
    fs.mkdirSync(live, { recursive: true });
    fs.mkdirSync(copy, { recursive: true });
    const original = 'opened ' + '/' + 'Users/otro/x\n';
    fs.writeFileSync(path.join(live, 'day.md'), original);
    fs.writeFileSync(path.join(dir, 'live/memory/top.md'), original);
    fs.symlinkSync(live, path.join(copy, 'log'), 'dir');
    fs.symlinkSync(path.join(dir, 'live/memory/top.md'), path.join(copy, 'top.md'));
    fs.writeFileSync(path.join(copy, 'own.md'), original);
    execFileSync(process.execPath, [require.resolve('../template/framework/scripts/portable-state.cjs'), path.join(dir, 'copy'), '--residual']);
    assert.equal(fs.readFileSync(path.join(live, 'day.md'), 'utf8'), original);
    assert.equal(fs.readFileSync(path.join(dir, 'live/memory/top.md'), 'utf8'), original);
    assert.equal(fs.readFileSync(path.join(copy, 'own.md'), 'utf8'), 'opened ${HOME}/x\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
