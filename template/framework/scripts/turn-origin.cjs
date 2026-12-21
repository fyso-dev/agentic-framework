// Which OpenMausBot 0.1.141 bot and task the current process works for.
// Pi: the descriptor named by OMB_MCP_CONFIG. Claude: the nearest ancestor whose argv has
// `--mcp-config <file>` (Linux /proc only). Codex, macOS and Windows are unproven and resolve to null.
// The Claude descriptor is deleted when the first turn settles: resolve once at startup and pin it.
// The descriptor also holds a bearer token; only the two ids leave this module.
const fs = require('node:fs');

const ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_HOPS = 8;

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
    const valid = x => typeof x === 'string' && ID.test(x);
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

function claudeDescriptor(pid, proc) {
  for (let hop = 0; hop < MAX_HOPS && pid > 1; hop++) {
    const argv = proc.argv(pid);
    if (!argv) return null;
    const at = argv.indexOf('--mcp-config');
    if (at >= 0) return argv[at + 1] ?? null;
    pid = proc.ppid(pid);
  }
  return null;
}

function origin({env = process.env, pid = process.pid, proc = linuxProc} = {}) {
  if (env.OMB_MCP_CONFIG) return descriptor(env.OMB_MCP_CONFIG);
  const file = claudeDescriptor(pid, proc);
  return file ? descriptor(file) : null;
}

module.exports = {origin};
