const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {randomBytes} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {applyLocalPanel, frameworkFiles, bizFiles} = require('../scripts/dev-smoke/local-panel.cjs');

test('the local panel preview restores the published assets and removes local-only pages', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-local-panel-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const project = path.join(root, 'project');
  const framework = path.join(root, 'framework');
  const biz = path.join(root, 'biz');
  const write = (base, file, text) => {
    const target = path.join(base, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, text);
  };
  fs.mkdirSync(path.join(project, '.data/dev-smoke'), {recursive: true});
  for (const file of frameworkFiles) write(path.join(framework, 'template'), file, 'local framework');
  for (const file of bizFiles) write(biz, file, 'local Biz');
  for (const file of [...frameworkFiles, ...bizFiles]) {
    if (!file.endsWith('/publication.yaml')) write(project, file, 'published');
  }
  applyLocalPanel(project, framework, biz);
  assert.equal(fs.readFileSync(path.join(project, frameworkFiles[0]), 'utf8'), 'local framework');
  assert.equal(fs.readFileSync(path.join(project, 'extensions/biz/pages/publication.yaml'), 'utf8'), 'local Biz');
  applyLocalPanel(project, framework, biz);
  applyLocalPanel(project, null, null);
  assert.equal(fs.readFileSync(path.join(project, frameworkFiles[0]), 'utf8'), 'published');
  assert.ok(!fs.existsSync(path.join(project, 'extensions/biz/pages/publication.yaml')));
  assert.ok(!fs.existsSync(path.join(project, '.data/dev-smoke/local-panel.json')));
});

const script = path.resolve(__dirname, '../scripts/dev-smoke/biz-publication.cjs');
const framework = path.resolve(__dirname, '../template/framework');
const panel = 'http://panel.smoke-admin-48420.localhost:48420';

const smokeTenant = 'smoke-sebastian-skalo-1b454';

function fixture(t, tenant = smokeTenant) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fyso-dev-smoke-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(path.join(root, 'project'));
  fs.mkdirSync(path.join(root, '.data/dev-smoke'), {recursive: true});
  fs.mkdirSync(path.join(root, '.data/panel'));
  fs.symlinkSync(framework, path.join(root, 'framework'), 'junction');
  fs.writeFileSync(path.join(root, '.copier-answers.ext-biz.yml'),
    `biz_access_organization: ${tenant}\nbiz_url: https://fyso.biz\n`);
  fs.writeFileSync(path.join(root, '.data/dev-smoke/config.json'),
    JSON.stringify({publisher: {project: '.', panel}}));
  fs.writeFileSync(path.join(root, '.data/panel/project.json'), JSON.stringify({urls: {panel}}));
  return {
    root,
    distribution: path.join(root, 'project/distribution.yaml'),
    run: () => spawnSync(process.execPath, [script, 'prepare'], {cwd: root, encoding: 'utf8'}),
  };
}

test('publication preflight creates the missing Biz distribution and leaves existing settings intact', t => {
  const {distribution, run} = fixture(t);
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(fs.readFileSync(distribution, 'utf8'), 'repo: biz\n');

  const existing = 'repo: "biz" # approved publisher\nsecrets: []\n';
  fs.writeFileSync(distribution, existing);
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(distribution, 'utf8'), existing);
});

test('the real scanner accepts the two public smoke slug fields and still blocks secrets', {
  skip: !process.env.FYSO_TEST_GITLEAKS,
}, t => {
  const {root, run} = fixture(t);
  const prepared = run();
  assert.equal(prepared.status, 0, prepared.stderr);
  const config = fs.readFileSync(path.join(root, '.config/mise/conf.d/dev-smoke-gitleaks.toml'), 'utf8');
  const embedded = config.split("'''")[1];
  assert.ok(embedded);

  const payload = path.join(root, 'payload');
  const biz = path.join(payload, '.config/mise/conf.d/ext-biz.toml');
  fs.mkdirSync(path.dirname(biz), {recursive: true});
  const publicLine = `FYSO_BIZ_ACCESS_ORGANIZATION = "${smokeTenant}"\n`;
  fs.writeFileSync(biz, '# Generated Biz settings\n' + publicLine + '# End of settings\n');
  fs.writeFileSync(path.join(payload, '.copier-answers.ext-biz.yml'), `# Generated Biz answers\nbiz_access_organization: ${smokeTenant}\n# End of answers\n`);
  const scan = () => spawnSync('gitleaks', ['dir', '--no-banner', '--redact=100', payload], {
    env: {...process.env, GITLEAKS_CONFIG: '', GITLEAKS_CONFIG_TOML: embedded}, encoding: 'utf8',
  });
  const clean = scan();
  assert.equal(clean.status, 0, clean.error?.message ?? clean.stderr);

  fs.writeFileSync(path.join(payload, 'elsewhere.toml'), publicLine);
  assert.equal(scan().status, 1, 'the same line is blocked in an unrelated path');
  fs.unlinkSync(path.join(payload, 'elsewhere.toml'));

  fs.appendFileSync(biz, 'api_key = "ghp_' + randomBytes(18).toString('hex') + '"\n');
  assert.equal(scan().status, 1, 'a token is blocked even in the scoped Biz file');
});

test('publication preflight fails closed on a different tenant or distribution target', t => {
  const wrongTenant = fixture(t, 'different-organization');
  const wrongTenantResult = wrongTenant.run();
  assert.notEqual(wrongTenantResult.status, 0);
  assert.match(wrongTenantResult.stderr, /bound to the smoke tenant/);
  assert.ok(!fs.existsSync(wrongTenant.distribution));

  const {distribution, run} = fixture(t);
  const otherTarget = 'repo: gh:example/other-distribution\n';
  fs.writeFileSync(distribution, otherTarget);
  const result = run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must use repo: biz/);
  assert.equal(fs.readFileSync(distribution, 'utf8'), otherTarget);
});

test('publication retries a busy preview and accepts the first successful preview', async () => {
  const {retryPublicationPreview} = require(script);
  const results = [{error: 'busy'}, {error: 'busy'}, {version: 'v1'}];
  const pauses = [];
  const preview = await retryPublicationPreview(async () => results.shift(), async ms => pauses.push(ms));
  assert.deepEqual(preview, {version: 'v1'});
  assert.equal(pauses.length, 2);
  assert.deepEqual(results, []);
});

test('publication reports other preview errors immediately and bounds busy retries', async () => {
  const {retryPublicationPreview} = require(script);
  await assert.rejects(retryPublicationPreview(async () => ({error: 'publish_failed'}), async () => {
    assert.fail('Only a busy preview is retried');
  }), /publish_failed/);

  let attempts = 0;
  await assert.rejects(retryPublicationPreview(async () => {
    attempts++;
    return {error: 'busy'};
  }, async () => {}), /busy/);
  assert.equal(attempts, 7);
});
