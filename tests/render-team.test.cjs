const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const script = path.join(__dirname, '../template/framework/scripts/render-team.cjs');
const home = os.userInfo().homedir;

function render(yamlText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-team-'));
  try {
    const file = path.join(dir, 'team.yaml');
    fs.writeFileSync(file, yamlText);
    const out = execFileSync(process.execPath, [script, file], { cwd: dir, encoding: 'utf8', env: { ...process.env, FYSO_ROOT: '/srv/proj' } });
    return JSON.parse(out).bots;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a ${HOME} cwd written by the bot export renders as an absolute path', () => {
  const [bot] = render('version: 1\nbots:\n  - name: Doc\n    cwd: ${HOME}/work/room\n');
  assert.equal(bot.cwd, `${home}/work/room`);
  assert.ok(path.isAbsolute(bot.cwd));
});

test('${HOME} in a soul file reference resolves; in other text it stays literal', () => {
  const [bot] = render('version: 1\nbots:\n  - name: Doc\n    soul:\n      file: ${HOME}/souls/doc.md\n    description: never write ${HOME} or ${FYSO_ROOT} paths\n');
  assert.equal(bot.soul.file, `${home}/souls/doc.md`);
  assert.equal(bot.description, 'never write ${HOME} or ${FYSO_ROOT} paths');
});

test('${FYSO_ROOT} cwd still renders from the environment', () => {
  const [bot] = render('version: 1\nbots:\n  - name: Builder\n    cwd: ${FYSO_ROOT}\n');
  assert.equal(bot.cwd, '/srv/proj');
});
