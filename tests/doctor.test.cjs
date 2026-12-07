const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');

for(const [state,expected] of [['stopped',0],['running',0],['degraded',1]]) {
  test(`doctor checks connector readiness when the stack is ${state}`,t=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-doctor-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const scripts=path.join(root,'framework/scripts');
    const bin=path.join(root,'bin');
    fs.mkdirSync(scripts,{recursive:true});
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(root,'omb'));
    fs.writeFileSync(path.join(root,'omb/environment-id'),'test-instance');
    fs.copyFileSync(path.join(__dirname,'../template/framework/scripts/doctor.sh'),path.join(scripts,'doctor.sh'));
    fs.writeFileSync(path.join(scripts,'lib.sh'),`
      stack_running() { [ "$DOCTOR_STATE" != stopped ]; }
      block_ports() { echo 8400; }
      port_in_use() { return 1; }
      connector_setup_socket() { echo "$FYSO_DATA/connector.sock"; }
    `);
    function executable(dir,name,body) {
      fs.writeFileSync(path.join(dir,name),'#!/usr/bin/env bash\n'+body,{mode:0o755});
    }
    executable(scripts,'health.sh',`
      if [ "$1" = connector-setup ]; then
        echo connector >> "$FYSO_DATA/probes"
        [ "$DOCTOR_STATE" = running ]
      fi
    `);
    executable(scripts,'bots.sh','exit 0');
    for(const name of ['dagu','caddy','process-compose','sops','claude']) executable(bin,name,'exit 0');
    for(const name of ['codex','pi']) executable(bin,name,'exit 1');
    executable(bin,'openmausbot',`echo '{"server":{"environmentId":"test-instance"}}'`);
    executable(bin,'node',`if [ "$1" = -e ]; then cat >/dev/null; echo test-instance; fi`);
    const result=spawnSync('bash',['framework/scripts/doctor.sh'],{
      cwd:root,encoding:'utf8',env:{
        PATH:`${bin}:${process.env.PATH}`,DOCTOR_STATE:state,FYSO_DATA:root,
        FYSO_ADMIN_PASSWORD:'fixture',FYSO_AUTH_USERS:'fixture',FYSO_OMB_PORT:'8410',
        FYSO_DAGU_PORT:'8411',OPENMAUSBOT_URL:'http://127.0.0.1:8410',
      },
    });
    assert.equal(result.status,expected,result.stdout+result.stderr);
    assert.equal(fs.existsSync(path.join(root,'probes')),state!=='stopped');
    if(state==='degraded') assert.match(result.stdout,/Composio setup service unavailable.*connector\.sock/);
  });
}
