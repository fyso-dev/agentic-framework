// Which OpenMausBot 0.1.141 bot and task the current process works for.
// Pi: the descriptor named by OMB_MCP_CONFIG. Claude: the nearest ancestor whose argv has
// `--mcp-config <file>` (Linux /proc only). Codex, macOS and Windows are unproven and resolve to null.
// The Claude descriptor names them only for a bot with an `agents` tool, and is deleted when the first turn settles:
// otherwise the session in that same argv is looked up in this project's OMB data. Resolve once at startup and pin it.
// The descriptor also holds a bearer token; only the two ids leave this module.
const fs = require('node:fs');
const path = require('node:path');

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_HOPS = 8;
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

const read = file => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
const linuxProc = {
  argv: pid => read(`/proc/${pid}/cmdline`)?.split('\0').filter(Boolean) ?? null,
  ppid: pid => {
    const stat = read(`/proc/${pid}/stat`);
    return stat ? Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) : 0;
  },
};

function claudeArgv(pid, proc) {
  for (let hop = 0; hop < MAX_HOPS && pid > 1; hop++) {
    const argv = proc.argv(pid);
    if (!argv) return null;
    if (argv.includes('--mcp-config')) return argv;
    pid = proc.ppid(pid);
  }
  return null;
}

/** OMB records each conversation's engine session before its CLI can start a tool server. */
function session(id, env) {
  if (!valid(id) || !env.FYSO_DATA) return null;
  try {
    for (const bot of JSON.parse(fs.readFileSync(path.join(env.FYSO_DATA, 'omb', 'bots.json'), 'utf8'))) {
      const task = bot.tasks?.find(item => item.resumeCursors?.claude === id)?.threadId;
      if (task) return valid(bot.id) && valid(task) ? {bot: bot.id, task} : null;
    }
  } catch { /* another OMB version */ }
  return null;
}

function origin({env = process.env, pid = process.pid, proc = linuxProc} = {}) {
  if (env.OMB_MCP_CONFIG) return descriptor(env.OMB_MCP_CONFIG);
  const argv = claudeArgv(pid, proc);
  if (!argv) return null;
  const option = name => argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined;
  return descriptor(option('--mcp-config')) ?? session(option('--session-id') ?? option('--resume'), env);
}

module.exports = {origin};
