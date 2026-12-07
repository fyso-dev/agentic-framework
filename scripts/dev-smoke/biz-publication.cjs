const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {createRequire} = require('node:module');
const {setTimeout: delay} = require('node:timers/promises');

const tenant = 'smoke-sebastian-skalo-1b454';
const configDir = path.resolve('.data/dev-smoke');
const stateDir = path.join(configDir, 'sessions');
const extensionPage = '/?lang=en#/extensions/biz/overview';
const statusPath = '/api/ext/biz/profile/setup/status';

function localPanel(value) {
  const url = new URL(value);
  assert.match(url.hostname, /^panel\.[a-z0-9-]+\.localhost$/);
  assert.equal(url.protocol, 'http:');
  assert.ok(url.port && url.href === url.origin + '/', 'Use the exact local panel origin');
  return url.origin;
}

function privateSession(name) {
  const file = path.join(stateDir, name + '.json');
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && !(stat.mode & 0o077), 'Browser session must be a private file');
  return file;
}

function verifyProject(actor) {
  const origin = localPanel(actor.panel);
  const binding = fs.readFileSync(path.join(actor.project, '.copier-answers.ext-biz.yml'), 'utf8');
  assert.ok(/^biz_access_organization: ['"]?smoke-sebastian-skalo-1b454['"]?\s*$/m.test(binding), 'Project must be bound to the smoke tenant');
  assert.ok(/^biz_url: ['"]?https:\/\/fyso\.biz['"]?\s*$/m.test(binding), 'Project must use the published Biz origin');
  const generated = JSON.parse(fs.readFileSync(path.join(actor.project, '.data/panel/project.json'), 'utf8'));
  assert.equal(localPanel(generated.urls.panel), origin, 'Panel does not match the configured smoke project');
  return origin;
}

function preparePublication(publisher) {
  assert.equal(fs.realpathSync(publisher.project), process.cwd(), 'Run the publication workflow in the publisher project');
  verifyProject(publisher);
  const file = 'project/distribution.yaml';
  try {
    fs.writeFileSync(file, 'repo: biz\n', {flag: 'wx'});
    console.log('Prepared the publisher to distribute setup through Fyso Biz.');
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert.ok(fs.lstatSync(file).isFile(), 'Publisher distribution must be a regular file');
    const {parse} = require(path.resolve('framework/scripts/extensions.cjs'));
    assert.ok(parse(fs.readFileSync(file, 'utf8'))?.repo?.trim() === 'biz', 'Smoke publisher distribution must use repo: biz');
  }
  const scannerEnv = '.config/mise/conf.d/dev-smoke-gitleaks.toml';
  const scannerConfig = String.raw`# The public smoke organization slug is not an API key.
[env]
GITLEAKS_CONFIG_TOML = '''
[extend]
useDefault = true

[[rules]]
id = "generic-api-key"

[[rules.allowlists]]
condition = "AND"
regexTarget = "line"
paths = ['(?:^|/)\.copier-answers\.ext-biz\.yml$']
regexes = ['(?m)^biz_access_organization:\s+${tenant}\s*$']

[[rules.allowlists]]
condition = "AND"
regexTarget = "line"
paths = ['(?:^|/)\.config/mise/conf\.d/ext-biz\.toml$']
regexes = ['(?m)^FYSO_BIZ_ACCESS_ORGANIZATION\s*=\s*"${tenant}"\s*$']
'''
`;
  fs.mkdirSync(path.dirname(scannerEnv), {recursive: true});
  try {
    fs.writeFileSync(scannerEnv, scannerConfig, {flag: 'wx'});
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert.ok(fs.lstatSync(scannerEnv).isFile() && fs.readFileSync(scannerEnv, 'utf8') === scannerConfig,
      'Unexpected smoke scanner configuration. Review it before publishing.');
  }
}

async function open(browser, actor, root) {
  const origin = verifyProject(actor);
  const context = await browser.newContext({
    storageState: privateSession(root),
    locale: 'en-US',
  });
  const page = await context.newPage();
  await page.goto(origin + extensionPage);
  assert.equal(new URL(page.url()).origin, origin, 'Sign in to this fixture before the run');
  const frame = page.frameLocator('iframe[title="Fyso Biz"], iframe[src*="extensions/biz"]');
  return {page, frame, origin};
}

async function read(actor, endpoint) {
  const response = await actor.page.request.get(actor.origin + endpoint, {maxRedirects: 0});
  assert.equal(response.status(), 200, endpoint + ' must return HTTP 200');
  return response.json();
}

async function departments(actor, expected) {
  const access = await read(actor, '/api/panel-access');
  assert.equal(access.admin, false, 'The member must have no organization-wide admin access');
  assert.deepEqual(access.departments?.map(department => department.name), [expected], 'Unexpected Biz department membership');
  return access.departments[0];
}

async function retryPublicationPreview(request, pause = delay) {
  for (let retries = 0; ; retries++) {
    const preview = await request();
    if (!preview.error) return preview;
    if (preview.error !== 'busy' || retries === 6) {
      const code = /^[a-z_]+$/.test(preview.error) ? preview.error : 'unexpected_response';
      throw Error('Biz publication preview failed: ' + code);
    }
    await pause(5_000);
  }
}

async function setup(publisher, member, expect) {
  const before = await read(publisher, statusPath);
  assert.equal(before.admin, true, 'Publisher must be a Biz admin');
  assert.equal(before.connected, true, 'Apply the current setup to the publisher before running');
  await departments(member, 'Soporte');
  const base = before.bizVersion ?? before.offered?.version ?? before.version;
  assert.ok(base == null || /^v\d+$/.test(base), 'Expected a version reported by Biz');
  const next = 'v' + (Number(base?.slice(1) ?? 0) + 1);
  await publisher.frame.getByRole('tab', {name: /setup/i}).click();
  const previewButton = publisher.frame.getByRole('button', {name: /^(?:publish to fyso biz|publicar en fyso biz)$|preview what will be sent|vista previa del envío|see what will be published|ver qué se publicará|publish this project.s setup|publicar el setup/i});
  const endpoint = publisher.origin + '/api/ext/biz/profile/setup/publish-preview';
  await retryPublicationPreview(async () => {
    const [response] = await Promise.all([
      publisher.page.waitForResponse(result => result.url() === endpoint && result.request().method() === 'POST', {timeout: 120_000}),
      previewButton.click(),
    ]);
    const result = await response.json().catch(() => ({error: 'unexpected_response'}));
    return !response.ok() && !result.error ? {error: 'unexpected_response'} : result;
  });
  const preview = publisher.frame.getByRole('group', {name: /publication preview|vista previa de publicación|what will be published|qué se va a publicar/i});
  await expect(preview).toContainText(new RegExp('\\b' + next + '\\b'), {timeout: 120_000});
  await preview.getByRole('button', {name: /confirm publication|confirmar (?:la )?publicación/i}).click();
  await expect.poll(async () => {
    const current = await read(publisher, statusPath);
    return current.selfPublished;
  }, {timeout: 120_000}).toBe(next);
  console.log('Published setup ' + next + ' to ' + tenant);

  await member.frame.getByRole('tab', {name: /setup/i}).click();
  const current = await read(member, statusPath);
  if (!current.connected) {
    await member.frame.getByRole('button', {name: /connect and review changes|conectar y revisar/i}).click();
    await expect(member.frame.getByRole('group', {name: /what will change|qué va a cambiar/i})).toBeVisible();
    await member.frame.getByRole('button', {name: /apply the setup|aplicar el setup/i}).click();
  }
  await expect.poll(async () => (await read(member, statusPath)).version, {timeout: 960_000}).toBe(next);
  console.log('Member applied setup ' + next);
}

async function roster(actor) {
  const data = await read(actor, '/api/omb/bots');
  assert.ok(Array.isArray(data.bots), 'Expected the live OpenMausBot roster');
  return data.bots.map(bot => bot.name);
}

async function team(publisher, member, config, expect) {
  await departments(member, 'Soporte');
  assert.equal((await read(publisher, statusPath)).admin, true, 'Publisher must be a Biz admin');
  const before = await roster(member);
  for (const bot of config.bots) assert.ok(!before.includes(bot), 'Smoke bot is already in the member project');
  assert.ok(before.includes(config.localBot), 'Missing the member-owned control bot');
  await publisher.frame.getByRole('tab', {name: /^(teams|equipos)$/i}).click();
  const row = publisher.frame.locator('.biz-sync-row').filter({
    has: publisher.frame.getByText(config.team, {exact: true}),
  });
  await row.getByRole('combobox').selectOption({label: 'Soporte'});
  await row.getByRole('button', {name: /publish to biz|publicar en biz/i}).click();
  await expect(row).toContainText(/published as version 1|publicado como versi[oó]n 1/i, {timeout: 120_000});
  console.log('Published team ' + config.team + ' v1. Waiting for the member sync.');
  await expect.poll(() => roster(member), {timeout: 960_000}).toEqual(expect.arrayContaining(config.bots));
  const support = await departments(member, 'Soporte');
  assert.ok(support.teams.some(team => team.name === config.team), 'Biz must include the smoke team in the member scope');
  console.log('The test bots are present in the live member roster.');
}

async function withdrawal(member, config, expect) {
  const sales = await departments(member, 'Ventas');
  assert.ok(!sales.teams.some(team => team.name === config.team), 'The smoke team must be outside the member scope');
  await expect.poll(async () => {
    const live = await roster(member);
    return {remaining: config.bots.filter(bot => live.includes(bot)), localPresent: live.includes(config.localBot)};
  }, {timeout: 960_000}).toEqual({remaining: [], localPresent: true});
  console.log('The delivered bots are gone and the member-owned bot is still running.');
}

async function main() {
  const stage = process.argv[2];
  assert.ok(['prepare', 'setup', 'team', 'withdrawal'].includes(stage), 'Unknown smoke stage');
  const config = JSON.parse(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8'));
  if (stage === 'prepare' || stage === 'setup') preparePublication(config.publisher);
  if (stage === 'prepare') return;
  assert.ok(!fs.existsSync(path.join(config.publisher.project, '.data/dev-smoke/local-panel.json')),
    'Restart the smoke with published versions before running the publication workflow');
  assert.match(config.team, /^Smoke [\w -]+$/);
  assert.ok(typeof config.localBot === 'string' && config.localBot.length > 0);
  assert.ok(Array.isArray(config.bots) && config.bots.length > 0 && config.bots.every(bot => typeof bot === 'string' && bot.length > 0 && bot !== config.localBot));
  assert.notEqual(localPanel(config.publisher.panel), localPanel(config.member.panel));
  const {chromium, expect} = createRequire(path.join(configDir, 'package.json'))('@playwright/test');
  const browser = await chromium.launch();
  try {
    const member = await open(browser, config.member, 'member');
    if (stage === 'withdrawal') return await withdrawal(member, config, expect);
    const publisher = await open(browser, config.publisher, 'publisher');
    if (stage === 'setup') await setup(publisher, member, expect);
    else await team(publisher, member, config, expect);
  } finally {
    await browser.close();
  }
}

module.exports = {retryPublicationPreview};

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
