const assert = require('node:assert/strict');
const { test } = require('node:test');
const { yaml: loadYaml } = require('../template/framework/scripts/which.cjs');
const { scopeBizTeam, bizSetupIncludes, target } = require('../template/framework/scripts/dist.cjs');

const yaml = loadYaml();
const keep = { name: 'MausBot', chief: true };
const mkt = { name: 'MKT Agent', team: 'MKT' };
const sales = { name: 'Sales Agent', team: 'Sales' };
const room = { name: 'General', members: ['MausBot'] };
const marker = '${FYSO_ROOT}';
const team = (bots, rest = {}) => ({ version: 1, bots, ...rest });

const scenarios = [
  ['empty MKT department', team([], { teams: [{ name: 'MKT' }] }), [], []],
  ['MKT with an agent', team([mkt], { teams: [{ name: 'MKT' }] }), [], ['MKT Agent']],
  ['two scoped departments', team([mkt, sales]), [], ['MKT Agent', 'Sales Agent']],
  ['general agent remains', team([{ name: 'Global' }]), ['Global'], []],
  ['default chief remains', team([keep]), ['MausBot'], []],
  ['global order survives scoped entries', team([{ name: 'First' }, mkt, { name: 'Last' }]), ['First', 'Last'], ['MKT Agent']],
  ['teams key can be empty', team([keep], { teams: [] }), ['MausBot'], []],
  ['team field without a declaration', team([mkt]), [], ['MKT Agent']],
  ['blank team means general', team([{ name: 'Global', team: '' }]), ['Global'], []],
  ['null team means general', team([{ name: 'Global', team: null }]), ['Global'], []],
  ['whitespace team means general', team([{ name: 'Global', team: '  ' }]), ['Global'], []],
  ['department chief is still scoped', team([{ ...mkt, chief: true }]), [], ['MKT Agent']],
  ['department named after a global agent', team([keep], { teams: [{ name: 'MausBot' }] }), ['MausBot'], []],
  ['unicode team and agent', team([{ name: 'Équipe 東京', team: 'Público' }]), [], ['Équipe 東京']],
  ['leading and trailing whitespace in team', team([{ name: 'Named', team: ' MKT ' }]), [], ['Named']],
  ['room scoped even with no members', team([keep], { rooms: [{ name: 'MKT', team: 'MKT' }] }), ['MausBot'], [], []],
  ['room with scoped responder', team([keep, mkt], { rooms: [{ ...room, responder: 'MKT Agent' }] }), ['MausBot'], ['MKT Agent'], []],
  ['room with one scoped member', team([mkt], { rooms: [{ name: 'MKT', members: ['MKT Agent'] }] }), [], ['MKT Agent'], []],
  ['mixed room is removed as a unit', team([keep, mkt], { rooms: [{ ...room, members: ['MausBot', 'MKT Agent'] }] }), ['MausBot'], ['MKT Agent'], []],
  ['global room survives', team([keep, sales], { rooms: [room] }), ['MausBot'], ['Sales Agent'], ['General']],
  ['empty global room survives', team([keep], { rooms: [{ name: 'Empty', members: [] }] }), ['MausBot'], [], ['Empty']],
  ['case-insensitive room member reference', team([keep, mkt], { rooms: [{ ...room, members: [' mkt agent '] }] }), ['MausBot'], ['MKT Agent'], []],
  ['case-insensitive responder reference', team([mkt], { rooms: [{ name: 'MKT', responder: 'mkt agent' }] }), [], ['MKT Agent'], []],
  ['retain unrelated room when another room is scoped', team([keep, sales], { rooms: [room, { ...room, name: 'Sales', team: 'Sales' }] }), ['MausBot'], ['Sales Agent'], ['General']],
  ['quoted flow style department', 'version: 1\nbots: [{name: "MKT Agent", team: "MKT"}]\n', [], ['MKT Agent']],
  ['alias of a scoped agent is scoped too', 'bots: [&bot {name: "MKT Agent", team: MKT}, *bot]\n', [], ['MKT Agent']],
];

for (const [label, input, bots, removed, rooms] of scenarios) {
  test(label, () => {
    const bytes = Buffer.from(typeof input === 'string' ? input : yaml.stringify(input));
    const result = scopeBizTeam(bytes, yaml);
    const output = yaml.parse(result.content.toString());
    assert.deepEqual(output.bots.map(bot => bot.name), bots);
    assert.equal(output.teams, undefined);
    assert.deepEqual([...result.removed], removed);
    if (rooms) assert.deepEqual(output.rooms.map(item => item.name), rooms);
  });
}

for (const [label, input] of [
  ['empty roster with no department keys', 'version: 1\n'],
  ['unchanged declaration preserves comments and quotes', '# source\nbots: [{name: "MausBot", chief: true}]\n'],
  ['global room without members stays byte-identical', 'bots: [{name: MausBot}]\nrooms: [{name: General}]\n'],
]) {
  test(label, () => {
    const bytes = Buffer.from(input);
    assert.deepEqual(scopeBizTeam(bytes, yaml), { content: bytes, removed: new Set(), departments: new Map() });
  });
}

test('surviving comments survive scoping', () => {
  const input = Buffer.from('bots:\n  # Keep this explanation\n  - name: Global\n  - name: Scoped\n    team: MKT\n');
  assert.match(scopeBizTeam(input, yaml).content.toString(), /# Keep this explanation/);
});

test('unquoted project-root token survives inside a flow-map soul', () => {
  const input = Buffer.from('bots:\n  - name: Global\n    soul: { file: ' + marker + '/chief.md }\n  - { name: Scoped, team: MKT }\n');
  assert.ok(scopeBizTeam(input, yaml).content.includes(marker + '/chief.md'));
});

test('project-root token survives in defaults', () => {
  const input = Buffer.from('defaults: {cwd: ' + marker + '}\nbots: [{name: Scoped, team: MKT}]\n');
  assert.ok(scopeBizTeam(input, yaml).content.includes(marker));
});

for (const [label, input, error] of [
  ['scalar root rejected', 'value\n', /invalid Biz setup team file/],
  ['malformed document rejected', 'bots: [\n', /invalid Biz setup team file/],
  ['duplicate mapping keys rejected', 'bots: []\nbots: []\n', /invalid Biz setup team file/],
  ['non-sequence bots rejected', 'bots: {name: Wrong}\n', /team list: bots/],
  ['non-sequence rooms rejected', 'bots: []\nrooms: Wrong\n', /team list: rooms/],
  ['bot without identity rejected', 'bots: [{team: MKT}]\n', /invalid bot/],
  ['removing an alias anchor fails closed', 'teams: [&team {name: MKT}]\nmetadata: *team\nbots: [{name: Global}]\n', /team aliases/],
]) test(label, () => assert.throws(() => scopeBizTeam(Buffer.from(input), yaml), error));

test('a stale native export cannot reintroduce a scoped bot as general', () => {
  const input = Buffer.from(yaml.stringify(team([{ name: 'MKT Agent' }, keep], { rooms: [{ name: 'MKT', members: ['MKT Agent'] }] })));
  const output = yaml.parse(scopeBizTeam(input, yaml, new Set(['mkt agent'])).content.toString());
  assert.deepEqual(output.bots, [keep]);
  assert.deepEqual(output.rooms, []);
});

for (const [label, file, expected] of [
  ['department ownership index stays local', 'project/biz-teams.json', false],
  ['managed bots ownership index stays local', 'project/bots/managed.json', false],
  ['legacy Biz package provenance stays local', 'project/bots/biz/mkt/source.json', false],
  ['legacy Biz package skills stay local', 'project/bots/biz/mkt/skills/review/SKILL.md', false],
  ['revision-keyed team skills stay local', 'project/bots/teams/mkt/123/skill/SKILL.md', false],
  ['department bot memory is excluded', 'state/memory/MKT Agent/MEMORY.md', false],
  ['department memory lookup follows native name casing', 'state/memory/mkt agent/memory/fact.md', false],
  ['a global agent memory is preserved', 'state/memory/MausBot/MEMORY.md', true],
  ['similar global bot name avoids prefix matching', 'state/memory/MKT Agent Tools/MEMORY.md', true],
  ['organization book stays publishable', 'project/wiki/index.md', true],
  ['extension team catalog remains an opt-in extension asset', 'extensions/example/teams/demo.yaml', true],
  ['native team snapshot still ships for organization-wide bots', 'state/bots/team.yaml', true],
]) {
  test(label, () => {
    const dest = target(file);
    assert.ok(dest, 'the normal Git distribution would include this file');
    assert.equal(bizSetupIncludes(file, dest, new Set(['mkt agent'])), expected);
  });
}

test('organization chief keeps only its global manage references', () => {
  const input = Buffer.from(yaml.stringify(team([{ ...keep, manages: ['Global', 'mkt agent'] }, { name: 'Global' }, mkt])));
  const output = yaml.parse(scopeBizTeam(input, yaml).content.toString());
  assert.deepEqual(output.bots[0].manages, ['Global']);
});

test('a marker-like literal in kept metadata is not rewritten', () => {
  const input = Buffer.from(yaml.stringify(team([{ ...keep, description: '__FYSO_PATH_ROOT__' }, mkt])));
  const output = yaml.parse(scopeBizTeam(input, yaml).content.toString());
  assert.equal(output.bots[0].description, '__FYSO_PATH_ROOT__');
});

test('YAML merge fields cannot mask a department assignment', () => {
  const input = Buffer.from('defaults: &scoped {team: MKT}\nbots: [{name: Hidden, <<: *scoped}]\n');
  assert.throws(() => scopeBizTeam(input, yaml), /YAML merge keys/);
});

test('legacy member migration retains local team state and drops inherited ownership', t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-legacy-scope-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const remote = path.join(root, '.data/dist/biz-source');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  function write(cwd, file, content) {
    const destination = path.join(cwd, file);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  }
  function commit(cwd) {
    git(cwd, 'add', '.');
    git(cwd, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'Fixture');
  }
  fs.mkdirSync(remote, { recursive: true });
  git(root, 'init', '-q');
  git(remote, 'init', '-q');
  const local = 'project/biz-teams.json';
  const inherited = 'project/bots/managed.json';
  const manifest = 'state/dist/manifest.json';
  const sales = '{"departments":{"Sales":{"equipoId":"sales","managed":true}}}';
  write(remote, 'template/' + local, '{"departments":{"MKT":{"equipoId":"marketing"}}}');
  write(remote, 'template/' + inherited, '{}');
  commit(remote);
  git(remote, 'tag', 'v1');
  write(root, '.gitignore', '.data/\n');
  write(root, '.copier-answers.dist.yml', '_commit: v1\n_src_path: .data/dist/biz-source\n');
  write(root, local, sales);
  write(root, inherited, '{}');
  write(root, manifest, JSON.stringify({ files: [local, inherited] }));
  commit(root);
  write(root, manifest, JSON.stringify({ files: [] }));
  const dist = require.resolve('../template/framework/scripts/dist.cjs');
  execFileSync(process.execPath, [dist, 'prune', git(root, 'rev-parse', 'HEAD')], { cwd: root });
  assert.equal(fs.readFileSync(path.join(root, local), 'utf8'), sales);
  assert.equal(fs.existsSync(path.join(root, inherited)), false);
});
