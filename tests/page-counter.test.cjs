// Page counters read from an extension's own API (D125): which answers count. The panel side in a
// real browser is tests/page-counter-browser.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');

test('only a whole number from zero up is a counter', async t => {
  const {readCounter} = await import('../template/framework/panel/src/lib/extensionBadges.ts');
  const asked = [];
  let answer;
  t.mock.method(globalThis, 'fetch', async url => { asked.push(url); return answer(); });
  const read = body => { answer = () => Response.json(body); return readCounter({url: '/api/ext/alpha/state', field: 'pending'}); };
  assert.deepEqual(await read({pending: 3, other: 9}), {count: 3, warn: false});
  assert.deepEqual(await read({pending: 0}), {count: 0, warn: false});
  for (const pending of [-1, 1.5, '3', true, null, [3], 1e300, undefined]) assert.equal(await read({pending}), undefined, String(pending));
  for (const body of [null, 3, [], 'x']) assert.equal(await read(body), undefined);
  answer = () => Response.json({pending: 3}, {status: 403});
  assert.equal(await readCounter({url: '/api/ext/alpha/state', field: 'pending'}), undefined);
  assert.deepEqual([...new Set(asked)], ['/api/ext/alpha/state']);
});
