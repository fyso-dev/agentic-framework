// D109: the panel side of "Que lo arregle <engine>" (panel/src/lib/setupFix.ts).
const {test} = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../template/framework/panel/src/lib/setupFix.ts');
const engine = (id, ok) => ({id, label: id, kind: 'subscription', ok, models: []});

test('the fix is offered only for the project engine when it is signed in', async () => {
  const {fixEngine} = await load();
  assert.equal(fixEngine({engine: 'claude'}, [engine('claude', true), engine('codex', true)]).id, 'claude');
  assert.equal(fixEngine({engine: 'codex'}, [engine('claude', true), engine('codex', false)]), null, 'not signed in');
  assert.equal(fixEngine({engine: 'pi'}, [engine('claude', true)]), null, 'not checked');
  assert.equal(fixEngine({engine: null}, [engine('claude', true)]), null, 'older project');
  assert.equal(fixEngine({engine: 'claudeApi'}, [engine('claudeApi', true)]), null, 'no headless CLI');
  assert.equal(fixEngine(undefined, undefined), null);
});

test('the run parameters carry the step and a base64 JSON context', async () => {
  const {fixParams} = await load();
  const params = fixParams({id: 'ext:langfuse', title: 'Conectar Langfuse', detail: 'Falló ✗', check: 'x'.repeat(9000)}, 'codex');
  assert.equal(params.STEP, 'ext:langfuse');
  assert.equal(params.ENGINE, 'codex');
  const context = JSON.parse(Buffer.from(params.CONTEXT_B64, 'base64').toString('utf8'));
  assert.equal(context.title, 'Conectar Langfuse');
  assert.equal(context.detail, 'Falló ✗');
  assert.equal(context.check.length, 8001, 'the check output is capped');
});

test('log lines drop blanks and keep the last ones', async () => {
  const {logLines} = await load();
  assert.deepEqual(logLines('a\n\n b \r\nc\n'), ['a', ' b ', 'c']);
  assert.deepEqual(logLines('1\n2\n3', 2), ['2', '3']);
});

test('both languages have the fix copy, and the workflows the panel names exist', () => {
  const fs = require('node:fs'), path = require('node:path');
  const locale = lang => JSON.parse(fs.readFileSync(path.join(__dirname, `../template/framework/panel/src/locales/${lang}.json`), 'utf8')).setup.fix;
  assert.deepEqual(Object.keys(locale('es')).sort(), Object.keys(locale('en')).sort());
  for (const key of ['start', 'running', 'cancel', 'publish', 'open', 'copy', 'reason_no-gh', 'reason_unauthenticated']) assert.ok(locale('es')[key], key);
  const types = fs.readFileSync(path.join(__dirname, '../template/framework/panel/src/api/types.ts'), 'utf8');
  for (const [dag, file] of [['fyso-setup-fix', 'setup-fix.yaml'], ['fyso-setup-fix-publish', 'setup-fix-publish.yaml']]) {
    assert.match(types, new RegExp(`"${dag}"`));
    const link = path.join(__dirname, `../template/project/workflows/${dag}.yaml`);
    assert.equal(fs.readlinkSync(link), `../../framework/workflows/${file}`);
    assert.match(fs.readFileSync(link, 'utf8'), new RegExp(`^name: ${dag}\\n`));
  }
});
