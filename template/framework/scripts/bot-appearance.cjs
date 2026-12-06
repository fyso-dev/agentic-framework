// OpenMausBot's team export omits the built-in mascot appearance.
const fs = require('node:fs');
const path = require('node:path');

const appearanceFile = 'appearance.json';
const fields = ['color', 'mascotBody', 'mascotExpression'];
const token = value => typeof value === 'string' && /^[a-z0-9_-]{1,80}$/i.test(value);
const identity = bot => JSON.stringify([bot.section || '', bot.name]);

function appearanceOf(bot) {
  return Object.fromEntries(fields.flatMap(field => {
    const value = bot[field];
    if (token(value)) return [[field, value]];
    return field === 'mascotExpression' ? [[field, null]] : [];
  }));
}

function capture(bots) {
  return bots.filter(bot => typeof bot.name === 'string' && token(bot.color))
    .map(bot => ({ name: bot.name, section: bot.section || '', ...appearanceOf(bot) }))
    .sort((a, b) => identity(a) < identity(b) ? -1 : identity(a) > identity(b) ? 1 : 0);
}

function scopeAppearance(content, departmentBots) {
  const entries = JSON.parse(content);
  if (!Array.isArray(entries)) throw Error('Invalid bot appearance snapshot');
  return Buffer.from(JSON.stringify(entries.filter(bot => bot.section === '' &&
    typeof bot.name === 'string' && !departmentBots.has(bot.name.trim().toLowerCase())), null, 2) + '\n');
}

function teamAppearance(team) {
  return (team.bots ?? []).flatMap(bot => bot.appearance === undefined ? [] :
    [{ ...validateAppearance(bot.appearance), name: bot.name, section: bot.team || '' }]);
}

function validateAppearance(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !token(value.color) ||
    Object.keys(value).some(key => !fields.includes(key) || (!token(value[key]) &&
      !(key === 'mascotExpression' && value[key] === null)))) throw Error('Invalid bot appearance');
  return appearanceOf(value);
}

async function nativeRoster(port, request = fetch) {
  const response = await request(nativeUrl(port, '?messages=0'), { redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error('OpenMausBot roster unavailable');
  return (await response.json()).bots;
}

function nativeUrl(port, route) {
  if (!/^\d{1,5}$/.test(port || '') || Number(port) < 1 || Number(port) > 65535) {
    throw Error('An explicit OpenMausBot project port is required');
  }
  return `http://127.0.0.1:${port}/api/bots${route}`;
}

async function restore(file, options) {
  if (fs.existsSync(file)) await applyAppearance(JSON.parse(fs.readFileSync(file, 'utf8')), options);
}

function appearanceChanges(saved, bots) {
  const changes = [];
  if (!Array.isArray(saved) || saved.some(bot => !bot || typeof bot.name !== 'string' ||
    typeof bot.section !== 'string' || !token(bot.color)) || new Set(saved.map(identity)).size !== saved.length) {
    throw Error('Invalid bot appearance snapshot');
  }
  for (const entry of saved) {
    const matches = bots.filter(bot => identity(bot) === identity(entry));
    if (!matches.length) continue;
    const [bot] = matches;
    if (matches.length !== 1 || !/^[a-z0-9_-]{1,128}$/i.test(bot.id || '')) {
      throw Error('Ambiguous OpenMausBot appearance target');
    }
    const patch = appearanceOf(entry);
    const current = appearanceOf(bot);
    if (Object.entries(patch).some(([key, value]) => current[key] !== value)) changes.push({bot, patch});
  }
  return changes;
}

async function applyAppearance(saved, { port = process.env.FYSO_OMB_PORT, request = fetch } = {}) {
  if (Array.isArray(saved) && !saved.length) return;
  for (const {bot, patch} of appearanceChanges(saved, await nativeRoster(port, request))) {
    const response = await request(nativeUrl(port, `/${encodeURIComponent(bot.id)}`), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
      redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw Error('OpenMausBot could not restore bot appearance');
  }
}

const parseTeam = file => require('./which.cjs').yaml().parse(fs.readFileSync(file, 'utf8').replaceAll('${FYSO_ROOT}', '__FYSO_PATH_ROOT__'));

module.exports = { appearanceFile, appearanceOf, capture, restore, scopeAppearance, validateAppearance, nativeRoster,
  applyAppearance, appearanceChanges, teamAppearance, parseTeam };
if (require.main === module) {
  const main = async () => process.argv[2] === 'team'
    ? applyAppearance(teamAppearance(parseTeam(process.argv[3])))
    : restore(path.join(process.argv[2] || 'state/bots', appearanceFile));
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
