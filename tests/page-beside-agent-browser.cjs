// Extension pages beside an agent's conversation (D124), in the built panel with fixture data:
//   NODE_PATH=<folder with playwright or playwright-core> [CHROMIUM_EXECUTABLE_PATH=…] [SCREENSHOTS=<folder>] node tests/page-beside-agent-browser.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = (() => { try { return require('playwright'); } catch { return require('playwright-core'); } })();

const dist = path.resolve(__dirname, '../template/framework/panel/dist');
const PANEL = 'http://panel.localhost', OMB = 'http://omb.localhost';
const page_ = (ext, id, name, extra = {}) => ({id, name: name.es, name_i18n: name, url: `/extensions/${ext}/panel/${id}.html`, ...extra});
const extension = (id, pages) => ({id, src: 'fixture', version: 'v1', apps: [], secrets: [], mcpServers: [], workflows: [], skills: [], pages});
const NOTES = page_('alpha', 'notes', {es: 'Notas', en: 'Notes'}, {beside: 'agent', visible: {url: '/api/ext/alpha/status', field: 'ready'}});
const TASKS = page_('beta', 'tasks', {es: 'Tareas', en: 'Tasks'}, {beside: 'agent'});
const PLAIN = page_('beta', 'plain', {es: 'Aparte', en: 'Plain'});

async function open(browser, {width = 1440, height = 900, lang = 'en', extensions, ready = true, capabilities = null}) {
  const context = await browser.newContext({viewport: {width, height}, reducedMotion: 'reduce'});
  const state = {ready, chatLoads: 0, errors: []};
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => state.errors.push(error.message));
  const config = {
    'project.json': {name: 'Fixture', slug: 'fixture', env: 'dev', urls: {dagu: 'http://dagu.localhost', omb: OMB}},
    'apps.json': [{id: 'omb', name: 'Chat', url: OMB, icon: 'chat', group: 'framework', enabled: true, embed: true}],
    'extensions.json': extensions, 'skills.json': [], 'bot-versioning.json': {bots: []},
  };
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === OMB) {
      if (url.pathname === '/_fyso/open-agent.html' && route.request().isNavigationRequest()) state.chatLoads++;
      return route.fulfill({contentType: 'text/html', body: '<!doctype html><textarea aria-label="Message"></textarea>'});
    }
    if (url.origin !== PANEL) return route.abort();
    if (url.pathname === '/api/panel-access') return capabilities ? route.fulfill({json: {capabilities}}) : route.fulfill({status: 204});
    if (url.pathname === '/api/omb/bots') return route.fulfill({json: {bots: [{id: 'ana', name: 'Ana', color: 'blue'}, {id: 'leo', name: 'Leo', color: 'green'}]}});
    if (url.pathname === '/api/ext/alpha/status') return route.fulfill({json: {ready: state.ready}});
    if (url.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {}});
    if (url.pathname === '/config/team.yaml') return route.fulfill({body: 'bots: []\n'});
    if (url.pathname.startsWith('/config/')) {
      const data = config[url.pathname.slice('/config/'.length)];
      return data ? route.fulfill({json: data}) : route.fulfill({status: 404});
    }
    if (url.pathname.startsWith('/extensions/')) return route.fulfill({contentType: 'text/html', body: `<!doctype html><h1>${path.basename(url.pathname, '.html')} ${url.searchParams.get('lang')}</h1>`});
    return route.fulfill({path: path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname)});
  });
  await page.goto(`${PANEL}/?lang=${lang}#/agents/ana`);
  await page.locator('iframe.agent-frame').waitFor({state: 'attached'});
  return {page, state, context, button: name => page.locator('.agent-head').getByRole('button', {name, exact: true}),
    column: name => page.getByRole('complementary', {name, exact: true})};
}
const shot = (page, name) => process.env.SCREENSHOTS ? page.screenshot({path: path.join(process.env.SCREENSHOTS, `${name}.png`)}) : undefined;

(async () => {
  const browser = await chromium.launch({headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH});
  try {
    const both = [extension('alpha', [NOTES]), extension('beta', [TASKS, PLAIN])];

    // Wide: open by default, one at a time, remembered, and the chat never reloads.
    {
      const {page, state, context, button, column} = await open(browser, {extensions: both});
      await column('Tasks').waitFor();
      await button('Notes').waitFor();
      assert.equal(await button('Tasks').getAttribute('aria-expanded'), 'true', 'a page that appears later does not replace the open one');
      await button('Notes').click();
      await column('Notes').waitFor();
      await page.frameLocator('iframe[title="Notes"]').getByRole('heading', {name: 'notes en'}).waitFor();
      const draft = page.frameLocator('iframe.agent-frame').getByLabel('Message');
      await draft.fill('half a message');
      assert.equal(await button('Notes').getAttribute('aria-expanded'), 'true');
      assert.equal(await button('Tasks').getAttribute('aria-expanded'), 'false');
      assert.equal(await button('Plain').count(), 0, 'a page without beside has no button');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const chat = await page.locator('iframe.agent-frame').boundingBox(), side = await column('Notes').boundingBox();
      assert.ok(side.x >= chat.x + chat.width && Math.abs(side.height - chat.height) < 2, 'a column of the same height beside the chat');
      await shot(page, 'wide-open');
      await button('Tasks').click();
      await column('Tasks').waitFor();
      assert.equal(await column('Notes').count(), 0, 'at most one page is open');
      await button('Tasks').click();
      await column('Tasks').waitFor({state: 'detached'});
      assert.equal(await column('Notes').count(), 0, 'closing one page does not open another');
      assert.equal(await draft.inputValue(), 'half a message');
      // The edge of the column brings back the last page and collapses it, giving the chat its room.
      const edge = label => page.locator('.agent-split').getByRole('button', {name: label, exact: true});
      const width = async () => (await page.locator('iframe.agent-frame').boundingBox()).width, wide = await width();
      await edge('Show Tasks beside the conversation').click();
      await column('Tasks').waitFor();
      assert.ok(await width() < wide - 300);
      await shot(page, 'wide-edge');
      await edge('Hide Tasks').click();
      await column('Tasks').waitFor({state: 'detached'});
      assert.equal(await width(), wide);
      assert.equal(await draft.inputValue(), 'half a message');
      assert.equal(state.chatLoads, 1, 'the chat did not reload');
      await shot(page, 'wide-closed');
      for (const name of ['Notes', 'Tasks', 'Plain']) await page.getByRole('navigation').getByRole('link', {name, exact: true}).first().waitFor();
      await page.reload();
      await button('Notes').waitFor();
      assert.equal(await page.getByRole('complementary', {name: /Notes|Tasks/}).count(), 0, 'closed is remembered');
      await button('Tasks').click();
      await page.reload();
      await column('Tasks').waitFor();
      assert.equal(await button('Notes').getAttribute('aria-expanded'), 'false', 'the open page is remembered');
      assert.deepEqual(state.errors, []);
      await context.close();
    }

    // Narrow: closed by default; open covers the chat, which keeps its state.
    {
      const {page, state, context, button, column} = await open(browser, {width: 390, height: 844, lang: 'es', extensions: both});
      await button('Notas').waitFor();
      assert.equal(await column('Notas').count(), 0);
      const draft = page.frameLocator('iframe.agent-frame').getByLabel('Message');
      await draft.fill('a medias');
      await button('Notas').click();
      await column('Notas').waitFor();
      assert.equal(await page.locator('iframe.agent-frame').isVisible(), false);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const box = await column('Notas').boundingBox();
      assert.ok(box.y < 400 && box.height > 300, 'the page is on screen, not below the chat');
      assert.equal(await page.locator('.agent-beside-edge').isVisible(), false, 'the header button is the only control on a narrow screen');
      await shot(page, 'narrow-open');
      await button('Notas').click();
      assert.equal(await page.locator('iframe.agent-frame').isVisible(), true);
      assert.equal(await draft.inputValue(), 'a medias');
      assert.equal(state.chatLoads, 1);
      await context.close();
    }

    // A page its extension hides has neither a column nor a button; it closes when it stops applying.
    {
      const {page, state, context, button, column} = await open(browser, {extensions: [extension('alpha', [NOTES])], ready: false});
      await page.locator('.agent-head').getByRole('link').waitFor();
      await page.waitForTimeout(300);
      assert.equal(await button('Notes').count() + await column('Notes').count(), 0);
      state.ready = true;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await column('Notes').waitFor();
      state.ready = false;
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await column('Notes').waitFor({state: 'detached'});
      assert.equal(await button('Notes').count(), 0);
      assert.equal(state.chatLoads, 1);
      await context.close();
    }

    // The person's page permissions apply as in the menus.
    {
      const {context, button, column} = await open(browser, {extensions: both, capabilities: ['app:panel', 'app:omb', 'page:extension:beta']});
      await column('Tasks').waitFor();
      assert.equal(await button('Notes').count(), 0);
      await context.close();
    }
    console.log('page beside agent: passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
