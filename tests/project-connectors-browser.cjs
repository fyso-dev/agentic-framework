// Use a disposable Biz project with local gateway authentication and explicit web credentials.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

async function main(env) {
  assert.equal(env.FYSO_TEST_CONNECTORS, '1');
  assert.match(env.FYSO_WEB_DOMAIN, /^(?:[a-z0-9-]+\.)*localhost$/);
  assert.match(env.FYSO_HTTP_PORT, /^\d+$/);
  const host = 'http://panel.' + env.FYSO_WEB_DOMAIN + ':';
  const gateway = host + env.FYSO_HTTP_PORT;
  const {FYSO_TEST_WEB_USER:user, FYSO_TEST_WEB_PASSWORD:password, ...browserEnv} = env;
  assert.ok(user && password);
  const browser = await chromium.launch({headless:true, env:browserEnv, channel:env.FYSO_TEST_CHROME_CHANNEL});
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(gateway + '/');
    assert.ok(['panel','auth'].some(app => new URL(page.url()).origin ===
      'http://' + app + '.' + env.FYSO_WEB_DOMAIN + ':' + env.FYSO_HTTP_PORT));
    await page.locator('input:not([type=password]):visible').first().fill(user);
    await page.locator('input[type=password]').fill(password);
    await page.locator('input[type=password]').press('Enter');
    await page.waitForURL(gateway + '/**');
    const panel = env.FYSO_TEST_VITE === '1' ? host + '5173' : gateway;
    await page.goto(panel + '/?lang=es#/');
    // An iframe load event also fires for a blank page with a missing SDK.
    for (const [route, file, control] of [
      ['overview', 'index', '[role="tablist"] button'],
      ['identity', 'identity', 'button'],
    ]) {
      await page.locator(`a[href="#/extensions/biz/${route}"]:visible`).first().click();
      const frame = page.frameLocator(`iframe[src^="/extensions/biz/panel/${file}.html"]`);
      await frame.locator('#root main h1').first().waitFor();
      await frame.locator('#root main ' + control).first().waitFor();
      console.log(route, 'rendered');
    }
    await page.goto(panel + '/?lang=es#/connectors');
    await page.locator('.connector-advanced summary').first().click();
    for (const [name, tool] of [['fyso','fyso_status'], ['fyso-biz','contexto']]) {
      const card = page.locator('#connector-mcp-' + name);
      await card.waitFor();
      assert.equal(await card.count(), 1);
      assert.deepEqual(await card.locator('button').allTextContents(), ['Probar conexión']);
      await card.getByRole('button', {name:'Probar conexión'}).click();
      await card.getByText(tool, {exact:true}).waitFor();
      assert.equal(await card.locator('.pill').innerText(), 'Habilitado');
      console.log(name, await card.locator('.connector-tool-list li').count());
    }
  } finally {
    await browser.close();
  }
}
main(process.env).catch(error => {
  console.error('Project connector check failed', error.name, error.stack?.split('\n').find(line => line.includes('project-connectors-browser.cjs')));
  process.exitCode = 1;
});
