// Native runner check. The proxy is a local JSON-RPC fixture, never a live Biz account.
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const {tmpdir} = require('node:os');
const {test} = require('node:test');
const {nativeArgs} = require('../template/framework/scripts/project-mcp.cjs');
const {which} = require('../template/framework/scripts/which.cjs');

test('Windows engine starts a Biz-style MCP over stdio with real mise', {skip: process.platform !== 'win32' && !process.env.FYSO_TEST_NATIVE_MCP}, t => {
  const fixture = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'Fyso MCP ')));
  t.after(() => fs.rmSync(fixture, {recursive:true, force:true}));
  const cwd = path.join(fixture, 'project with spaces');
  const hostVariables = new Set([
    'PATH', 'HOME', 'USER', 'LOGNAME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
    'SYSTEMROOT', 'SYSTEMDRIVE', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'MISE_DATA_DIR',
  ]);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => hostVariables.has(name.toUpperCase()))),
    MISE_CACHE_DIR:path.join(fixture, 'cache'),
    MISE_CONFIG_DIR:path.join(fixture, 'config'),
    MISE_STATE_DIR:path.join(fixture, 'state'),
    BIZ_FIXTURE_VALUE:'local project fixture',
    UNDECLARED:'fixture-only',
  };
  const run = (command, args, input, workingDirectory = cwd) => {
    const child = spawnSync(command, args, {cwd:workingDirectory, env, input, encoding:'utf8', timeout:120000, windowsHide:true});
    assert.equal(child.status, 0, `${command} ${JSON.stringify(args)}\n${child.error?.message || child.stderr}`);
    return child.stdout;
  };
  const put = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), {recursive:true});
    fs.writeFileSync(path.join(cwd, file), text);
  };
  for (const file of ['extensions.cjs','mcp-config.cjs','turn-origin.cjs','which.cjs']) {
    put('framework/scripts/' + file, fs.readFileSync(path.join(__dirname, '../template/framework/scripts', file)));
  }
  put('mise.toml', '[tools]\n"npm:yaml" = "2.8.1"\n');
  put('extensions/biz/fixture.txt', 'read-only fixture result');
  put('extensions/biz/secrets.yaml', '- name: BIZ_FIXTURE_VALUE\n  required: true\n');
  put('framework/mcp.json', '{"mcpServers":{}}');
  const script = 'extensions/biz/test proxy.cjs';
  put('extensions/biz/mcp.json', JSON.stringify({mcpServers:{'fyso-biz':{
    type:'stdio', command:'framework/scripts/run-ext.sh', args:['biz','--','node',script],
  }}}));
  const tool = {
    name:'biz_read_fixture', description:'Read a local fixture', annotations:{readOnlyHint:true},
    inputSchema:{type:'object',properties:{},additionalProperties:false},
  };
  put(script, `
    const assert = require('node:assert/strict');
    const readline = require('node:readline');
    const fs = require('node:fs');
    const tool = ${JSON.stringify(tool)};
    assert.equal(Object.hasOwn(process.env, 'UNDECLARED'), false, 'extension received undeclared environment');
    assert.equal(process.env.BIZ_FIXTURE_VALUE, 'local project fixture');
    let initialized = false;
    async function serve() {
      for await (const line of readline.createInterface({input:process.stdin, crlfDelay:Infinity})) {
        const {id, method, params} = JSON.parse(line);
        if (method === 'notifications/initialized') { initialized = true; continue; }
        let result;
        if (method === 'initialize') {
          result = {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'biz-fixture',version:'1'}};
        } else {
          assert.ok(initialized, 'client must initialize before calling a tool');
          if (method === 'tools/list') result = {tools:[tool]};
          else {
            assert.equal(method, 'tools/call');
            assert.deepEqual(params, {name:tool.name,arguments:{}});
            result = {content:[{type:'text',text:fs.readFileSync('extensions/biz/fixture.txt', 'utf8')}]};
          }
        }
        console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
      }
    }
    serve().catch(error => { console.error(error.message); process.exitCode = 1; });
  `);
  // A cached pin needs no install or rebuild of the user's mise shims.
  const yaml = spawnSync('mise', ['where', 'npm:yaml@2.8.1'], {cwd, env, timeout:30000, windowsHide:true});
  if (yaml.status !== 0) run('mise', ['install', 'npm:yaml@2.8.1']);
  run('mise', ['exec','--','node','-e',"require('./framework/scripts/mcp-config.cjs').write({windows:true})"]);
  const server = JSON.parse(fs.readFileSync(path.join(cwd, '.mcp.json'))).mcpServers['fyso-biz'];
  assert.equal(server.command, 'mise');

  const protocolVersion = '2024-11-05';
  const input = [
    {id:1,method:'initialize',params:{protocolVersion,capabilities:{},clientInfo:{name:'test',version:'1'}}},
    {method:'notifications/initialized'},
    {id:2,method:'tools/list'},
    {id:3,method:'tools/call',params:{name:tool.name,arguments:{}}},
  ].map(message => JSON.stringify({jsonrpc:'2.0',...message})).join('\n') + '\n';
  const expected = [
    {protocolVersion,capabilities:{tools:{}},serverInfo:{name:'biz-fixture',version:'1'}},
    {tools:[tool]},
    {content:[{type:'text',text:'read-only fixture result'}]},
  ].map((result, index) => ({jsonrpc:'2.0',id:index + 1,result}));
  const launchers = [
    {label:'cwd MCP config', command:server.command, args:server.args, from:cwd},
    {label:'native registration adapter', command:which('mise', env), args:nativeArgs(cwd, {id:'biz',script}), from:fixture},
  ];
  for (const {label, command, args, from} of launchers) {
    const responses = run(command, args, input, from).trim().split(/\r?\n/).map(line => JSON.parse(line));
    assert.deepEqual(responses, expected, label);
  }
});
