// The project's bots as a caller that shows or edits them needs them (D123): each running bot
// with its profile, its instructions as text, whether it can be edited here, and a per-bot
// revision. Read-only; bot-architect.cjs supplies the native export and the running bots.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const managed = require('./managed-bots.cjs');

// The profile fields of a native team entry that make up a bot's revision.
const PROFILE = ['name', 'team', 'title', 'description', 'model', 'soul', 'approval', 'computer', 'cwd', 'tools'];
const key = value => String(value ?? '').trim().toLowerCase();
const list = value => Array.isArray(value) ? value : [];
const isFile = value => Boolean(value) && typeof value === 'object' && typeof value.file === 'string';

// The home `${HOME}` stands for in a team file (render-team.cjs): the account's, never a confined HOME.
const accountHome = () => os.userInfo().homedir || process.env.HOME;

/** A text field of a team file: inline, or `{file}` read relative to `base`. null when unreadable. */
function textOf(value, {root, base, home}) {
  if (typeof value === 'string') return value;
  if (!isFile(value)) return null;
  try { return fs.readFileSync(path.resolve(base, managed.resolveRef(value.file, {root, home})), 'utf8'); }
  catch { return null; }
}

/** The entry of a bot among team file entries: same name, the same team when names repeat. */
function entryOf(entries, name, team) {
  const named = list(entries).filter(entry => key(entry?.name) === key(name));
  return named.find(entry => key(entry.team) === key(team)) ?? (named.length === 1 ? named[0] : null);
}

/** The native export with every `{file}` text inlined, so it can outlive the export folder. */
function inlineExport(team, {root, base, home = accountHome()}) {
  const inline = (entry, field) => isFile(entry?.[field]) ? {...entry, [field]: textOf(entry[field], {root, base, home})} : entry;
  return {teams: list(team?.teams).map(t => inline(t, 'brief')), bots: list(team?.bots).map(b => inline(b, 'soul'))};
}

function revision(declared, native, {root, home}) {
  const profile = Object.fromEntries(PROFILE.filter(field => native[field] !== undefined).map(field => [field, native[field]]));
  const value = {declared: declared ? managed.entryDigest(declared, {root, home}) : null, native: profile};
  return crypto.createHash('sha256').update(JSON.stringify(managed.sorted(value))).digest('hex');
}

/**
 * `live`: the running bots. `native`: the inlined native export. `projectText`: team.yaml.
 * `protectedNames`: framework identities that keep their name.
 */
function roster({root, live, native, projectText, protectedNames, home = accountHome()}) {
  const declared = managed.declaredTeam(projectText), base = path.join(root, 'project/bots');
  const bots = live.map(bot => {
    const team = bot.section || '';
    const entry = entryOf(declared.bots, bot.name, team), exported = entryOf(native.bots, bot.name, team);
    const owner = managed.ownerOfBot(root, bot.name)?.owner;
    let locked = null;
    if (key(bot.name) === 'bot architect') locked = {code: 'bot-architect', reason: 'the Bot Architect cannot change its own profile'};
    else if (owner) locked = {code: 'managed', reason: `managed by ${owner}; change it there`};
    else if (live.filter(other => key(other.name) === key(bot.name)).length !== 1) locked = {code: 'ambiguous', reason: 'another bot has the same name'};
    else if (!exported) locked = {code: 'unavailable', reason: 'OpenMausBot did not export this bot'};
    const fromFile = isFile(entry?.soul);
    return {
      id: bot.id, name: bot.name, title: exported?.title ?? bot.title ?? '', team,
      model: exported?.model || null,
      instructions: (fromFile ? textOf(entry.soul, {root, base, home}) : null) ?? exported?.soul ?? '',
      instructionsFromFile: fromFile,
      declared: Boolean(entry),
      renamable: !(bot.chiefOfStaff || protectedNames.has(key(bot.name))),
      locked,
      botRevision: exported ? revision(entry, exported, {root, home}) : null,
    };
  });
  const names = [...new Set([...list(declared.teams).map(t => t?.name), ...list(native.teams).map(t => t?.name), ...bots.map(b => b.team)]
    .filter(Boolean).map(String))].filter((name, i, all) => all.findIndex(other => key(other) === key(name)) === i);
  const teams = names.filter(name => bots.some(b => key(b.team) === key(name))).map(name => {
    const entry = list(declared.teams).find(t => key(t?.name) === key(name));
    const exported = list(native.teams).find(t => key(t?.name) === key(name));
    const fromFile = isFile(entry?.brief);
    return {name: bots.find(b => key(b.team) === key(name)).team,
      brief: (fromFile ? textOf(entry.brief, {root, base, home}) : null) ?? textOf(exported?.brief ?? entry?.brief, {root, base, home}) ?? '',
      briefFromFile: fromFile};
  });
  return {version: 1, teams, bots};
}

module.exports = {roster, inlineExport};
