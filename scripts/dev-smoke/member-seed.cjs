// Seed a fresh member instance before its first native team apply.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const baseBots = new Set(['Workflow Architect', 'Run Operator', 'Builder', 'Bot Architect']);

function memberSeed(source, yaml) {
  const marker = '__FYSO_ROOT_MARKER__';
  const team = yaml.parseDocument(source.replaceAll('${FYSO_ROOT}', marker));
  assert.equal(team.errors.length, 0, 'Invalid native team file');
  const bots = team.get('bots');
  assert.ok(yaml.isSeq(bots), 'Missing native bot list');
  const names = bots.items.map(bot => bot.get('name'));
  assert.equal(names.filter(name => name === 'MausBot').length, 1, 'Expected one MausBot');
  assert.ok(names.every(name => name === 'MausBot' || baseBots.has(name)), 'Expected a fresh framework roster');
  bots.items = bots.items.filter(bot => bot.get('name') === 'MausBot');
  return team.toString().replaceAll(marker, '${FYSO_ROOT}');
}

if (require.main === module) {
  assert.equal(path.basename(process.cwd()), 'smoke-member');
  assert.ok(!fs.existsSync('.data/omb'), 'Member OMB already exists; the seed is only for new instances');
  const file = 'project/bots/team.yaml';
  const { yaml } = require(path.resolve('framework/scripts/which.cjs'));
  const source = fs.readFileSync(file, 'utf8');
  const seed = memberSeed(source, yaml());
  fs.writeFileSync(file, seed);
}

module.exports = { memberSeed };
