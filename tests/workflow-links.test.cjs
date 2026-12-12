// Dagu reads only project/workflows: every framework workflow needs its fyso-* entry there.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');

const framework = path.join(__dirname, '../template/framework/workflows');
const project = path.join(__dirname, '../template/project/workflows');

test('every framework workflow has a project/workflows/fyso-* link Dagu can schedule', () => {
  const names = fs.readdirSync(framework).filter(f => /\.ya?ml(\.jinja)?$/.test(f)).map(f => f.replace(/\.jinja$/, ''));
  assert.ok(names.includes('accounts-watch.yaml'));
  for (const name of names) {
    const entry = path.join(project, `fyso-${name}`);
    let stat;
    try { stat = fs.lstatSync(entry); } catch { assert.fail(`missing template/project/workflows/fyso-${name}`); }
    if (stat.isSymbolicLink()) assert.equal(fs.readlinkSync(entry), `../../framework/workflows/${name}`, `fyso-${name}`);
    else assert.ok(stat.isFile(), `fyso-${name} must be a link or a file`);
  }
});
