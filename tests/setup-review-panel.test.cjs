const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const source = join(__dirname, '../template/framework/panel/src');
const load = () => import('../template/framework/panel/src/lib/setupReview.ts');

test('Setup features only the unique, currently available native chief and keeps its appearance', async () => {
  const { runtimeChief } = await load();
  const defaultBot = { id: 'default', name: 'Default', defaultBot: true };
  const chief = { id: 'native-chief', name: 'Coordinator', chiefOfStaff: true, mascotBody: 'robot', color: 'violet' };
  assert.equal(runtimeChief({ status: 'ok', data: [defaultBot, chief] }), chief);
  assert.equal(runtimeChief({ status: 'ok', data: [defaultBot] }), undefined);
  assert.equal(runtimeChief({ status: 'error', data: [chief] }), undefined);
  assert.equal(runtimeChief({ status: 'ok', data: [chief, { ...chief, id: 'other' }] }), undefined);
  assert.equal(runtimeChief({ status: 'ok', data: [{ ...chief, id: '' }] }), undefined);
});

test('Setup summaries preserve the actual check time and mixed engine outcome', async () => {
  const { reviewOutcome } = await load();
  const checkedAt = '2026-12-12T15:30:00Z';
  const check = { checkedAt, engines: [{ ok: true }, { ok: false }] };
  assert.deepEqual(reviewOutcome(check), { checkedAt: Date.parse(checkedAt), enginesReady: 1, enginesTotal: 2 });
  assert.equal(reviewOutcome({ ...check, checkedAt: 'invalid' }), undefined);
  assert.equal(reviewOutcome(), undefined);
});

test('Setup uses the existing authorized check and app routes before and after readiness', () => {
  const setup = readFileSync(join(source, 'screens/Setup.tsx'), 'utf8');
  const card = setup.slice(setup.indexOf('function EnvironmentReview'), setup.indexOf('export function Setup'));
  assert.match(card, /<ActionButton action=\{s\.check\}[\s\S]*onRun=\{\(\) => void s\.check\.start\(\)\}/);
  assert.match(card, /canOpen\("app:omb"\)/);
  assert.match(card, /href\.app\("omb"\)/);
  assert.match(card, /s\.steps\.bots/);
  assert.match(card, /<Avatar key=\{chief\.id\} name=\{chief\.name\} omb=\{omb\} appearance=\{chief\}/);
  assert.equal(setup.match(/<EnvironmentReview /g)?.length, 2);

  const review = (lang) => JSON.parse(readFileSync(join(source, 'locales', `${lang}.json`), 'utf8')).setup.review;
  assert.deepEqual(Object.keys(review('en')).sort(), Object.keys(review('es')).sort());
});
