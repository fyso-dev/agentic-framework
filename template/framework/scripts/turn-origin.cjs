// Which OpenMausBot 0.1.141 bot and task the current process works for, the same on every OS.
// Pi: the descriptor named by OMB_MCP_CONFIG, which also holds a bearer token; only the two ids leave this module.
// Claude: OMB names each conversation's hook token file after a digest of its bot and thread, and Claude Code hands
// that variable to its MCP servers. The digest is looked up in this project's OMB data; the token is never read.
// Codex gets neither and resolves to null. Resolve once at startup and pin it.
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const valid = x => typeof x === 'string' && ID.test(x);

function descriptor(file) {
  try {
    const agents = JSON.parse(fs.readFileSync(file, 'utf8'))?.mcpServers?.agents;
    let env = agents?.env;
    if (!env) return null;
    if (env.OMB_GATE_UPSTREAM) {
      if (env.OMB_GATE_NAME !== 'agents') return null;
      env = JSON.parse(env.OMB_GATE_UPSTREAM)?.env;
    }
    const bot = env?.OMB_BOT_ID, task = env?.OMB_THREAD_ID;
    return valid(bot) && valid(task) ? {bot, task} : null;
  } catch { return null; }
}

/** The conversation's digest, for a child whose environment is filtered (extensions.cjs run): not a secret. */
const turnKey = (env = process.env) => /[\\/]hook-tokens[\\/]([a-f0-9]{24})[\\/]token$/.exec(env.OMB_HOOK_TOKEN_FILE ?? '')?.[1];

function conversation(key, env) {
  const list = name => { try { const all = JSON.parse(fs.readFileSync(path.join(env.FYSO_DATA, 'omb', name), 'utf8')); return Array.isArray(all) ? all : []; } catch { return []; } };
  if (!/^[a-f0-9]{24}$/.test(key ?? '') || !env.FYSO_DATA) return null;
  const threads = owner => [owner, ...(Array.isArray(owner?.tasks) ? owner.tasks : [])].map(item => item?.threadId).filter(valid);
  const rooms = list('groups.json').flatMap(threads);
  for (const bot of list('bots.json')) {
    if (!valid(bot?.id)) continue;
    const task = [...threads(bot), ...rooms].find(id => createHash('sha256').update(`${bot.id}\0${id}`).digest('hex').startsWith(key));
    if (task) return {bot: bot.id, task};
  }
  return null;
}

function origin({env = process.env} = {}) {
  if (env.OMB_MCP_CONFIG) return descriptor(env.OMB_MCP_CONFIG);
  return conversation(turnKey(env) ?? env.FYSO_TURN_KEY, env);
}

module.exports = {origin, turnKey};
