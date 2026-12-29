// The real path of D120 on this OS: OpenMausBot starts Claude Code, which starts an extension's MCP server through
// extensions.cjs run, and that server must name its own bot and conversation. No account: the model is a fake API.
// `yaml` must be on PATH, as in the other framework tests; on Windows, mise instead, which is how extensions start there.
//   OPENMAUSBOT_CLI=<openmausbot/cli.js> CLAUDE_DIR=<folder with claude> node tests/turn-origin-live.cjs
const assert = require('node:assert/strict');
const {spawn, execFile, execFileSync} = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const {OPENMAUSBOT_CLI: CLI, CLAUDE_DIR} = process.env;
assert(CLI && CLAUDE_DIR, 'set OPENMAUSBOT_CLI and CLAUDE_DIR');
const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'fyso origin '))), data = path.join(root, '.data'), home = path.join(root, 'home');
const write = (file, text) => { file = path.join(root, file); fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, text); };
const freePort = () => new Promise(resolve => { const s = net.createServer().listen(0, '127.0.0.1', () => { const {port} = s.address(); s.close(() => resolve(port)); }); });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(what, read, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(300)) { const value = await read(); if (value) return value; }
  throw new Error(`timed out: ${what}`);
}

/** A model that says "ok", slowly enough for conversations to overlap. */
const model = http.createServer(async (request, response) => {
  request.resume();
  await pause(1500);
  if (!request.url.startsWith('/v1/messages') || request.url.includes('count_tokens')) return response.writeHead(200, {'Content-Type': 'application/json'}).end('{"input_tokens":1}');
  response.writeHead(200, {'Content-Type': 'text/event-stream'});
  const send = (type, body) => response.write(`event: ${type}\ndata: ${JSON.stringify({type, ...body})}\n\n`);
  send('message_start', {message: {id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-sonnet-5', content: [], stop_reason: null, usage: {input_tokens: 1, output_tokens: 1}}});
  send('content_block_start', {index: 0, content_block: {type: 'text', text: ''}});
  send('content_block_delta', {index: 0, delta: {type: 'text_delta', text: 'ok'}});
  send('content_block_stop', {index: 0});
  send('message_delta', {delta: {stop_reason: 'end_turn'}, usage: {output_tokens: 1}});
  send('message_stop', {});
  response.end();
});

(async () => {
  let server, log = '';
  try {
    const port = await freePort(), webhook = await freePort();
    await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
    fs.cpSync(path.join(__dirname, '../template/framework/scripts'), path.join(root, 'framework/scripts'), {recursive: true});
    // A minimal MCP server that records what the core tells it at startup, and whether it can see OMB's variable.
    write('extensions/demo/server.cjs', `const fs=require('fs'),path=require('path');const value=require(path.join(process.env.FYSO_ROOT,'framework/scripts/turn-origin.cjs')).origin();
fs.appendFileSync(path.join(process.env.FYSO_DATA,'seen.jsonl'),JSON.stringify({value,leaked:Object.keys(process.env).filter(k=>/^OMB_/i.test(k))})+'\\n');
require('readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.id===undefined)return;
const result=m.method==='initialize'?{protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'demo',version:'1'}}:m.method==='tools/list'?{tools:[]}:{};console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));});`);
    const start = ['framework/scripts/extensions.cjs', 'run', 'demo', '--', process.execPath, 'extensions/demo/server.cjs'], windows = process.platform === 'win32';
    write('.mcp.json', JSON.stringify({mcpServers: {demo: windows ? {command: 'mise', args: ['exec', '--', 'node', ...start]} : {command: process.execPath, args: start}}}));
    fs.mkdirSync(home); fs.mkdirSync(data);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(OMB_|OPENMAUSBOT_|CLAUDE|ANTHROPIC_|FYSO_)/i.test(name)));
    Object.assign(env, {HOME: home, USERPROFILE: home, FYSO_ROOT: root, FYSO_DATA: data, OMB_PORT: String(port), OMB_WEBHOOK_PORT: String(webhook), OMB_EXTRA_PATH: CLAUDE_DIR, OMB_TEST_SEALED_PATH: '1',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.address().port}`, CLAUDE_CODE_OAUTH_TOKEN: 'fake-token', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1'});
    if (windows) {
      write('mise.toml', '[tools]\n"npm:yaml" = "2.8.1"\n');
      env.MISE_TRUSTED_CONFIG_PATHS = root;
      execFileSync('mise', ['install'], {cwd: root, env, stdio: 'inherit', windowsHide: true});
    }
    server = spawn(process.execPath, [CLI, 'serve', '--port', String(port), '--data-dir', path.join(data, 'omb'), '--no-pair', '--no-open'], {cwd: root, env, windowsHide: true});
    for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => { log += chunk; });
    const api = async (method, url, body) => {
      const response = await fetch(`http://127.0.0.1:${port}${url}`, {method, ...(body && {headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)})});
      const text = await response.text(); assert(response.ok, `${method} ${url}: ${response.status} ${text.slice(0, 300)}`); return text ? JSON.parse(text) : null;
    };
    const omb = (...args) => new Promise(resolve => execFile(process.execPath, [CLI, ...args, '--port', String(port), '--json'], {env, windowsHide: true}, (error, stdout, stderr) => resolve({code: error?.code ?? 0, stdout, stderr})));
    await until('OpenMausBot', () => fetch(`http://127.0.0.1:${port}/api/instances`).then(r => r.json()).then(x => x.instances.find(i => i.instanceId === 'claude' || i.id === 'claude')?.snapshot?.state === 'available').catch(() => false));
    write('team.yaml', `version: 1\nbots:\n${['Alpha', 'Beta'].map(name => `  - name: ${name}\n    model: claude/claude-sonnet-5\n    cwd: ${JSON.stringify(root)}\n`).join('')}`);
    const applied = await omb('team', 'apply', path.join(root, 'team.yaml')); assert.equal(applied.code, 0, applied.stderr);
    const bots = (await api('GET', '/api/bots?messages=0')).bots.filter(bot => ['Alpha', 'Beta'].includes(bot.name));
    assert.equal(bots.length, 2);
    // New conversations, two of them of the same bot and all at once: the hard case for telling them apart.
    const jobs = await Promise.all([bots[0], bots[0], bots[1]].map(bot => omb('run', '--bot', bot.id, 'hello', '--task', 'new', '--wait', 'turn', '--timeout', '60s')));
    const file = path.join(data, 'seen.jsonl'), seen = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    await until('three MCP servers', () => seen().length >= 3, 20_000).catch(error => { throw new Error(`${error.message}; seen ${JSON.stringify(seen())}\n${jobs.map(job => job.stdout + job.stderr).join('\n').slice(0, 3000)}`); });
    const known = (await api('GET', '/api/bots?messages=0')).bots.flatMap(bot => bot.tasks.map(task => `${bot.id} ${task.threadId}`));
    const named = seen().map(({value}) => value && `${value.bot} ${value.task}`);
    for (const name of named) assert(known.includes(name), `unknown conversation ${name}`);
    assert.equal(new Set(named).size, 3, 'each conversation is told apart');
    assert.deepEqual(bots.map(bot => new Set(named.filter(name => name.startsWith(bot.id))).size), [2, 1]);
    assert.deepEqual(seen().flatMap(({leaked}) => leaked), [], "OMB's own variables stay out of the extension");
    console.log(`turn origin on ${process.platform}: ${named.length} MCP servers named their own conversation`);
  } catch (error) {
    console.error(error.message, `\n--- OpenMausBot\n${log.slice(-3000)}`); process.exitCode = 1;
  } finally {
    if (server?.exitCode === null) { const gone = new Promise(resolve => server.once('exit', resolve)); server.kill(); await Promise.race([gone, pause(15_000)]); }
    model.closeAllConnections(); model.close();
    await pause(500);
    try { fs.rmSync(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 500}); } catch (error) { console.error(`left behind: ${error.message}`); }
  }
  process.exit();
})();
