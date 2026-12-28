// Page counters read from an extension's own API (D125), in the built panel with fixture data:
//   NODE_PATH=<folder with playwright or playwright-core> [CHROMIUM_EXECUTABLE_PATH=…] [SCREENSHOTS=<folder>] node tests/page-counter-browser.cjs
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = (() => { try { return require('playwright'); } catch { return require('playwright-core'); } })();

const dist = path.resolve(__dirname, '../template/framework/panel/dist');
const PANEL = 'http://panel.localhost';
const page_ = (ext, id, name, extra = {}) => ({id, name, url: `/extensions/${ext}/panel/${id}.html`, ...extra});
const extension = (id, pages) => ({id, src: 'fixture', version: 'v1', apps: [], secrets: [], mcpServers: [], workflows: [], skills: [], pages});
const EXTENSIONS = [
  extension('alpha', [page_('alpha', 'inbox', 'Inbox', {counter: {url: '/api/ext/alpha/state', field: 'pending', attention: true}, visible: {url: '/api/ext/alpha/state', field: 'ready'}})]),
  extension('beta', [page_('beta', 'quiet', 'Quiet', {counter: {url: '/api/ext/beta/state', field: 'pending'}})]),
];

async function open(browser, {width = 1440, height = 900} = {}) {
  const context = await browser.newContext({viewport: {width, height}, reducedMotion: 'reduce'});
  const state = {alpha: {pending: 3, ready: true}, beta: {pending: 2}, reads: 0, hold: null, errors: []};
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => state.errors.push(error.message));
  const config = {
    'project.json': {name: 'Fixture', slug: 'fixture', env: 'dev', urls: {dagu: 'http://dagu.localhost', omb: 'http://omb.localhost'}},
    'apps.json': [], 'extensions.json': EXTENSIONS, 'skills.json': [], 'bot-versioning.json': {bots: []},
  };
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== PANEL) return route.abort();
    if (url.pathname === '/api/panel-access') return route.fulfill({status: 204});
    const ext = /^\/api\/ext\/(alpha|beta)\/state$/.exec(url.pathname)?.[1];
    if (ext) {
      const body = state[ext];
      if (ext === 'beta') { state.reads++; await state.hold; }
      return body ? route.fulfill({json: body}) : route.fulfill({status: 502});
    }
    if (url.pathname.startsWith('/api/')) return route.fulfill({status: 503, json: {}});
    if (url.pathname === '/config/team.yaml') return route.fulfill({body: 'bots: []\n'});
    if (url.pathname.startsWith('/config/')) {
      const data = config[url.pathname.slice('/config/'.length)];
      return data ? route.fulfill({json: data}) : route.fulfill({status: 404});
    }
    // A page of an extension asks for its counter again the way the SDK's refreshBadges() does.
    if (url.pathname.startsWith('/extensions/')) return route.fulfill({contentType: 'text/html',
      body: `<!doctype html><script type="module">import {refreshBadges} from "/assets/extension-sdk.js"; window.recount = refreshBadges;</script><h1>page</h1>`});
    return route.fulfill({path: path.join(dist, url.pathname === '/' ? 'index.html' : url.pathname)});
  });
  await page.goto(`${PANEL}/?lang=en#/extensions/beta/quiet`);
  const entry = name => page.locator('nav:visible a', {has: page.getByText(name, {exact: true})}).first();
  return {page, state, context, entry, notice: page.locator('.attention-pill'),
    recount: () => page.frame({url: /\/beta\/panel\//}).evaluate(() => window.recount())};
}
const until = async (what, check) => {
  for (let i = 0; i < 100; i++) { if (await check()) return; await new Promise(r => setTimeout(r, 50)); }
  assert.fail(what);
};
const has = (entry, n) => until(`counter ${n}`, async () => (await entry.locator('.nav-count, .badge').allInnerTexts()).join() === n);

(async () => {
  const browser = await chromium.launch({headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH});
  try {
    {
      const {page, state, context, entry, notice, recount} = await open(browser);
      await has(entry('Inbox'), '3');
      await has(entry('Quiet'), '2');
      assert.deepEqual((await notice.allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim()), ['! Inbox: 3'], 'only the page that asks for attention');
      assert.match(await notice.getAttribute('href'), /#\/extensions\/alpha\/inbox$/);
      if (process.env.SCREENSHOTS) await page.screenshot({path: path.join(process.env.SCREENSHOTS, 'counter.png')});

      // A page asks again while a read is under way: the late, older answer is not the last word.
      await page.frameLocator('iframe.extension-frame').getByRole('heading').waitFor();
      await until('the SDK loaded', () => page.frame({url: /\/beta\/panel\//}).evaluate(() => !!window.recount));
      let release; state.hold = new Promise(done => { release = done; });
      const before = state.reads;
      await recount();
      await until('a read under way', () => state.reads > before);
      state.alpha = {pending: 0, ready: true}; state.beta = {pending: 7};
      await recount();
      state.hold = null; release();
      await has(entry('Quiet'), '7');
      await has(entry('Inbox'), '');
      assert.equal(await notice.count(), 0, 'zero shows nothing');

      state.alpha = {pending: 4, ready: false};
      state.beta = null;
      await recount();
      await until('hidden page', async () => await entry('Inbox').count() === 0);
      assert.equal(await notice.count(), 0, 'a page out of the menus gives no notice');
      await has(entry('Quiet'), '');
      assert.deepEqual(state.errors, []);
      await context.close();
    }
    {
      const {context, entry, notice} = await open(browser, {width: 390, height: 844});
      await has(entry('Inbox'), '3');
      assert.equal(await notice.isVisible(), false, 'no room for the notice on a phone: the bottom menu has the count');
      await context.close();
    }
    console.log('page counter: passed');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
