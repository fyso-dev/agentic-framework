// Drive the real panel sign-in in one engine and record every request of the chain.
// Usage: node repro.mjs <firefox|chromium> <variant: fresh|stale> <label>
// Env: PANEL (panel URL), USER_NAME, PASS_FILE, ACCESS_LOG (Caddy JSON access log), OUT (dir)
import { firefox, chromium } from 'playwright-core';
import fs from 'node:fs';
import crypto from 'node:crypto';

const [engineName, variant = 'fresh', label = 'run'] = process.argv.slice(2);
const engine = { firefox, chromium }[engineName];
const panel = process.env.PANEL;
const out = process.env.OUT;
const password = fs.readFileSync(process.env.PASS_FILE, 'utf8').trim();
const logStart = fs.existsSync(process.env.ACCESS_LOG) ? fs.statSync(process.env.ACCESS_LOG).size : 0;

const browser = await engine.launch({ headless: true });
const context = await browser.newContext();
if (variant === 'stale') {
  // A profile cookie left by an earlier environment at the same address.
  await context.addCookies([{ name: 'fyso_biz_profile', value: crypto.randomBytes(24).toString('base64url'),
    url: panel, httpOnly: true, sameSite: 'Lax' }]);
}
const page = await context.newPage();
const rows = [];
page.on('response', async (response) => {
  const request = response.request();
  if (request.resourceType() !== 'document' && request.resourceType() !== 'fetch' && request.resourceType() !== 'xhr') return;
  const h = await request.allHeaders().catch(() => ({}));
  const cookieNames = (h.cookie || '').split(/;\s*/).filter(Boolean).map(c => c.split('=')[0]);
  rows.push({ t: Date.now(), type: request.resourceType(), method: request.method(), url: request.url(), status: response.status(),
    origin: h.origin ?? '', site: h['sec-fetch-site'] ?? '', mode: h['sec-fetch-mode'] ?? '', dest: h['sec-fetch-dest'] ?? '',
    cookies: cookieNames.join(','), location: response.headers().location ?? '' });
});

await page.goto(panel, { waitUntil: 'networkidle' });
const loginUrl = page.url();
await page.locator('input[name="username"], input#username, input[autocomplete="username"]').first().fill(process.env.USER_NAME || 'admin');
await page.locator('input[type="password"]').first().fill(password);
await Promise.all([
  page.waitForURL(u => !u.host.startsWith('auth.'), { timeout: 20000 }).catch(() => {}),
  page.locator('button[type="submit"]').first().click(),
]);
await page.waitForLoadState('networkidle').catch(() => {});
await page.waitForTimeout(1500);
const finalUrl = page.url();
const body = (await page.locator('body').innerText().catch(() => '')).trim().slice(0, 160).replace(/\s+/g, ' ');
const mainStatus = rows.filter(r => r.type === 'document' && r.url.split('#')[0] === finalUrl.split('#')[0]).at(-1)?.status ?? null;
await page.screenshot({ path: `${out}/${label}.png` }).catch(() => {});
let reload = null, click = null;
if (process.env.RELOAD) {
  const r = await page.reload({ waitUntil: 'load' });
  reload = { status: r?.status(), body: (await page.locator('body').innerText()).trim().slice(0, 60).replace(/\s+/g, ' ') };
}
if (process.env.CLICK && mainStatus === 200 || process.env.CLICK && reload?.status === 200) {
  // The page's only action: a same-origin form POST to the login, which answers 303 to Biz.
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/api/ext/biz/profile/login'), { timeout: 15000 }),
    page.locator('button[type="submit"]').click({ noWaitAfter: true }),
  ]);
  const h = await response.request().allHeaders();
  click = { status: response.status(), origin: h.origin ?? '', location: (response.headers().location || '').replace(/\?.*/, '?…') };
}
await browser.close();

// Gateway's own view of the same requests (headers as Caddy received them; Cookie values arrive REDACTED).
const log = fs.existsSync(process.env.ACCESS_LOG) ? fs.readFileSync(process.env.ACCESS_LOG, 'utf8').slice(logStart) : '';
const gateway = log.split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(e => {
  const h = e.request.headers;
  return (h['Sec-Fetch-Mode'] || [])[0] !== 'no-cors' && !/\.(js|css|svg|png|ico|woff2?)$/.test(e.request.uri.split('?')[0]);
}).map(e => {
  const h = e.request.headers;
  const g = k => (h[k] || [''])[0];
  return { method: e.request.method, url: `${e.request.host}${e.request.uri}`, status: e.status,
    origin: g('Origin'), site: g('Sec-Fetch-Site'), mode: g('Sec-Fetch-Mode'), dest: g('Sec-Fetch-Dest'),
    cookie: h.Cookie ? 'present' : '', location: (e.resp_headers?.Location || [''])[0] };
});
const result = { engine: engineName, version: browser.version(), variant, loginUrl, finalUrl, mainStatus, body, reload, click, rows, gateway };
fs.writeFileSync(`${out}/${label}.json`, JSON.stringify(result, null, 2));
const table = (list, cols) => list.map(r => '| ' + cols.map(c => String(r[c] ?? '')).join(' | ') + ' |').join('\n');
console.log(`${engineName} ${browser.version()} ${variant}: final ${finalUrl} status ${mainStatus} body "${body.slice(0, 60)}"`);
if (reload) console.log('reload:', JSON.stringify(reload));
if (click) console.log('click:', JSON.stringify(click));
console.log(table(rows, ['method', 'url', 'status', 'origin', 'site', 'mode', 'dest', 'cookies', 'location']));
console.log('-- gateway --');
console.log(table(gateway, ['method', 'url', 'status', 'origin', 'site', 'mode', 'dest', 'cookie', 'location']));
process.exit(mainStatus === 200 ? 0 : 1);
