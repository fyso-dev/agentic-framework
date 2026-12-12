const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');

// D115: a managed environment needs exactly one extension session slot; a bad mode is a failure.
const cases=[['stopped',0],['running',0],['degraded',1],
  ['stopped',1,'managed',0,/FYSO_AUTH_MODE=managed needs exactly one extension with a session/],
  ['stopped',0,'managed',1,/access is managed by an extension/],
  ['stopped',1,'admin',0,/FYSO_AUTH_MODE must be local or managed/]];
for(const [state,expected,authMode,sessions,output] of cases) {
  test(`doctor checks connector readiness when the stack is ${state}${authMode?` (auth mode ${authMode}, ${sessions} session slot)`:''}`,t=>{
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
      auth_mode() { case "\${DOCTOR_AUTH_MODE:-local}" in local|managed) printf %s "\${DOCTOR_AUTH_MODE:-local}" ;; *) printf 'error: FYSO_AUTH_MODE must be local or managed, not "%s"\n' "$DOCTOR_AUTH_MODE" >&2; exit 1 ;; esac; }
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
    for(let i=0;i<(sessions||0);i++){fs.mkdirSync(path.join(root,`extensions/e${i}`),{recursive:true});fs.writeFileSync(path.join(root,`extensions/e${i}/session.caddy`),'');}
    const result=spawnSync('bash',['framework/scripts/doctor.sh'],{
      cwd:root,encoding:'utf8',env:{
        PATH:`${bin}:${process.env.PATH}`,DOCTOR_STATE:state,FYSO_DATA:root,FYSO_ROOT:root,
        ...(authMode&&{DOCTOR_AUTH_MODE:authMode}),
        FYSO_ADMIN_PASSWORD:'fixture',FYSO_AUTH_USERS:'fixture',FYSO_OMB_PORT:'8410',
        FYSO_DAGU_PORT:'8411',OPENMAUSBOT_URL:'http://127.0.0.1:8410',
      },
    });
    assert.equal(result.status,expected,result.stdout+result.stderr);
    assert.equal(fs.existsSync(path.join(root,'probes')),state!=='stopped');
    if(output) assert.match(result.stdout,output);
    if(state==='degraded') assert.match(result.stdout,/Composio setup service unavailable.*connector\.sock/);
  });
}
