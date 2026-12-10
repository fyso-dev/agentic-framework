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
    `spaced C:\\Users\\Jane Doe/Fyso/demo/run.log`,
    `spaced-win C:\\Users\\Jane Doe\\Fyso\\demo`,
    `bare C:\\Users\\otro done`,
    'md `C:\\Users\\Jane Doe` then `/api/status`',
    'link [p](C:\\Users\\Jane Doe) and (/api/status)',
    `nested ${H}/build${H}/app/data`,
    'copied C:\\Users\\Sam and opened /api/status',
    'copied C:\\Users\\Sam and opened \\\\srv\\share',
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
    'spaced ${HOME}/Fyso/demo/run.log',
    'spaced-win ${HOME}\\Fyso\\demo',
    'bare ${HOME} done',
    // Without a separator the name stops at the space: no log text is ever dropped.
    'md `${HOME} Doe` then `/api/status`',
    'link [p](${HOME} Doe) and (/api/status)',
    'nested ${HOME}${HOME}/data',
    // Prose before a later path is never taken as a spaced profile name.
    'copied ${HOME} and opened /api/status',
    'copied ${HOME} and opened \\\\srv\\share',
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
