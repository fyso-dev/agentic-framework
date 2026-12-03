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
