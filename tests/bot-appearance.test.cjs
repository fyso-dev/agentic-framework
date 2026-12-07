const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { capture, restore, scopeAppearance } = require('../template/framework/scripts/bot-appearance.cjs');

const example = { id: 'publisher-id', name: 'Desk', section: 'Support', color: 'red',
  mascotBody: 'drop', mascotExpression: 'curious', avatarUrl: 'https://example.test/a.png', pinned: true };

test('snapshot keeps portable mascot choices and excludes native identity and avatar URLs', () => {
  assert.deepEqual(capture([example]), [{
    name: 'Desk', section: 'Support', color: 'red', mascotBody: 'drop', mascotExpression: 'curious',
  }]);
});

test('organization setup does not ship department appearances or stale general aliases', () => {
  const input = capture([example, { name: 'Global', color: 'green' }, { name: 'Old Desk', color: 'green' }]);
  const scoped = JSON.parse(scopeAppearance(Buffer.from(JSON.stringify(input)), new Set(['old desk'])));
  assert.deepEqual(scoped.map(bot => bot.name), ['Global']);
});

test('restore patches only the exact name and department in the receiving roster', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-bot-look-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const file = path.join(temp, 'appearance.json');
  fs.writeFileSync(file, JSON.stringify(capture([example])));
  const target = { ...example, id: 'member-id', color: 'blue', mascotBody: 'circle', mascotExpression: null };
  const calls = [];
  const request = async (url, init) => {
    calls.push([url, init.method]);
    if (!init.method) return { ok: true, json: async () => ({ bots: [
      { ...target, id: 'different', section: 'Sales' }, { ...target },
    ] }) };
    assert.equal(url, 'http://127.0.0.1:19844/api/bots/member-id');
    const patch = JSON.parse(init.body);
    assert.deepEqual(patch, { color: 'red', mascotBody: 'drop', mascotExpression: 'curious' });
    Object.assign(target, patch);
    return { ok: true };
  };
  await restore(file, { port: '19844', request });
  await restore(file, { port: '19844', request });
  assert.equal(calls.filter(([, method]) => method === 'PATCH').length, 1);
  await restore(path.join(temp, 'old-snapshot.json'), {
    port: '19844', request: async () => assert.fail('old snapshots must not call the API'),
  });
});
