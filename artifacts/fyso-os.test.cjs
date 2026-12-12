const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const { chromium } = require(require.resolve('playwright', { paths: [path.join(root, 'installer/desktop')] }));
const artifact = pathToFileURL(path.join(__dirname, 'fyso-os.html')).href;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const validStatuses = ['resting', 'available', 'working', 'collaborating', 'waiting', 'blocked'];

async function main() {
  const browser = await chromium.launch({ executablePath });
  try {
    const context = await browser.newContext({
      viewport: { width: 1250, height: 900 },
      deviceScaleFactor: 0.65,
      serviceWorkers: 'block',
    });
    const externalRequests = new Set();
    const pageErrors = [];
    const isEmbedded = url => url === artifact || /^(data|blob):/.test(url);
    context.on('request', request => {
      if (!isEmbedded(request.url())) externalRequests.add(request.url());
    });
    await context.route('**/*', route => {
      const url = route.request().url();
      if (isEmbedded(url)) return route.continue();
      externalRequests.add(url);
      return route.abort();
    });
    await context.routeWebSocket(/.*/, socket => {
      externalRequests.add(socket.url());
      return socket.close();
    });
    const page = await context.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.clock.install();
    await page.goto(artifact);
    await page.evaluate(() => document.fonts.ready);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.clock.runFor(200);

    const action = name => page.locator(`[data-action="${name}"]`);
    const click = name => action(name).first().click({ timeout: 1800 });
    const nodes = page.locator('#agents .node');
    const mausBot = nodes.filter({ has: page.getByText('MausBot', { exact: true }) });
    const recent = page.locator('#recent');
    const phase = () => page.locator('#screen').getAttribute('data-phase');
    const recentText = () => recent.evaluateAll(elements =>
      elements.map(element => element.textContent.replace(/\s+/g, ' ').trim()).join('\n'));
    const tick = ms => page.clock.runFor(ms);

    async function expectStatus(expected, step) {
      const statuses = await nodes.evaluateAll(elements => elements.map(node => node.dataset.status));
      assert.equal(statuses.length, 5, `${step}: expected five agent nodes`);
      assert(statuses.every(status => validStatuses.includes(status)),
        `${step}: invalid agent status in ${JSON.stringify(statuses)}`);
      assert.equal(await mausBot.getAttribute('data-status'), expected, `${step}: MausBot status`);
    }

    async function expectNoDecision(step) {
      assert.equal(await action('approve').first().isVisible(), false, `${step}: approve is visible`);
      assert.equal(await action('decline').first().isVisible(), false, `${step}: decline is visible`);
    }

    async function expectNoOverflow(step) {
      const layout = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        root: document.documentElement.scrollWidth,
        body: document.body.scrollWidth,
      }));
      assert(Math.max(layout.root, layout.body) <= layout.viewport,
        `${step}: horizontal overflow at mobile width (${JSON.stringify(layout)})`);
    }

    async function reset() {
      await page.locator('#reset').click({ timeout: 1800 });
      assert.equal(await phase(), 'idle', 'reset returns to the mode picker');
      await expectStatus('resting', 'reset');
      await expectNoDecision('reset');
      assert.equal(await action('review').first().isVisible(), false, 'reset hides the review action');
    }

    async function startLocal() {
      await click('mode0');
      await tick(14000);
      assert.equal(await phase(), 'done', 'local installation finishes');
      await expectStatus('available', 'local installation complete');
    }

    async function reachDecision() {
      await click('review');
      await expectStatus('working', 'review starts immediately');
      await expectNoDecision('review starts');
      await tick(1500);
      await expectStatus('collaborating', 'review at 1.5 seconds');
      await expectNoDecision('review at 1.5 seconds');
      await click('n2');
      const status = page.locator('dialog [data-agent-status="2"]');
      assert.equal(await status.innerText(), 'Colaborando');
      await tick(1500);
      assert.equal(await status.innerText(), 'Espera tu decisión', 'open profile follows the handoff');
      await click('close');
      await expectStatus('collaborating', 'MausBot delegates to Run Operator');
      const operator = nodes.filter({ has: page.getByText('Run Operator', { exact: true }) });
      assert.equal(await operator.getAttribute('data-status'), 'waiting');
      assert(await action('approve').first().isVisible(), 'review offers approval');
      assert(await action('decline').first().isVisible(), 'review offers decline');
    }

    await expectStatus('resting', 'initial mode picker');
    await click('mode0');
    await tick(1000);
    assert.equal(await phase(), 'run', 'local install is still running after one second');
    const agentNames = await nodes.locator('strong').allTextContents();
    const template = require('node:fs').readFileSync(path.join(root, 'template/project/bots/team.yaml.jinja'), 'utf8');
    assert.deepEqual(agentNames, Array.from(template.matchAll(/^  - name: (.+)$/gm), match => match[1]));
    for (const [index, name] of agentNames.entries()) {
      await click(`n${index}`);
      const profile = page.locator('dialog[open]');
      assert(await profile.isVisible(), `${name}: profile opens during installation`);
      assert.equal((await profile.locator('h2').innerText()).trim(), name);
      assert(await profile.locator('.example').isVisible(), `${name}: example is visible`);
      await click(`q${index}`);
      assert(await profile.locator('.answer').isVisible(), `${name}: example answer opens`);
      assert.equal(await phase(), 'run', `${name}: example works while installation is running`);
      await click('close');
    }
    await tick(13000);
    assert.equal(await phase(), 'done', 'local installation finishes by 14 seconds');
    await expectStatus('available', 'local installation complete');
    const emptyRecent = await recentText();

    await page.setViewportSize({ width: 375, height: 810 });
    await reachDecision();
    await expectNoOverflow('review awaiting a decision');
    await click('approve');
    await tick(5000);
    await expectStatus('available', 'approved review finishes within five seconds');
    await expectNoDecision('approved review finished');
    assert(await recent.isVisible(), 'approved review shows recent results');
    const result = await recentText();
    assert(result && result !== emptyRecent, 'approved review adds a visible result');
    await expectNoOverflow('approved review result');

    await reset();
    await expectNoOverflow('mode picker');
    await startLocal();
    assert.equal(await recentText(), emptyRecent, 'reset clears the approved result');

    await reachDecision();
    await click('decline');
    await tick(5000);
    await expectNoDecision('declined review');
    assert.equal(await recentText(), emptyRecent, 'declined review adds no result');

    await click('review');
    await expectStatus('working', 'review before reset');
    await reset();
    await tick(14000);
    assert.equal(await phase(), 'idle', 'pending review timers leave the reset picker idle');
    await expectStatus('resting', 'reset after pending timers');
    await expectNoDecision('reset after pending timers');
    await startLocal();
    assert.equal(await recentText(), emptyRecent, 'reset prevents a stale result in the next local session');

    await reachDecision();
    await click('approve');
    await reset();
    await tick(14000);
    assert.equal(await phase(), 'idle', 'approval completion leaves the reset picker idle');
    await expectStatus('resting', 'reset after approval');
    await expectNoDecision('reset after approval');
    await startLocal();
    assert.equal(await recentText(), emptyRecent, 'reset cancels the approved review completion');

    await reset();
    await page.locator('#scenario').selectOption('engine');
    await click('mode0');
    await tick(14000);
    assert.equal(await phase(), 'fail', 'engine scenario offers a local fallback');
    await expectStatus('blocked', 'missing engine session');
    await click('more');
    await click('noai');
    await tick(14000);
    assert.equal(await phase(), 'done', 'local install finishes without AI');
    assert.equal(await action('review').count(), 0, 'local without AI has no review action');
    await click('enable');
    assert(await action('review').isVisible(), 'explicit engine connection restores review');

    await reset();
    await page.locator('#scenario').selectOption('denied');
    await click('mode1');
    await click('auth');
    await tick(14000);
    assert.equal(await page.locator('#summary').getAttribute('data-running'), 'true',
      'local environment remains ready after Biz denial');
    await expectStatus('available', 'Biz denied');
    assert.equal(await page.locator('#agents .node[data-status="blocked"]').count(), 0,
      'Biz denial is separate from agent readiness');
    const blockedConnection = page.locator(
      '[data-status="blocked"]:not(#agents *), #screen[data-phase="fail"] .state-missing',
    ).filter({ visible: true });
    assert(await blockedConnection.count(), 'Biz denial shows a separate blocked connection');
    await expectNoOverflow('denied Biz connection');

    await click('fix');
    await tick(14000);
    assert.equal(await phase(), 'done', 'fix restores the Biz connection');
    assert.equal(await page.locator('#summary').getAttribute('data-running'), 'true',
      'local environment stays ready after the Biz fix');
    assert.equal(await blockedConnection.count(), 0, 'the blocked connection clears after the fix');
    assert.equal(await page.evaluate(() => biz()), true, 'the recovered environment is connected to Biz');
    assert.equal(await page.evaluate(() => historyLog.filter(step => step === 's5').length), 1,
      'Biz recovery never creates a duplicate local environment');
    await expectNoOverflow('recovered Biz connection');
    await reachDecision();
    await click('approve');
    await tick(5000);
    await click('detail');
    assert.match(await page.locator('dialog').innerText(), /Ventas/);
    await expectNoOverflow('Biz recovery report');
    await click('close');

    assert.deepEqual([...externalRequests], [], 'the standalone artifact attempts no external requests');
    assert.deepEqual(pageErrors, [], 'the standalone artifact has no uncaught page errors');
    console.log('PASS: standalone review journey');
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
