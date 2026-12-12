// Chat and primary extension pages have one permission-gated navigation home.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '../template/framework/panel/src');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('agent chat is the primary conversation action in desktop and mobile menus', () => {
  const layout = read('components/Layout.tsx');
  const agents = read('components/AgentNav.tsx');
  assert.match(layout, /props\.agents && <AgentMenuList/);
  assert.match(layout, /visible\("app:omb"\).*AgentNavSection/s);
  assert.doesNotMatch(layout, /top\.openOmb|top\.ombShort/);
  assert.match(agents, /href=\{href\.app\("omb"\)\}/);
  assert.match(agents, /href=\{href\.agent\(bot\.id\)\}/);
  assert.match(agents, /route\.name === "app" && route\.id === "omb"/);
  assert.match(read('screens/AgentFrame.tsx'), /href\.app|id === "omb"/);
});

test('reserved app IDs never enter pins or the secondary app launcher', async () => {
  const { reservedAppIds, withoutReservedApps } = await import('../template/framework/panel/src/lib/reserved-nav.ts');
  const ext = { id: 'biz', apps: ['biz-console'], pages: [{ id: 'overview' }] };
  const ids = reservedAppIds([ext]);
  assert.deepEqual([...ids].sort(), ['biz-console', 'omb']);
  assert.deepEqual(withoutReservedApps([{ id: 'omb' }, { id: 'biz-console' }, { id: 'calendar' }], [ext]), [{ id: 'calendar' }]);
  const pins = read('lib/pins.tsx');
  assert.match(pins, /!reserved\.has\(app\.id\)/);
  assert.match(pins, /pinnable: \(id\) => usable\.has\(id\)/);
  const apps = read('screens/Apps.tsx');
  assert.match(apps, /withoutReservedApps\(/);
});

test('Biz overview reserves the extension primary slot and remains capability-gated', async () => {
  const { isPrimaryExtensionPage } = await import('../template/framework/panel/src/lib/reserved-nav.ts');
  assert.equal(isPrimaryExtensionPage('biz', 'overview'), true);
  assert.equal(isPrimaryExtensionPage('biz', 'settings'), false);
  assert.equal(isPrimaryExtensionPage('other', 'overview'), false);
  const layout = read('components/Layout.tsx');
  assert.match(layout, /isPrimaryExtensionPage\(ext\.id,page\.id\) \|\|/);
  assert.match(layout, /page\.topbar && !isPrimaryExtensionPage\(ext\.id, page\.id\)/);
  assert.match(layout, /\.filter\(\(\{ id \}\) => visible\(id\)\)/);
  assert.match(read('App.tsx'), /if \(!visible\(routePage\(route\)\)\)/);
});

test('Biz cannot be removed through panel controls while its overview capabilities remain declared', () => {
  const apps = read('screens/Apps.tsx');
  assert.match(apps, /if \(isPrimaryExtension\(id\)\) return;/);
  assert.match(apps, /const removable = !isPrimaryExtension\(ext\.id\)/);
  assert.match(apps, /removable && !confirming/);
  assert.match(apps, /<ExtensionSetup ext=\{ext\} onSaved=\{reload\} \/>/);
  assert.match(apps, /ext\.workflows\.map/);
  assert.match(apps, /ext\.mcpServers\.length/);
});

test('English and Spanish have matching agent menu keys', () => {
  const en = JSON.parse(read('locales/en.json')).agents;
  const es = JSON.parse(read('locales/es.json')).agents;
  const keys = (value, prefix = '') => Object.entries(value).flatMap(([key, child]) =>
    child && typeof child === 'object' ? keys(child, `${prefix}${key}.`) : [`${prefix}${key}`]);
  assert.deepEqual(keys(es).sort(), keys(en).sort());
  assert.equal(en.chatHome, 'Agent chat');
  assert.equal(es.chatHome, 'Chat de agentes');
});
