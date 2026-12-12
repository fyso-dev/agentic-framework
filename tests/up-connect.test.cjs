const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const source=path.resolve(__dirname,'../template/framework/scripts/up.sh');
// The real up.sh with every step it calls stubbed, so only its own control flow runs.
function start({running, hook, restore, check, busyAuth=false, appOnAuthPort=false}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-up-'));
  const put=(file,text,mode=0o644)=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text,{mode});};
  try {
    put('framework/scripts/up.sh',fs.readFileSync(source,'utf8'),0o755);
    put('framework/scripts/lib.sh',[
      'fail() { printf "error: %s\\n" "$*" >&2; exit 1; }',
      'require_env() { :; }', 'web_scheme() { echo http; }', `shared_login() { return ${busyAuth||appOnAuthPort?1:0}; }`,
      `stack_running() { return ${running?0:1}; }`, `block_ports() { echo ${busyAuth?'8499':''}; }`, `port_in_use() { return ${busyAuth?0:1}; }`,
      'pc() { :; }', 'web_origin() { echo "http://$1.test"; }', '',
    ].join('\n'));
    for (const name of ['mcp-config','extensions','panel-data','managed-mcp','connector-preferences','app-access']) put(`framework/scripts/${name}.cjs`,'');
    for (const name of ['bots','health','restore','install-web-auth']) put(`framework/scripts/${name}.sh`,'#!/usr/bin/env bash\nexit 0\n',0o755);
    put('framework/scripts/connect-extensions.sh',`#!/usr/bin/env bash\necho "connect ran"\n${hook}\n`,0o755);
    put('bin/curl','#!/bin/sh\nexit 0\n',0o755);
    if (restore) {
      put('framework/scripts/restore.sh',`#!/usr/bin/env bash\necho restoring\n${restore}\n`,0o755);
      put('framework/scripts/bots.sh',`#!/usr/bin/env bash\nif [ "$1" = check ]; then echo checking; ${check}; fi\n`,0o755);
      if (running) put('.data/omb/.fyso-restoring','');
    } else put('.data/omb/.fyso-restored','');
    if(appOnAuthPort) put('project/apps/saludos/Caddyfile','  reverse_proxy 127.0.0.1:8499\n');
    const ambient=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('FYSO_')));
    const env={...ambient,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH,FYSO_DATA:path.join(root,'.data'),FYSO_CONFINE:'off',FYSO_AUTH_PORT:'8499',FYSO_DAGU_PORT:'1',FYSO_ADMIN_USER:'admin',FYSO_ADMIN_PASSWORD:'x'};
    return spawnSync('bash',['framework/scripts/up.sh'],{cwd:root,env,encoding:'utf8',timeout:20000});
  } finally {fs.rmSync(root,{recursive:true,force:true});}
}
for (const running of [false,true]) {
  const when=running?'already running':'fresh start';
  test(`${when}: a failed extension connection is reported and the start still succeeds`,()=>{
    const result=start({running,hook:'echo "Fyso Biz: managed teams failed: remote_error" >&2; exit 1'});
    assert.equal(result.status,0,result.stderr);
    assert.match(result.stdout,/connect ran/);
    assert.match(result.stderr,/Fyso Biz: managed teams failed: remote_error/,"the hook's own error stays visible");
    assert.match(result.stderr,/warning: an extension's connection step failed/);
    assert.match(result.stdout,running?/Already running/:/Panel +http:\/\/panel\.test/);
  });
  test(`${when}: a successful connection prints no warning`,()=>{
    const result=start({running,hook:'exit 0'});
    assert.equal(result.status,0,result.stderr);
    assert.doesNotMatch(result.stderr,/warning/);
  });
}

test('a listener on the local login port gets an actionable preflight failure',()=>{
  const result=start({running:false,hook:'exit 0',busyAuth:true});
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/web login port 8499 is in use \(port_base \+ 9\)/);
  assert.match(result.stderr,/project-local Unix socket/);
  assert.doesNotMatch(result.stdout,/Starting/);
});

test('an app proxy using the reserved login port gets a preflight warning while stopped',()=>{
  const result=start({running:false,hook:'exit 0',appOnAuthPort:true});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stderr,/project\/apps\/saludos\/Caddyfile routes to the reserved web login port 8499/);
});

for (const running of [false,true]) {
  test(`initial team must be applied and verified before success (running=${running})`,()=>{
    const applyFailure=start({running,hook:'exit 0',restore:'exit 21',check:'exit 0'});
    assert.equal(applyFailure.status,21,applyFailure.stderr);
    assert.doesNotMatch(applyFailure.stdout,/checking|connect ran/);
    const checkFailure=start({running,hook:'exit 0',restore:'exit 0',check:'exit 22'});
    assert.equal(checkFailure.status,22,checkFailure.stderr);
    assert.doesNotMatch(checkFailure.stdout,/connect ran/);
    const complete=start({running,hook:'exit 0',restore:'exit 0',check:'exit 0'});
    assert.equal(complete.status,0,complete.stderr);
    assert.match(complete.stdout,/restoring[\s\S]*checking[\s\S]*connect ran/);
  });
}
