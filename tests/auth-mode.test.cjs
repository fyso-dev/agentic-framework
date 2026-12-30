// D115: one authority per environment, enforced by the gateway. Direct requests against a real
// Caddy with the template's Caddyfile (tests/auth-mode-gateway.cjs). Set FYSO_TEST_CADDY to the
// pinned caddy binary; the tests skip without one.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const {gateway,request,available,caddy,template,ADMIN}=require('./auth-mode-gateway.cjs');
const BIZ='fyso_biz_profile=ana', BIZ_OTHER='fyso_biz_profile=bruno';

test('an unknown mode does not start a gateway',{skip:!available},()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-auth-mode-'));
  try {
    fs.cpSync(path.join(template,'framework/caddy'),path.join(root,'framework/caddy'),{recursive:true});
    const r=spawnSync(caddy,['adapt','--config',path.join(template,'Caddyfile'),'--adapter','caddyfile'],
      {env:{...process.env,FYSO_ROOT:root,FYSO_AUTH_MODE:'admin',FYSO_WEB_DOMAIN:'t.localhost',FYSO_HTTP_PORT:'1',FYSO_DATA:root},encoding:'utf8'});
    assert.notEqual(r.status,0);
    assert.match(r.stderr,/fyso_auth_site_admin|fyso_identity_admin/);
  } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('local mode (no Biz): the local account still opens the panel and OpenMausBot',{skip:!available},()=>gateway({mode:null,extension:false},async({port,seen,panel,omb,auth})=>{
  const mode=await request(port,panel,{path:'/.well-known/fyso-auth'});
  assert.equal(mode.status,200);assert.deepEqual(JSON.parse(mode.body),{version:1,mode:'local'});
  const signedOut=await request(port,panel);
  assert.equal(signedOut.status,302);assert.match(signedOut.headers.location,/auth\.t\.localhost:\d+\/login/);
  const page=await request(port,panel,{headers:{Cookie:ADMIN}});
  assert.equal(page.status,200);assert.match(page.body,/panel/);
  const session=await request(port,panel,{path:'/api/session',headers:{Cookie:ADMIN}});
  assert.equal(JSON.parse(session.body).auth.username,'admin');
  const chat=await request(port,omb,{path:'/api/bots',headers:{Cookie:ADMIN}});
  assert.equal(chat.status,200);
  const got=JSON.parse(chat.body).headers;
  assert.equal(got['remote-user'],'admin');assert.equal(got.authorization,'Bearer omb-token');
  assert.ok(!(got.cookie||'').includes('tinyauth-session'),'the web session never reaches an app');
  const login=await request(port,auth,{path:'/'});
  assert.equal(login.status,200);assert.equal(login.body,'local login page');
  assert.ok(seen.login.includes('GET /api/auth/caddy'));
}));

test('local mode keeps the explicit setting too',{skip:!available},()=>gateway({mode:'local',extension:false},async({port,panel})=>{
  assert.equal(JSON.parse((await request(port,panel,{path:'/.well-known/fyso-auth'})).body).mode,'local');
  assert.equal((await request(port,panel,{headers:{Cookie:ADMIN}})).status,200);
}));

test('managed mode: an existing Admin cookie opens neither the panel nor OpenMausBot',{skip:!available},()=>gateway({mode:'managed',extension:true},async({port,seen,panel,omb,auth})=>{
  const mode=await request(port,panel,{path:'/.well-known/fyso-auth'});
  assert.deepEqual(JSON.parse(mode.body),{version:1,mode:'managed'});
  const page=await request(port,panel,{headers:{Cookie:ADMIN}});
  assert.equal(page.status,303);assert.equal(page.headers.location,'/extensions/biz/sign-in','a navigation goes to the extension sign-in, never the local login');
  assert.equal((await request(port,panel,{path:'/api/session',headers:{Cookie:ADMIN}})).status,401);
  assert.equal((await request(port,panel,{path:'/api/dagu/dags',headers:{Cookie:ADMIN}})).status,401);
  assert.equal((await request(port,panel,{path:'/api/panel-access',headers:{Cookie:ADMIN}})).status,401);
  assert.notEqual((await request(port,omb,{path:'/api/bots',headers:{Cookie:ADMIN}})).status,200);
  assert.notEqual((await request(port,omb,{path:'/',headers:{Cookie:ADMIN}})).status,200);
  // No local login through the gateway: its page sends people to the panel, its API is gone.
  const loginPage=await request(port,auth,{path:'/login'});
  assert.equal(loginPage.status,303);assert.match(loginPage.headers.location,/^http:\/\/panel\.t\.localhost:\d+\/$/);
  assert.equal((await request(port,auth,{method:'POST',path:'/api/user/login',body:'{}'})).status,404);
  assert.equal((await request(port,auth,{path:'/api/auth/caddy'})).status,404);
  const forged=await request(port,panel,{path:'/api/session',headers:{Cookie:ADMIN,'Remote-User':'admin','X-Fyso-Session-Public':'biz'}});
  assert.equal(forged.status,401);
  assert.deepEqual(seen.login,[],'the web login is never asked in managed mode');
}));

test('managed mode: the Biz session opens the panel and OpenMausBot under the same subject',{skip:!available},()=>gateway({mode:'managed',extension:true},async({port,seen,panel,omb})=>{
  const session=await request(port,panel,{path:'/api/session',headers:{Cookie:`${BIZ}; ${ADMIN}`}});
  assert.equal(session.status,200);assert.match(session.headers['content-type'],/application\/json/);
  assert.deepEqual(JSON.parse(session.body),{mode:'managed',auth:{authenticated:true,providerId:'managed',username:'biz|sub-ana',name:'Ana "A" \\ Diaz',email:'ana@example.com'}});
  assert.equal((await request(port,panel,{headers:{Cookie:BIZ}})).status,200);
  const chat=await request(port,omb,{path:'/api/bots',headers:{Cookie:`${BIZ}; ${ADMIN}`}});
  assert.equal(chat.status,200);
  const got=JSON.parse(chat.body).headers;
  assert.equal(got['remote-user'],'biz|sub-ana');assert.equal(got['remote-email'],'ana@example.com');
  assert.ok(!(got.cookie||'').includes('tinyauth-session'),'a local cookie never travels with a managed session');
  // Switching account: another Biz session is another identity, nothing of the previous one.
  const other=JSON.parse((await request(port,panel,{path:'/api/session',headers:{Cookie:BIZ_OTHER}})).body).auth;
  assert.equal(other.username,'biz|sub-bruno');assert.equal(other.email,'');
  // The native token (Herdr remote, D113) is the same subject; a bad one is not rescued by a local cookie.
  const bearer=await request(port,omb,{path:'/api/bots',headers:{Authorization:'Bearer good-token'}});
  assert.equal(JSON.parse(bearer.body).headers['remote-user'],'biz|sub-ana');
  assert.equal((await request(port,omb,{path:'/api/bots',headers:{Authorization:'Bearer stolen',Cookie:ADMIN}})).status,401);
  // Signing out ends the extension's session, never the web login's.
  const out=await request(port,panel,{method:'POST',path:'/api/session/logout',headers:{Cookie:BIZ}});
  assert.equal(out.status,204);assert.ok(seen.ext.includes('POST /profile/logout'));
  assert.deepEqual(seen.login,[]);
}));

test('managed mode: only the extension own sign-in routes pass without a person',{skip:!available},()=>gateway({mode:'managed',extension:true},async({port,panel,omb})=>{
  const status=await request(port,panel,{path:'/api/ext/biz/profile/status'});
  assert.equal(status.status,200);assert.deepEqual(JSON.parse(status.body),{connected:false});
  assert.equal((await request(port,panel,{path:'/extensions/biz/sign-in'})).status,200);
  // The extension cannot open another extension's routes, another host, or escape its prefix.
  assert.equal((await request(port,panel,{path:'/api/claims-other'})).status,401);
  assert.equal((await request(port,omb,{path:'/api/ext/biz/profile/status'})).status,401);
  assert.equal((await request(port,panel,{path:'/api/ext/biz/profile/status/../../../dagu/dags'})).status,401);
  assert.equal((await request(port,panel,{path:'/api/ext/biz/profile/status/..%2f..%2f..%2fdagu/dags'})).status,401);
  // A refusal keeps the extension's own answer (its state for the sign-in screen).
  const refused=await request(port,panel,{path:'/api/dagu/dags'});
  assert.equal(refused.status,401);assert.deepEqual(JSON.parse(refused.body),{state:'sign-in'});
}));

test('managed mode without its extension fails closed',{skip:!available},()=>gateway({mode:'managed',extension:false},async({port,seen,panel,omb})=>{
  for (const [host,p] of [[panel,'/'],[panel,'/api/session'],[omb,'/api/bots'],[panel,'/api/ext/biz/profile/status']]) {
    const r=await request(port,host,{path:p,headers:{Cookie:ADMIN,'X-Fyso-Session-Public':'biz'}});
    assert.equal(r.status,401,`${host}${p}`);
  }
  assert.equal((await request(port,panel,{method:'POST',path:'/api/session/logout'})).status,401);
  assert.deepEqual(seen.login,[]);
}));

// The readiness check doctor and the Windows start run (up-windows.ps1) against the running gateway:
// in managed mode the extension sends a signed-out page to its sign-in with 303 See Other.
function checkWebAuth(port,mode) {
  const script=require('node:path').join(__dirname,'../template/framework/scripts/check-web-auth.cjs');
  const env={...process.env,FYSO_HTTP_PORT:String(port),FYSO_WEB_DOMAIN:'t.localhost',FYSO_ADMIN_USER:'admin',FYSO_ADMIN_PASSWORD:'not-the-password',FYSO_AUTH_MODE:mode};
  return new Promise(resolve=>require('node:child_process').execFile(process.execPath,[script],{env},(error,stdout,stderr)=>resolve({code:error?error.code:0,stdout,stderr})));
}

test('the readiness check passes against a healthy managed gateway (303 to the Biz sign-in)',{skip:!available},()=>gateway({mode:'managed',extension:true},async({port})=>{
  const out=await checkWebAuth(port,'managed');
  assert.equal(out.code,0,out.stderr);assert.match(out.stdout,/Managed access/);
}));

test('the readiness check passes against a healthy local gateway and refuses a mode mismatch',{skip:!available},()=>gateway({mode:'local',extension:false},async({port})=>{
  const out=await checkWebAuth(port,'local');
  assert.equal(out.code,0,out.stderr);
  const wrong=await checkWebAuth(port,'managed');
  assert.notEqual(wrong.code,0);assert.match(wrong.stderr,/runs in local mode/);
}));

// process-compose restarts the gateway while `health.sh caddy` fails, so it must know both refusals.
function healthCaddy(port,mode) {
  const script=path.join(template,'framework/scripts/health.sh');
  const env={...process.env,FYSO_HTTP_PORT:String(port),FYSO_WEB_DOMAIN:'t.localhost',FYSO_AUTH_MODE:mode};
  return new Promise(resolve=>require('node:child_process').execFile('bash',[script,'caddy'],{env},error=>resolve(error?error.code:0)));
}

test('the gateway health check accepts the sign-in redirect only in managed mode',async()=>{
  let status;
  const server=require('node:http').createServer((req,res)=>res.writeHead(status,{Location:'/extensions/biz/sign-in'}).end());
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const {port}=server.address();
    for (const [mode,answer,healthy] of [
      ['local',401,true],['local',303,false],['local',200,false],
      ['managed',303,true],['managed',401,true],['managed',200,false],['managed',302,false],['managed',502,false],
    ]) {
      status=answer;
      assert.equal(await healthCaddy(port,mode)===0,healthy,`${mode} ${answer}`);
    }
  } finally {server.close();}
});

test('the gateway health check passes against a real managed gateway',{skip:!available},()=>gateway({mode:'managed',extension:true},async({port})=>{
  assert.equal(await healthCaddy(port,'managed'),0);
}));
