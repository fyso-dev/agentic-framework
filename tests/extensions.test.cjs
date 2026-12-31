const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');
const source=path.resolve(__dirname,'../template');
async function fixture(fn) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-ext-'));
  const put=(file,text)=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);};
  fs.cpSync(path.join(source,'framework/scripts'),path.join(root,'framework/scripts'),{recursive:true});
  fs.cpSync(path.join(source,'framework/mcp.json'),path.join(root,'framework/mcp.json'));
  fs.mkdirSync(path.join(root,'bin'));
  fs.symlinkSync(path.join(source,'framework/panel/node_modules/yaml/bin.mjs'),path.join(root,'bin/yaml'));
  // The fixture already supplies the environment that mise loads in a project.
  put('bin/mise','#!/bin/sh\n[ "$1" = exec ] && [ "$2" = -- ] || exit 2\nshift 2\nexec "$@"\n');
  fs.chmodSync(path.join(root,'bin/mise'),0o755);
  const ambient=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('FYSO_')));
  const env={...ambient,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_HTTP_PORT:'19400'};
  // Run node directly: a mise shim would parse the fixture's untrusted conf.d files.
  const run=(args,extra={},input)=>spawnSync(args[0]==='node'?process.execPath:args[0],args.slice(1),{cwd:root,env:{...env,...extra},encoding:'utf8',input});
  try {await fn({root,put,run,env});}finally{fs.rmSync(root,{recursive:true,force:true});}
}
test('MCP merges framework, project and sorted extensions, preserving placeholders except project ports in URLs',()=>fixture(({root,put,run})=>{
  put('project/mcp.json',JSON.stringify({mcpServers:{project:{url:'${TOKEN}',headers:{'X-Port':'${FYSO_DAGU_PORT}'}}}}));
  put('extensions/sample/mcp.json',JSON.stringify({mcpServers:{sample:{url:'http://127.0.0.1:${FYSO_EXT_SAMPLE_PORT}/mcp?next=${FYSO_EXT_ABSENT_PORT}'}}}));
  const result=run(['node','framework/scripts/mcp-config.cjs'],{FYSO_DAGU_PORT:'8401',FYSO_EXT_SAMPLE_PORT:'8410',DAGU_MCP_AUTH:'Basic secret'});assert.equal(result.status,0,result.stderr);
  const config=JSON.parse(fs.readFileSync(path.join(root,'.mcp.json')));
  assert.deepEqual(Object.keys(config.mcpServers),['dagu','fyso','project','sample']);
  assert.equal(config.mcpServers.project.url,'${TOKEN}');
  // OMB rejects a URL with a placeholder port for bots with a tool selection.
  assert.equal(config.mcpServers.dagu.url,'http://127.0.0.1:8401/mcp');assert.doesNotThrow(()=>new URL(config.mcpServers.dagu.url));
  assert.equal(config.mcpServers.sample.url,'http://127.0.0.1:8410/mcp?next=${FYSO_EXT_ABSENT_PORT}');
  assert.equal(config.mcpServers.dagu.headers.Authorization,'${DAGU_MCP_AUTH}','secrets are never written');
  assert.equal(config.mcpServers.project.headers['X-Port'],'${FYSO_DAGU_PORT}','only URLs are touched');
}));
test('MCP duplicate reports both owners and leaves previous output intact',()=>fixture(({root,put,run})=>{
  put('.mcp.json','original');put('extensions/sample/mcp.json','{"mcpServers":{"dagu":{}}}');
  const result=run(['node','framework/scripts/mcp-config.cjs']);assert.equal(result.status,1);
  assert.match(result.stderr,/framework\/mcp.json.*extensions\/sample\/mcp.json/);
  assert.equal(fs.readFileSync(path.join(root,'.mcp.json'),'utf8'),'original');
}));
test('run-ext filters ambient variables and preserves declared multiline secrets and argv',()=>fixture(({put,run})=>{
  put('extensions/sample/secrets.yaml','- name: SAMPLE_TOKEN\n  required: true\n');
  const result=run(['bash','framework/scripts/run-ext.sh','sample','--',process.execPath,'-e','console.log(JSON.stringify({env:process.env,args:process.argv.slice(1)}))','a b'],{SAMPLE_TOKEN:'private\nvalue',AMBIENT_SECRET:'hidden',FYSO_AUTH_USERS:'private-auth-canary',FYSO_AUTH_FUTURE_SECRET:'private-provider-canary',FYSO_EXT_SAMPLE_PORT:'19410',CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH:'10000'});
  assert.equal(result.status,0,result.stderr);const data=JSON.parse(result.stdout);
  assert.equal(data.env.SAMPLE_TOKEN,'private\nvalue');assert.equal(data.env.AMBIENT_SECRET,undefined);assert.equal(data.env.FYSO_AUTH_USERS,undefined);assert.equal(data.env.FYSO_AUTH_FUTURE_SECRET,undefined);
  assert.equal(data.env.USER,undefined);assert.equal(data.env.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH,'10000');assert.equal(data.env.FYSO_EXT_SAMPLE_PORT,'19410');assert.deepEqual(data.args,['a b']);
  // D79: the private socket behind /api/ext/sample/, derived like the framework's other sockets.
  assert.equal(data.env.FYSO_EXT_SOCKET,'/tmp/fyso-ext-sample-19400.sock');
}));
test('run-ext forwards the SOPS age key file path while filtering other age variables',()=>fixture(({root,run})=>{
  const keyFile=path.join(root,'custom keys','age.txt');
  const result=run([
    'bash','framework/scripts/run-ext.sh','sample','--',process.execPath,'-e',
    'console.log(JSON.stringify({keyFile: process.env.SOPS_AGE_KEY_FILE, miseKeyFile: process.env.MISE_SOPS_AGE_KEY_FILE, miseRawKey: process.env.MISE_SOPS_AGE_KEY, rawKey: process.env.SOPS_AGE_KEY, keyCommand: process.env.SOPS_AGE_KEY_CMD}))',
  ],{
    SOPS_AGE_KEY_FILE:keyFile,
    MISE_SOPS_AGE_KEY_FILE:keyFile,
    MISE_SOPS_AGE_KEY:'private-mise-key-canary',
    SOPS_AGE_KEY:'private-key-canary',
    SOPS_AGE_KEY_CMD:'key-command-canary',
  });
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{keyFile,miseKeyFile:keyFile});
}));
/** Start run-ext.sh around a child script, wait for the child to publish its pid, signal the wrapper. */
async function signalWrapper({root,put,env},script,signal='SIGTERM') {
  put('child.sh',script);
  const wrapper=spawn('bash',['framework/scripts/run-ext.sh','sample','--','bash','child.sh'],{cwd:root,env,stdio:'ignore'});
  const exited=new Promise(resolve=>wrapper.on('exit',(code,sig)=>resolve({code,signal:sig})));
  const pidFile=path.join(root,'child.pid');
  for (let i=0;i<200&&!fs.existsSync(pidFile);i++) await new Promise(resolve=>setTimeout(resolve,50));
  const pid=Number(fs.readFileSync(pidFile,'utf8'));
  wrapper.kill(signal);
  const result=await Promise.race([exited,new Promise(resolve=>setTimeout(()=>resolve('timeout'),10000))]);
  const alive=() => {try {process.kill(pid,0);return true;} catch {return false;}};
  if (result==='timeout'||alive()) {try {process.kill(pid,'SIGKILL');} catch {} wrapper.kill('SIGKILL');}
  return {pid,result,alive:alive()};
}
test('run-ext propagates SIGTERM to the service and its process group',()=>fixture(async ctx=>{
  // An intermediate shell (not exec'ing) with a grandchild: both must go away with the wrapper.
  const out=await signalWrapper(ctx,'sleep 300 &\necho $! > child.pid\nwait\n');
  assert.notEqual(out.result,'timeout','wrapper must exit after SIGTERM');
  assert.equal(out.alive,false,'the real child must not outlive the wrapper');
  assert.equal(out.result.signal,'SIGTERM','the child died of SIGTERM, so the wrapper mirrors it');
}));
test('run-ext forwards SIGINT and SIGHUP and exits with the status a handling child chooses',()=>fixture(async ctx=>{
  for (const [signal,code] of [['SIGINT',130],['SIGHUP',129]]) {
    fs.rmSync(path.join(ctx.root,'child.pid'),{force:true});
    const out=await signalWrapper(ctx,`sleep 300 &\nsleep_pid=$!\ntrap 'kill $sleep_pid; exit ${code}' INT HUP TERM\necho $$ > child.pid\nwait\n`,signal);
    assert.notEqual(out.result,'timeout',`wrapper must exit after ${signal}`);
    assert.equal(out.alive,false);
    assert.deepEqual(out.result,{code,signal:null},'the wrapper exits with the child status');
  }
}));
test('run-ext exits with the child exit status',()=>fixture(({put,run})=>{
  put('child.sh','exit 3\n');
  const result=run(['bash','framework/scripts/run-ext.sh','sample','--','bash','child.sh']);
  assert.equal(result.status,3,result.stderr);
  const missing=run(['bash','framework/scripts/run-ext.sh','sample','--','/nonexistent/binary']);
  assert.notEqual(missing.status,0);
}));
test('extension sockets accept only valid ids and numeric ports',()=>fixture(({run})=>{
  const script=`const {extensionSocket}=require("./framework/scripts/extensions.cjs");
    const bad=[["Bad_Id","1"],["../x","1"],["biz",""],["biz","1;x"]].filter(([i,p])=>{try{extensionSocket(i,p);return true;}catch{return false;}});
    console.log(JSON.stringify({ok:extensionSocket("biz","34700"),bad}))`;
  const result=run(['node','-e',script]);assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{ok:'/tmp/fyso-ext-biz-34700.sock',bad:[]});
}));
test('run-ext refuses missing required secrets before executing a command',()=>fixture(({root,put,run})=>{
  put('extensions/sample/secrets.yaml','- name: SAMPLE_TOKEN\n  required: true\n');
  // Workflows, checks and probes run through it too: skipped work is never reported as done.
  const result=run(['bash','framework/scripts/run-ext.sh','sample','--','touch','executed'],{SAMPLE_TOKEN:''});
  assert.equal(result.status,1);assert.match(result.stderr,/sample.*SAMPLE_TOKEN/);assert.ok(!fs.existsSync(path.join(root,'executed')));
}));
test('an extension waiting for a required secret is pending in doctor, never failed nor ok',()=>fixture(({root,put,run})=>{
  put('.copier-answers.ext-sample.yml','_src_path: fixture\n');
  put('extensions/sample/secrets.yaml','- name: SAMPLE_TOKEN\n  required: true\n');
  put('extensions/sample/doctor.cjs','require("fs").writeFileSync("ran","");process.exit(1);\n');
  const script='console.log(require("./framework/scripts/extensions.cjs").doctor("sample"))';
  let result=run(['node','-e',script],{SAMPLE_TOKEN:''});assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),'pending');
  result=run(['node','framework/scripts/extensions.cjs','doctors'],{SAMPLE_TOKEN:''});
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout,'');assert.ok(!fs.existsSync(path.join(root,'ran')));
  result=run(['node','framework/scripts/extensions.cjs','doctors'],{SAMPLE_TOKEN:'set'});
  assert.equal(result.status,1);assert.match(result.stdout,/^failed /);
}));
test('processes of an extension waiting for a required secret load disabled',()=>fixture(({root,put,run})=>{
  put('extensions/sample/secrets.yaml','- name: SAMPLE_TOKEN\n  required: true\n');
  put('extensions/sample/process.yaml','version: "0.5"\nprocesses:\n  ext-sample: {command: "true"}\n  ext-sample-worker: {command: "true"}\n');
  put('extensions/other/secrets.yaml','- name: OTHER_TOKEN\n  required: true\n');
  put('extensions/other/process.yaml','version: "0.5"\nprocesses:\n  ext-other: {command: "true"}\n');
  const file=path.join(root,'.data/process-compose.waiting.json');
  let result=run(['node','framework/scripts/extensions.cjs','waiting-override',file],{SAMPLE_TOKEN:'',OTHER_TOKEN:'set'});
  assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.trim(),file);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{version:'0.5',processes:{'ext-sample':{disabled:true},'ext-sample-worker':{disabled:true}}});
  result=run(['node','framework/scripts/extensions.cjs','waiting-override',file],{SAMPLE_TOKEN:'set',OTHER_TOKEN:'set'});
  assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{version:'0.5',processes:{}});
}));
test('panel inventory uses names and presence only; substitution is restricted to FYSO',()=>fixture(({root,put,run})=>{
  put('.copier-answers.ext-sample.yml','_src_path: fixture\n_commit: v1\n');
  put('extensions/sample/secrets.yaml','- name: SAMPLE_TOKEN\n  description: {en: Token, es: Token}\n  required: true\n');
  put('extensions/sample/app.yaml','id: sample\nname: {es: Ejemplo, en: Sample}\nurl: "http://sample.localhost:${FYSO_HTTP_PORT}/${SAMPLE_TOKEN}"\n');
  put('extensions/sample/mcp.json','{"mcpServers":{"sample":{}}}');
  put('extensions/sample/skills/help/SKILL.md','Help');put('project/workflows/ext-sample-check.yaml','description: Check');
  const result=run(['node','framework/scripts/panel-data.cjs','config'],{SAMPLE_TOKEN:'secret-canary'});assert.equal(result.status,0,result.stderr);
  const contents=fs.readFileSync(path.join(root,'.data/panel/extensions.json'),'utf8');assert.ok(!contents.includes('secret-canary'));
  const [extension]=JSON.parse(contents);assert.deepEqual(extension.apps,['sample']);assert.deepEqual(extension.workflows,['ext-sample-check']);assert.deepEqual(extension.skills,['help']);assert.deepEqual(extension.mcpServers,['sample']);assert.equal(extension.secrets[0].set,true);
  const [app]=JSON.parse(fs.readFileSync(path.join(root,'.data/panel/apps.json')));assert.equal(app.group,'extension');assert.equal(app.url,'http://sample.localhost:19400/${SAMPLE_TOKEN}');
}));
test('extension doctor rejects collisions and out-of-range ports; missing secrets only wait',()=>fixture(({put,run})=>{
  put('extensions/sample/secrets.yaml','- name: REQUIRED_TOKEN\n  required: true\n');
  const result=run(['node','framework/scripts/extensions.cjs','check'],{FYSO_EXT_A_PORT:'19410',FYSO_EXT_B_PORT:'19410',FYSO_EXT_C_PORT:'19420',REQUIRED_TOKEN:''});
  assert.equal(result.status,1);assert.match(result.stderr,/Port collision.*FYSO_EXT_B_PORT.*FYSO_EXT_A_PORT/);assert.match(result.stderr,/19410..19419/);assert.doesNotMatch(result.stderr,/REQUIRED_TOKEN/);
  // A missing secret never stops the start: `check` passes and `pending` names it.
  assert.equal(run(['node','framework/scripts/extensions.cjs','check'],{FYSO_EXT_A_PORT:'19419',REQUIRED_TOKEN:''}).status,0);
  const pending=run(['node','framework/scripts/extensions.cjs','pending'],{REQUIRED_TOKEN:''});
  assert.equal(pending.status,0,pending.stderr);assert.match(pending.stdout,/sample: required secret REQUIRED_TOKEN is empty/);
  assert.equal(run(['node','framework/scripts/extensions.cjs','pending'],{REQUIRED_TOKEN:'set'}).stdout,'');
}));
test('remove deletes only named slots, retaining runtime data, secrets and other extensions',()=>fixture(({root,put,run})=>{
  for(const file of ['.copier-answers.ext-sample.yml','.config/mise/conf.d/ext-sample.toml','extensions/sample/app.yaml','project/workflows/ext-sample-check.yaml','.data/ext/sample/data','secrets.enc.yaml','extensions/other/app.yaml'])put(file,'retained');
  const result=run(['node','framework/scripts/ext-lifecycle.cjs','remove','sample']);assert.equal(result.status,0,result.stderr);
  assert.ok(!fs.existsSync(path.join(root,'extensions/sample')));assert.ok(!fs.existsSync(path.join(root,'project/workflows/ext-sample-check.yaml')));
  for(const file of ['.data/ext/sample/data','secrets.enc.yaml','extensions/other/app.yaml'])assert.ok(fs.existsSync(path.join(root,file)));
  assert.equal(run(['node','framework/scripts/ext-lifecycle.cjs','remove','../other']).status,1);
}));
test('remove keeps workflows of an installed extension whose id extends the removed one',()=>fixture(({root,put,run})=>{
  for(const file of ['.copier-answers.ext-sample.yml','.copier-answers.ext-sample-other.yml','project/workflows/ext-sample-check.yaml','project/workflows/ext-sample-other-check.yaml'])put(file,'_src_path: x');
  const result=run(['node','framework/scripts/ext-lifecycle.cjs','remove','sample']);assert.equal(result.status,0,result.stderr);
  assert.ok(!fs.existsSync(path.join(root,'project/workflows/ext-sample-check.yaml')));
  assert.ok(fs.existsSync(path.join(root,'project/workflows/ext-sample-other-check.yaml')));
}));
// `ext:remove` in a terminal: a fake process-compose records what the running supervisor is asked.
async function removal({running,providers},check) {
  await fixture(async({root,put,env})=>{
    const project=`remove-test-${process.pid}`,socket=`/tmp/fyso-${project}-19400.sock`;
    for(const file of ['.copier-answers.ext-sample.yml','.config/mise/conf.d/ext-sample.toml','extensions/other/app.yaml'])put(file,'_src_path: x\n');
    put('extensions/sample/process.yaml','version: "0.5"\nprocesses:\n  ext-sample: {command: "true"}\n');
    if(providers)put('extensions/sample/tinyauth.providers.yaml','providers: []\n');
    put('framework/scripts/connect-extensions.cjs','require("fs").writeFileSync("connected","");\n');
    put('bin/process-compose','#!/bin/sh\nmkdir -p .data; echo "$*" >> .data/pc.log\n');fs.chmodSync(path.join(root,'bin/process-compose'),0o755);
    const server=require('node:net').createServer();
    fs.rmSync(socket,{force:true});
    if(running)await new Promise(resolve=>server.listen(socket,resolve));
    try {
      const result=spawnSync(process.execPath,['framework/scripts/ext.cjs','remove','sample'],{cwd:root,env:{...env,FYSO_PROJECT:project},encoding:'utf8'});
      assert.equal(result.status,0,result.stderr);
      assert.ok(!fs.existsSync(path.join(root,'extensions/sample')));
      const log=path.join(root,'.data/pc.log');
      const raw=fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n'):[];
      // What it was asked, without the configuration files and the socket.
      check(raw.map(line=>line.replace(/-f \S+ /g,'').replace(` --unix-socket ${socket}`,'')),raw);
      assert.ok(!fs.existsSync(path.join(root,'connected')),'no connection hook runs on removal');
    } finally {
      if(running)await new Promise(resolve=>server.close(resolve));
      fs.rmSync(socket,{force:true});
    }
  });
}
const unix={skip:process.platform==='win32'};
test('ext:remove with the stack running drops the extension processes and its gateway routes',unix,()=>removal({running:true},(calls,raw)=>{
  assert.deepEqual(calls,['process list','project update','process restart caddy']);
  assert.doesNotMatch(raw[1],/extensions\/sample\//,'the removed extension is not loaded again');
}));
test('ext:remove of an extension with login providers restarts the login before the gateway',unix,()=>removal({running:true,providers:true},calls=>{
  assert.deepEqual(calls,['process list','project update','process restart web-auth','process restart caddy']);
}));
test('ext:remove with the stack stopped leaves the supervisor alone',unix,()=>removal({running:false,providers:true},calls=>{
  assert.deepEqual(calls,[]);
}));

test('process-compose startup merges all fragments and clients address the same socket',()=>fixture(({root,put,run})=>{
  put('project/apps/test/process.yaml','');put('extensions/sample/process.yaml','');
  put('bin/process-compose','#!/usr/bin/env bash\nprintf "%s\\n" "$@"\n');fs.chmodSync(path.join(root,'bin/process-compose'),0o755);
  for(const args of [['up','--detached'],['down'],['process','list']]){
    const result=run(['bash','framework/scripts/pc.sh',...args]);assert.equal(result.status,0,result.stderr);
    const actual=result.stdout.trim().split('\n');
    if(args[0]==='up') assert.deepEqual(actual.slice(0,6),['-f','process-compose.yaml','-f','project/apps/test/process.yaml','-f','extensions/sample/process.yaml']);
    else assert.ok(!actual.includes('-f'));
    assert.deepEqual(actual.slice(-2),['--unix-socket','/tmp/fyso-unknown-19400.sock']);
  }
}));

test('installed extensions register multiple localized static pages without core routes',()=>fixture(({put,run})=>{
  put('.copier-answers.ext-reports.yml','_src_path: fixture\n');
  put('extensions/reports/pages/overview.yaml','name: {es: Informes, en: Reports}\nurl: /extensions/reports/panel/overview.html\n');
  put('extensions/reports/pages/history.yaml','name: History\nurl: /extensions/reports/panel/history.html\n');
  put('extensions/reports/panel/overview.html','<!doctype html><h1>Fixture overview</h1>');
  put('extensions/reports/panel/history.html','<!doctype html><h1>Fixture history</h1>');
  const result=run(['node','-e','console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").inventory([])))']);
  assert.equal(result.status,0,result.stderr);const [extension]=JSON.parse(result.stdout);
  assert.equal(extension.pages.length,2);assert.equal(extension.pages[1].name_i18n.en,'Reports');
  assert.deepEqual(extension.pages.map(p=>p.id),['history','overview']);
}));
test('page registrations cannot expose secret slots or missing public files',()=>fixture(({put,run})=>{
  put('.copier-answers.ext-reports.yml','_src_path: fixture\n');
  put('extensions/reports/pages/overview.yaml','name: Reports\nurl: /extensions/reports/secrets.yaml\n');
  const invoke=()=>run(['node','-e','console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").inventory([])))']);
  let result=invoke();assert.equal(result.status,1);assert.match(result.stderr,/invalid extension page/);
  put('extensions/reports/pages/overview.yaml','name: Reports\nurl: /extensions/reports/panel/missing.html\n');
  result=invoke();assert.equal(result.status,1);assert.match(result.stderr,/missing page entry/);
}));
test('a page may declare a run counter as data; anything else is refused',()=>fixture(({put,run})=>{
  put('.copier-answers.ext-reports.yml','_src_path: fixture\n');
  put('extensions/reports/panel/index.html','<!doctype html>');
  const page=badge=>put('extensions/reports/pages/inbox.yaml',`name: Inbox\nurl: /extensions/reports/panel/index.html\n${badge}`);
  const invoke=()=>run(['node','-e','console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").inventory([])))']);
  page('badge:\n  dagu_runs: {status: waiting, labels: [human-request]}\n  warn_labels: [blocking=true]\n  attention: true\n');
  let result=invoke();assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout)[0].pages[0].badge,{dagu_runs:{status:'waiting',labels:['human-request']},warn_labels:['blocking=true'],attention:true});
  page('');result=invoke();assert.equal(result.status,0);assert.equal('badge' in JSON.parse(result.stdout)[0].pages[0],false);
  for (const invalid of [
    'badge:\n  dagu_runs: {status: running, labels: [x]}\n',
    'badge:\n  dagu_runs: {status: waiting, labels: []}\n',
    'badge:\n  dagu_runs: {status: waiting, labels: ["a b"]}\n',
    'badge:\n  dagu_runs: {status: waiting, labels: [x], query: "x"}\n',
    'badge:\n  dagu_runs: {status: waiting, labels: [x]}\n  script: /extensions/reports/panel/count.js\n',
    'badge:\n  dagu_runs: {status: waiting, labels: [x]}\n  attention: "yes"\n',
    'badge: 3\n',
  ]) { page(invalid); result=invoke(); assert.equal(result.status,1,invalid); assert.match(result.stderr,/invalid page badge/); }
}));
test('an extension may declare one instance switcher URL as data; anything else is refused',()=>fixture(({put,run})=>{
  put('.copier-answers.ext-hub.yml','_src_path: fixture\n');
  const invoke=()=>run(['node','-e','console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").inventory([])))']);
  const check=()=>run(['node','framework/scripts/extensions.cjs','check']);
  let result=invoke();assert.equal(result.status,0,result.stderr);assert.equal('switcher' in JSON.parse(result.stdout)[0],false);
  for (const url of ['https://portal.example.test/environments.json','http://portal.example.test:8480/environments.json','/hub/environments.json']) {
    put('extensions/hub/switcher.yaml',`url: ${JSON.stringify(url)}\n`);
    result=invoke();assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout)[0].switcher,{url});
  }
  for (const invalid of ['url: "javascript:alert(1)"\n','url: "//evil.test/x.json"\n','url: "https://user:pw@portal.example.test/x"\n',
    'url: "ftp://portal.example.test/x"\n','url: 3\n','url: /x\nscript: /x.js\n','- url: /x\n','']) {
    put('extensions/hub/switcher.yaml',invalid);result=invoke();assert.equal(result.status,1,invalid);assert.match(result.stderr,/invalid switcher/);
    result=check();assert.equal(result.status,1,invalid);assert.match(result.stderr,/invalid switcher/);
  }
  put('extensions/hub/switcher.yaml','url: /a.json\n');
  put('.copier-answers.ext-other.yml','_src_path: fixture\n');put('extensions/other/switcher.yaml','url: /b.json\n');
  result=check();assert.equal(result.status,1);assert.match(result.stderr,/Only one extension may declare a switcher: hub, other/);
}));
test('an unchanged .mcp.json is left alone, and a confined process cannot rewrite it without failing',()=>fixture(({root,run})=>{
  let result=run(['node','framework/scripts/mcp-config.cjs']);assert.equal(result.status,0,result.stderr);
  const file=path.join(root,'.mcp.json'),before=fs.statSync(file);
  result=run(['node','framework/scripts/mcp-config.cjs']);assert.equal(result.status,0,result.stderr);
  assert.equal(fs.statSync(file).ino,before.ino,'unchanged content is not rewritten');
  // The sandbox denies the write (D93): simulate it with a stale file in a read-only folder.
  fs.writeFileSync(file,'{}\n');fs.chmodSync(root,0o555);
  try {
    result=run(['node','framework/scripts/mcp-config.cjs'],{FYSO_CONFINED:'fixture'});
    assert.equal(result.status,0,result.stderr);assert.match(result.stderr,/regenerated on the next `mise run up`/);
    result=run(['node','framework/scripts/mcp-config.cjs']);
    assert.equal(result.status,1,'outside the sandbox a failed write still fails');
  } finally {fs.chmodSync(root,0o755);}
  assert.equal(fs.readFileSync(file,'utf8'),'{}\n');
}));
test('a page may be listed only while its own extension API says so; anything else is refused',()=>fixture(({put,run})=>{
  put('.copier-answers.ext-biz.yml','_src_path: fixture\n');
  put('extensions/biz/panel/identity.html','<!doctype html>');
  const page=visible=>put('extensions/biz/pages/identity.yaml',`name: Identity\nurl: /extensions/biz/panel/identity.html\n${visible}`);
  const invoke=()=>run(['node','-e','console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").inventory([])))']);
  page('visible: {api: status, field: connected}\n');
  let result=invoke();assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout)[0].pages[0].visible,{url:'/api/ext/biz/status',field:'connected'});
  page('topbar: true\nvisible: {api: status, field: connected}\n');
  result=invoke();assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout)[0].pages[0].topbar,true);
  page('topbar: true\n');result=invoke();assert.equal(result.status,1);
  assert.match(result.stderr,/a topbar page requires visibility/);
  page('');result=invoke();assert.equal(result.status,0);assert.equal('visible' in JSON.parse(result.stdout)[0].pages[0],false);
  for (const invalid of [
    'visible: {api: /etc/passwd, field: x}\n','visible: {api: ../other/status, field: x}\n','visible: {api: "https://evil.test/x", field: x}\n',
    'visible: {api: status, field: "a.b"}\n','visible: {api: status}\n','visible: {api: status, field: x, url: /x}\n','visible: true\n',
  ]) { page(invalid); result=invoke(); assert.equal(result.status,1,invalid); assert.match(result.stderr,/invalid page visibility/); }
}));

test('a page may count a number of its own extension API; anything else is refused',()=>fixture(({put,run})=>{
  put('.copier-answers.ext-alpha.yml','_src_path: fixture\n');
  put('extensions/alpha/panel/inbox.html','<!doctype html>');
  const page=text=>put('extensions/alpha/pages/inbox.yaml',`name: Inbox\nurl: /extensions/alpha/panel/inbox.html\n${text}`);
  const invoke=()=>run(['node','-e','console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").inventory([])))']);
  const listed=()=>{const result=invoke();assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout)[0].pages[0];};
  page('counter: {api: inbox/state, field: pending, attention: true}\nvisible: {api: status, field: ready}\n');
  assert.deepEqual(listed().counter,{url:'/api/ext/alpha/inbox/state',field:'pending',attention:true});
  assert.deepEqual(listed().visible,{url:'/api/ext/alpha/status',field:'ready'});
  page('counter: {api: state, field: pending, attention: false}\n');assert.deepEqual(listed().counter,{url:'/api/ext/alpha/state',field:'pending'});
  page('');assert.equal('counter' in listed(),false);
  for (const invalid of [
    'counter: {api: ../other/state, field: x}\n','counter: {api: /state, field: x}\n','counter: {api: "https://evil.test/x", field: x}\n',
    'counter: {api: "state?x=1", field: x}\n','counter: {api: state, field: "a.b"}\n','counter: {api: state}\n','counter: {field: x}\n',
    'counter: {api: state, field: x, attention: "yes"}\n','counter: {api: state, field: x, warn: true}\n','counter: 3\n','counter: [state, x]\n','counter:\n',
  ]) { page(invalid);const result=invoke();assert.equal(result.status,1,invalid);assert.match(result.stderr,/invalid page counter/); }
  page('counter: {api: state, field: x}\nbadge:\n  dagu_runs: {status: waiting, labels: [x]}\n');
  const result=invoke();assert.equal(result.status,1);assert.match(result.stderr,/badge or counter, not both/);
}));

test('a page may ask for a place beside the agent conversation; any other placement is refused',()=>fixture(({put,run})=>{
  put('.copier-answers.ext-alpha.yml','_src_path: fixture\n');
  put('extensions/alpha/panel/notes.html','<!doctype html>');
  const page=text=>put('extensions/alpha/pages/notes.yaml',`name: Notes\nurl: /extensions/alpha/panel/notes.html\n${text}`);
  const invoke=()=>run(['node','-e','console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").inventory([])))']);
  page('beside: agent\nvisible: {api: status, field: ready}\n');
  let result=invoke();assert.equal(result.status,0,result.stderr);
  const [listed]=JSON.parse(result.stdout)[0].pages;
  assert.equal(listed.beside,'agent');assert.deepEqual(listed.visible,{url:'/api/ext/alpha/status',field:'ready'});
  page('');result=invoke();assert.equal(result.status,0,result.stderr);assert.equal('beside' in JSON.parse(result.stdout)[0].pages[0],false);
  for (const invalid of ['beside: bots\n','beside: true\n','beside: [agent]\n','beside: ""\n','beside:\n']) {
    page(invalid);result=invoke();assert.equal(result.status,1,invalid);assert.match(result.stderr,/invalid page placement/);
  }
}));

test('a confined extension apply explains an older connector service; other errors are unchanged',()=>fixture(async({root,env})=>{
  const port=String(20000+(process.pid+7)%20000),socket=`/tmp/fyso-connectors-${port}.sock`;
  let answer;
  const server=require('node:http').createServer((req,res)=>{req.resume();req.on('end',()=>{res.writeHead(answer.status,{'Content-Type':'application/json'});res.end(JSON.stringify(answer.body));});});
  fs.rmSync(socket,{force:true});
  await new Promise(resolve=>server.listen(socket,resolve));
  // Asynchronous: the fixture server answers in this same process.
  const apply=()=>new Promise(resolve=>{
    const child=spawn(process.execPath,['framework/scripts/ext.cjs','apply','update','demo'],{cwd:root,env:{...env,FYSO_CONFINED:'fixture',FYSO_HTTP_PORT:port}});
    let stdout='',stderr='';child.stdout.on('data',d=>{stdout+=d;});child.stderr.on('data',d=>{stderr+=d;});
    child.on('close',code=>resolve({code,stdout,stderr}));
  });
  try {
    answer={status:404,body:{error:'notFound'}};
    let result=await apply();
    assert.equal(result.code,1);
    assert.match(result.stderr,/connector service is running an older version/);
    assert.match(result.stderr,/restart connector-setup/);assert.match(result.stderr,/mise run down && mise run up/);
    answer={status:500,body:{error:'extensionApplyFailed'}};
    result=await apply();
    assert.equal(result.code,1);assert.equal(result.stderr,'error: extensionApplyFailed\n');
    answer={status:404,body:{error:'other'}};
    result=await apply();
    assert.equal(result.stderr,'error: other\n','only the service\'s unknown-path answer means an older service');
    answer={status:200,body:{id:'demo',mode:'update',changed:false}};
    result=await apply();
    assert.equal(result.code,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),answer.body);
  } finally {await new Promise(resolve=>server.close(resolve));fs.rmSync(socket,{force:true});}
}));

test('native Windows launches the Biz stdio MCP through the extension runner without Bash',()=>fixture(({root,put,run})=>{
  const config={type:'stdio',command:'framework/scripts/run-ext.sh',args:['biz','--','node','extensions/biz/mcp-proxy.cjs']};
  const other={...config,command:'custom'};
  const project={...config,args:[...config.args,'project']};
  const extra={...config,args:[...config.args,'folder with spaces','--json'],env:{KEY:'${TOKEN}'}};
  put('project/mcp.json',JSON.stringify({mcpServers:{project}}));
  put('extensions/biz/mcp.json',JSON.stringify({mcpServers:{'fyso-biz':config,other,extra}}));
  put('extensions/biz/mcp-proxy.cjs',`
    const input = require('node:fs').readFileSync(0,'utf8');
    const {id,method} = JSON.parse(input);
    if (method !== 'initialize' || process.env.UNDECLARED) process.exit(2);
    console.log(JSON.stringify({jsonrpc:'2.0',id,result:{capabilities:{tools:{}}}}));
  `);
  const load=()=>JSON.parse(fs.readFileSync(path.join(root,'.mcp.json'))).mcpServers;
  const generate=windows=>run(['node','-e',`require('./framework/scripts/mcp-config.cjs').write({windows:${windows}})`]);
  assert.equal(generate(false).status,0);
  assert.deepEqual(load()['fyso-biz'],config);
  const result=generate(true);
  assert.equal(result.status,0,result.stderr);
  const server=load()['fyso-biz'];
  assert.deepEqual(server,{type:'stdio',command:'mise',args:['exec','--','node','framework/scripts/extensions.cjs','run',...config.args]});
  assert.deepEqual(load().other,other);
  assert.deepEqual(load().project,project);
  assert.deepEqual(load().extra,{...server,args:[...server.args,'folder with spaces','--json'],env:extra.env});
  const reply=run([server.command,...server.args],{UNDECLARED:'not for the proxy'},JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize'}));
  assert.equal(reply.status,0,reply.stderr);
  assert.deepEqual(JSON.parse(reply.stdout),{jsonrpc:'2.0',id:1,result:{capabilities:{tools:{}}}});
}));

test('a herdr key left in an installed extension page is ignored, whatever it holds (D129)',()=>fixture(({put,run})=>{
  put('.copier-answers.ext-biz.yml','_src_path: fixture\n');
  put('extensions/biz/panel/index.html','<!doctype html>');
  const page=extra=>put('extensions/biz/pages/overview.yaml',`name: Biz\nurl: /extensions/biz/panel/index.html\n${extra}`);
  const invoke=()=>run(['node','-e','console.log(JSON.stringify(require("./framework/scripts/extensions.cjs").inventory([])))']);
  page('');let result=invoke();assert.equal(result.status,0,result.stderr);
  const plain=JSON.parse(result.stdout)[0].pages;
  // Without the mod folder, with it, and values the earlier contract refused: the same page as without the key.
  for (const [extra,files] of [['herdr: herdr/overview\n',[]],['herdr: herdr/overview\n',['mod.json','main.js']],['herdr: ../x\n',[]],['herdr: true\n',[]]]) {
    for (const file of files) put(`extensions/biz/herdr/overview/${file}`,'{}');
    page(extra);result=invoke();assert.equal(result.status,0,result.stderr);
    assert.deepEqual(JSON.parse(result.stdout)[0].pages,plain,extra);
  }
}));
