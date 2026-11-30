const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const source=path.resolve(__dirname,'../template/framework/scripts/up.sh');
// The real up.sh with every step it calls stubbed, so only its own control flow runs.
function start({running, hook}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-up-'));
  const put=(file,text,mode=0o644)=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text,{mode});};
  try {
    put('framework/scripts/up.sh',fs.readFileSync(source,'utf8'),0o755);
    put('framework/scripts/lib.sh',[
      'fail() { printf "error: %s\\n" "$*" >&2; exit 1; }',
      'require_env() { :; }', 'web_scheme() { echo http; }', 'shared_login() { return 0; }',
      `stack_running() { return ${running?0:1}; }`, 'block_ports() { :; }', 'port_in_use() { return 1; }',
      'pc() { :; }', 'web_origin() { echo "http://$1.test"; }', '',
    ].join('\n'));
    for (const name of ['mcp-config','extensions','panel-data','managed-mcp','connector-preferences','app-access']) put(`framework/scripts/${name}.cjs`,'');
    for (const name of ['bots','health','restore']) put(`framework/scripts/${name}.sh`,'#!/usr/bin/env bash\nexit 0\n',0o755);
    put('framework/scripts/connect-extensions.sh',`#!/usr/bin/env bash\necho "connect ran"\n${hook}\n`,0o755);
    put('bin/curl','#!/bin/sh\nexit 0\n',0o755);
    put('.data/omb/.fyso-restored','');
    const ambient=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('FYSO_')));
    const env={...ambient,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH,FYSO_DATA:path.join(root,'.data'),FYSO_CONFINE:'off',FYSO_DAGU_PORT:'1',FYSO_ADMIN_USER:'admin',FYSO_ADMIN_PASSWORD:'x'};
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
