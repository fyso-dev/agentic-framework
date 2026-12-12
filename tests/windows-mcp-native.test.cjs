// Native runner check. The proxy is a local JSON-RPC fixture, never a live Biz account.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {test} = require('node:test');

test('Windows engine starts a Biz-style MCP over stdio with real mise', {skip: process.platform !== 'win32' && !process.env.FYSO_TEST_NATIVE_MCP}, t => {
  const cwd = fs.mkdtempSync(path.join(tmpdir(), 'Fyso MCP '));
  t.after(() => fs.rmSync(cwd, {recursive:true, force:true}));
  const env = {...process.env, MISE_CACHE_DIR:path.join(cwd, 'cache'), MISE_STATE_DIR:path.join(cwd, 'state'), UNDECLARED:'private'};
  const run = (command, args, input) => {
    const child = spawnSync(command, args, {cwd, env, input, encoding:'utf8', timeout:120000, windowsHide:true});
    assert.equal(child.status, 0, child.error?.message || child.stderr);
    return child.stdout;
  };
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), {recursive:true});
    fs.writeFileSync(path.join(cwd, file), text);
  };
  for (const file of ['extensions.cjs','mcp-config.cjs','which.cjs']) {
    put('framework/scripts/' + file, fs.readFileSync(path.join(__dirname, '../template/framework/scripts', file)));
  }
  put('mise.toml', '[tools]\n"npm:yaml" = "2.8.1"\n');
  put('framework/mcp.json', '{"mcpServers":{}}');
  put('extensions/biz/mcp.json', JSON.stringify({mcpServers:{'fyso-biz':{
    type:'stdio', command:'framework/scripts/run-ext.sh', args:['biz','--','node','extensions/biz/test proxy.cjs'],
  }}}));
  put('extensions/biz/test proxy.cjs', `
    const {id,method} = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    if (method !== 'initialize' || process.env.UNDECLARED) process.exit(1);
    console.log(JSON.stringify({jsonrpc:'2.0',id,result:{capabilities:{tools:{}}}}));
  `);
  run('mise', ['trust']);
  run('mise', ['install', 'npm:yaml@2.8.1']);
  run('mise', ['exec','--','node','-e',"require('./framework/scripts/mcp-config.cjs').write({windows:true})"]);
  const server = JSON.parse(fs.readFileSync(path.join(cwd, '.mcp.json'))).mcpServers['fyso-biz'];
  assert.equal(server.command, 'mise');
  const response = run(server.command, server.args, '{"jsonrpc":"2.0","id":1,"method":"initialize"}\n');
  assert.deepEqual(JSON.parse(response), {jsonrpc:'2.0',id:1,result:{capabilities:{tools:{}}}});
});
