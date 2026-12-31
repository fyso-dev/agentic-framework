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

// D130: the doctor says whether an extension may relay MCP calls to this machine.
test('doctor reports the MCP relay as off, enabled or refused',{skip:process.platform==='win32'},t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-doctor-relay-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const scripts=path.join(root,'framework/scripts'),bin=path.join(root,'bin');
  fs.mkdirSync(scripts,{recursive:true}); fs.mkdirSync(bin);
  for(const name of ['doctor.sh','mcp-access.cjs'])
    fs.copyFileSync(path.join(__dirname,'../template/framework/scripts',name),path.join(scripts,name));
  write(path.join(scripts,'lib.sh'),'stack_running() { false; }; block_ports() { :; }; auth_mode() { printf local; }');
  fs.symlinkSync(process.execPath,path.join(bin,'node'));
  const run=()=>spawnSync('bash',['framework/scripts/doctor.sh'],{cwd:root,encoding:'utf8',
    env:{PATH:`${bin}:/usr/bin:/bin`,HOME:root,FYSO_ROOT:root,FYSO_OMB_PORT:'8410'}}).stdout;
  assert.match(run(),/✓ MCP relay is off/);
  write(path.join(root,'extensions/relayfixture/mcp-relay'),'');
  write(path.join(root,'project/mcp-relay.json'),{extension:'relayfixture',level:'operate'});
  assert.match(run(),/✓ MCP relay is enabled for the relayfixture extension/);
  write(path.join(root,'project/mcp-relay.json'),{extension:'relayfixture',level:'manage'});
  assert.match(run(),/✗ MCP relay is refused: .*only the level "operate"/);
});

// Claude Code silently ignores permissions.allow of a folder nobody trusted. The expectations
// below were observed with the Claude Code CLI itself (2.1.357).
const TRUST=path.join(__dirname,'../template/framework/scripts/claude-trust.cjs');
const ALLOW={permissions:{allow:['Bash(ls:*)']}};
function write(file,content) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,typeof content==='string'?content:JSON.stringify(content));
}
const trusted=(...dirs)=>({secret:'do-not-print',projects:Object.fromEntries(dirs.map(d=>[d,{hasTrustDialogAccepted:true}]))});
function fixture(t,{settings=ALLOW,file='settings.json',dir='project'}={}) {
  const base=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'fyso-trust-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const root=path.join(base,dir),home=path.join(base,'home');
  fs.mkdirSync(home,{recursive:true});
  if(settings) write(path.join(root,'.claude',file),settings);
  else fs.mkdirSync(root,{recursive:true});
  const git=(cwd,...args)=>{
    const r=spawnSync('git',['-c','user.email=a@b','-c','user.name=a',...args],{cwd,encoding:'utf8',env:{PATH:process.env.PATH,HOME:home}});
    assert.equal(r.status,0,r.stderr);
  };
  const check=(env={},from=root)=>{
    const r=spawnSync(process.execPath,[TRUST],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:home,USERPROFILE:home,FYSO_ROOT:from,...env}});
    assert.equal(r.status,0,r.stderr);
    assert.equal(r.stderr,'');
    assert.doesNotMatch(r.stdout,/do-not-print/);
    return r.stdout;
  };
  const config=path.join(home,'.claude.json');
  return {base,root,home,config,git,check};
}
const WARNING=/^Claude Code ignores the permissions\.allow rules in \.claude\/settings\.json: .*run 'claude' once in the project folder and accept the trust dialog\n$/;

test('claude trust: warns for allow rules in an untrusted folder, silent once trusted',t=>{
  const f=fixture(t);
  assert.match(f.check(),WARNING); // no config file yet: nobody accepted anything
  write(f.config,trusted(f.base)); // a trusted parent does not cover the project
  assert.match(f.check(),WARNING);
  write(f.config,trusted(f.root));
  assert.equal(f.check(),'');
});

test('claude trust: silent without allow rules, or with settings Claude Code would not load',t=>{
  for(const settings of [null,{permissions:{deny:['Bash(ls:*)'],allow:[]}},{},'{broken','null'])
    assert.equal(fixture(t,{settings}).check(),'');
});

test('claude trust: silent when trust cannot be determined',t=>{
  const f=fixture(t);
  for(const content of ['{broken','null']) { write(f.config,content); assert.equal(f.check(),''); }
  fs.rmSync(f.config); fs.mkdirSync(f.config); // unreadable as a file
  assert.equal(f.check(),'');
});

test('claude trust: follows CLAUDE_CONFIG_DIR and the .config.json that replaces .claude.json',t=>{
  const f=fixture(t),dir=path.join(f.base,'cfg');
  write(f.config,trusted(f.root));
  assert.match(f.check({CLAUDE_CONFIG_DIR:dir}),WARNING);
  assert.equal(f.check({CLAUDE_CONFIG_DIR:''}),'');
  write(path.join(dir,'.claude.json'),trusted(f.root));
  assert.equal(f.check({CLAUDE_CONFIG_DIR:dir}),'');
  write(path.join(dir,'.config.json'),{projects:{}});
  assert.match(f.check({CLAUDE_CONFIG_DIR:dir}),WARNING);
  write(path.join(f.home,'.claude/.config.json'),{projects:{}});
  assert.match(f.check(),WARNING);
});

test('claude trust: resolves symlinks as Claude Code records the folder',{skip:process.platform==='win32'},t=>{
  const f=fixture(t),link=path.join(f.base,'link');
  fs.symlinkSync(f.root,link);
  write(f.config,trusted(f.root));
  assert.equal(f.check({},link),'');
  write(f.config,trusted(link));
  assert.match(f.check({},link),WARNING);
});

test('claude trust: a project inside a repository or a worktree is trusted through its main root',t=>{
  const f=fixture(t,{dir:'repo/sub'}),repo=path.dirname(f.root),tree=path.join(f.base,'tree');
  f.git(repo,'init','-q');
  write(f.config,trusted(f.root));
  assert.match(f.check(),WARNING);
  write(f.config,trusted(repo));
  assert.equal(f.check(),'');
  f.git(repo,'add','-A'); f.git(repo,'commit','-qm','x'); f.git(repo,'worktree','add','-q',tree);
  assert.equal(f.check({},path.join(tree,'sub')),'');
  write(f.config,trusted(tree));
  assert.match(f.check({},path.join(tree,'sub')),WARNING);
});

test('claude trust: settings.local.json needs trust only when git tracks it',t=>{
  const f=fixture(t,{file:'settings.local.json'});
  assert.equal(f.check(),'');
  f.git(f.root,'init','-q');
  assert.equal(f.check(),'');
  f.git(f.root,'add','-f','.claude/settings.local.json');
  assert.match(f.check(),/rules in \.claude\/settings\.local\.json: /);
});

test('claude trust: silent for the home folder, whose trust Claude Code never records',t=>{
  const f=fixture(t,{dir:'home/project'});
  f.git(f.home,'init','-q');
  assert.equal(f.check(),'');
});

test('doctor reports an untrusted folder as a warning, only with Claude Code installed',{skip:process.platform==='win32'},t=>{
  const f=fixture(t),scripts=path.join(f.root,'framework/scripts'),bin=path.join(f.base,'bin');
  fs.mkdirSync(scripts,{recursive:true}); fs.mkdirSync(bin);
  for(const name of ['doctor.sh','claude-trust.cjs'])
    fs.copyFileSync(path.join(__dirname,'../template/framework/scripts',name),path.join(scripts,name));
  write(path.join(scripts,'lib.sh'),'stack_running() { false; }; block_ports() { :; }; auth_mode() { printf local; }');
  fs.symlinkSync(process.execPath,path.join(bin,'node'));
  const run=()=>spawnSync('bash',['framework/scripts/doctor.sh'],{cwd:f.root,encoding:'utf8',
    env:{PATH:`${bin}:/usr/bin:/bin`,HOME:f.home,FYSO_ROOT:f.root,FYSO_OMB_PORT:'8410'}}).stdout;
  assert.doesNotMatch(run(),/permissions\.allow/);
  write(path.join(bin,'claude'),'#!/usr/bin/env bash\nexit 0\n'); fs.chmodSync(path.join(bin,'claude'),0o755);
  assert.match(run(),/^ {2}! Claude Code ignores the permissions\.allow rules/m);
});

test('the Windows doctor runs the same trust check',()=>{
  const ps1=fs.readFileSync(path.join(__dirname,'../template/framework/scripts/doctor-windows.ps1'),'utf8');
  assert.match(ps1,/Get-Command claude[\s\S]*claude-trust\.cjs/);
});
