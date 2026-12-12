// D115 from the Herdr shell's own flow against a real gateway (tests/auth-mode-gateway.cjs): the mod's
// project.js, as main.js calls it, with the mod installed under a temporary Herdr app home. Its
// `session()` runs `mise exec -- env … node <app home>/mods/fyso/session.mjs` and its `api()` runs
// services.mjs the same way; the panel's /api/session and OpenMausBot (the omb host, as the chat and
// the native screens reach it) are read through that same flow with the same cookie jar.
// Only the Herdr runtime ("herdr": appHome, exec, files) is a stand-in, and `mise exec` just runs
// the command. Set FYSO_TEST_CADDY to the pinned caddy binary; the tests skip without one.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const {pathToFileURL}=require('node:url');
const {gateway,available,PASSWORD}=require('./auth-mode-gateway.cjs');
const modDir=path.resolve(__dirname,'../installer/herdr/mods/fyso');
const skip=!available||spawnSync('curl',['--version']).status!==0;

/** What the browser does with the Biz authorization page: back to the loopback redirect with a code. */
const BROWSER="const u=new URL(process.argv[1]);const r=new URL(u.searchParams.get('redirect_uri'));const st=u.searchParams.get('state');r.searchParams.set('code','code-'+st);r.searchParams.set('state',st);fetch(r).then(x=>x.text(),()=>process.exit(1));";

/**
 * A Herdr app home with the mod installed as install.sh does (mods/fyso), the "herdr" runtime module,
 * a `mise` that runs `exec --` commands and records being asked for the local password
 * (`mise run -q web-auth:password`), and a browser that signs in to Biz.
 */
async function herdrApp(port) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-herdr-flow-'));
  fs.cpSync(modDir,path.join(dir,'mods/fyso'),{recursive:true});
  const bin=path.join(dir,'bin');fs.mkdirSync(bin);
  const marker=path.join(dir,'password-read'), opened=path.join(dir,'opened');
  fs.writeFileSync(path.join(bin,'mise'),`#!/bin/sh\nif [ "$1" = exec ]; then shift; [ "$1" = -- ] && shift; exec "$@"; fi\necho read >> "${marker}"\necho ${PASSWORD}\n`,{mode:0o755});
  for (const name of ['open','xdg-open']) fs.writeFileSync(path.join(bin,name),`#!/bin/sh\necho "$1" >> "${opened}"\nexec "${process.execPath}" -e ${JSON.stringify(BROWSER)} "$1"\n`,{mode:0o755});
  // The project's mise environment as session.mjs and services.mjs see it.
  // Not the test's own environment: its unrelated credentials would be redacted from the answers.
  const env={HOME:dir,PATH:`${bin}:${process.env.PATH}`,LANG:'en',FYSO_BIZ_URL:'https://biz.test'};
  const runtime=path.join(dir,'node_modules/herdr');fs.mkdirSync(runtime,{recursive:true});
  fs.writeFileSync(path.join(runtime,'package.json'),JSON.stringify({name:'herdr',main:'index.js'}));
  fs.writeFileSync(path.join(runtime,'index.js'),`const {spawn}=require('node:child_process');const fs=require('node:fs');
const env=${JSON.stringify(env)};
exports.appHome=()=>${JSON.stringify(dir)};
exports.exec=(command,argv,{cwd,timeout}={})=>new Promise((resolve)=>{
  const child=spawn(command,argv,{cwd,env,stdio:['ignore','pipe','pipe']});
  let stdout='',stderr='';child.stdout.on('data',c=>stdout+=c);child.stderr.on('data',c=>stderr+=c);
  const timer=timeout?setTimeout(()=>child.kill(),timeout):null;
  child.on('close',(code)=>{if (timer) clearTimeout(timer);resolve({code,stdout,stderr});});
});
exports.readTextFile=async(file)=>fs.readFileSync(file,'utf8');
exports.writeTextFile=async(file,text)=>fs.writeFileSync(file,text,{mode:0o600});
`);
  const mod=await import(pathToFileURL(path.join(dir,'mods/fyso/project.js')).href);
  const project={id:'env-1',folder:dir,panelUrl:`http://panel.t.localhost:${port}`};
  const jar=mod.sessionJar(project);
  return {
    dir,mod,project,jar,
    passwordRead:()=>fs.existsSync(marker),
    opened:()=>fs.existsSync(opened)?fs.readFileSync(opened,'utf8').split('\n').filter(Boolean):[],
    adminCookie:()=>{
      fs.mkdirSync(path.dirname(jar),{recursive:true,mode:0o700});
      fs.writeFileSync(jar,'# Netscape HTTP Cookie File\n.t.localhost\tTRUE\t/\tFALSE\t0\ttinyauth-session-abc\tadmin-session\n',{mode:0o600});
    },
    /** The panel's /api/session and OpenMausBot's view of the person, through the mod's api(). */
    who:async()=>{
      const session=await mod.api(project,'GET','/api/session');
      const omb=await mod.api(project,'GET','/api/bots',{host:'omb'});
      return {session,omb,sessionUser:session.json?.auth?.username,ombUser:omb.json?.headers?.['remote-user']};
    },
  };
}

test('Herdr flow, local environment (no Biz): the mod signs in with the project password and /api/session is Admin',{skip},()=>gateway({mode:null,extension:false},async({port})=>{
  const app=await herdrApp(port);
  try {
    const out=await app.mod.session(app.project,'sign-in');
    assert.equal(out.state,'unmanaged',JSON.stringify(out));
    assert.ok(app.passwordRead(),'a local environment uses the project password');
    const {session,sessionUser}=await app.who();
    assert.equal(session.status,200);assert.equal(sessionUser,'admin');
  } finally {fs.rmSync(app.dir,{recursive:true,force:true});}
}));

test('Herdr flow, managed environment: the Admin cookie is rejected, the Biz sign-in gives /api/session and OpenMausBot the same subject, and switching account changes both',{skip},()=>gateway({mode:'managed',extension:true,browser:'ana'},async({port,seen,state})=>{
  const app=await herdrApp(port);
  try {
    app.adminCookie();
    const before=await app.who();
    assert.equal(before.session.status,401,'the Admin cookie is not a session');assert.equal(before.omb.status,401);
    assert.notEqual((await app.mod.session(app.project,'status')).state,'signed-in');
    const out=await app.mod.session(app.project,'sign-in');
    assert.equal(out.result,'signed-in',JSON.stringify(out));assert.equal(out.state,'signed-in');
    assert.equal(app.opened().length,1);assert.match(app.opened()[0],/^https:\/\/biz\.test\/oauth\/authorize\?/);
    assert.equal(app.passwordRead(),false,'a managed environment never reads the local password');
    const ana=await app.who();
    assert.equal(ana.sessionUser,'biz|sub-ana');assert.equal(ana.session.json.auth.email,'ana@example.com');
    assert.equal(ana.ombUser,ana.sessionUser,'OpenMausBot runs as the /api/session subject');
    assert.equal((await app.mod.session(app.project,'sign-out')).result,'signed-out');
    assert.equal((await app.who()).session.status,401);
    state.browser='bruno';
    assert.equal((await app.mod.session(app.project,'sign-in')).result,'signed-in');
    const bruno=await app.who();
    assert.equal(bruno.sessionUser,'biz|sub-bruno');assert.equal(bruno.ombUser,'biz|sub-bruno');
    assert.deepEqual(seen.login,[],'the web login is never asked');
  } finally {fs.rmSync(app.dir,{recursive:true,force:true});}
}));

test('Herdr flow, managed environment: expired Biz consent shows expired, and signing in again renews it in the browser',{skip},()=>gateway({mode:'managed',extension:true,browser:'ana'},async({port,state})=>{
  const app=await herdrApp(port);
  try {
    assert.equal((await app.mod.session(app.project,'sign-in')).state,'signed-in');
    state.reauthorize.add('ana');
    assert.equal((await app.mod.session(app.project,'status')).state,'expired');
    // The recovery click: never "already" on the stale cookie, a new authorization in the browser.
    const out=await app.mod.session(app.project,'sign-in');
    assert.equal(out.result,'signed-in',JSON.stringify(out));assert.equal(out.state,'signed-in');
    assert.equal(app.opened().length,2,'the browser opens again to renew the consent');
    assert.equal((await app.who()).sessionUser,'biz|sub-ana');
    assert.equal(app.passwordRead(),false);
  } finally {fs.rmSync(app.dir,{recursive:true,force:true});}
}));

test('Herdr flow, managed environment: a denied account can switch to an authorized one, which gets its own identity and permissions',{skip},()=>gateway({mode:'managed',extension:true,browser:'bruno'},async({port,state})=>{
  const app=await herdrApp(port);
  try {
    state.denied.add('bruno');
    assert.equal((await app.mod.session(app.project,'sign-in')).state,'no-access');
    state.browser='ana';
    const out=await app.mod.session(app.project,'sign-in');
    assert.equal(out.result,'signed-in',JSON.stringify(out));assert.equal(out.state,'signed-in');
    assert.deepEqual(out.capabilities,['app:panel'],'the new account brings its own permissions');
    const ana=await app.who();
    assert.equal(ana.sessionUser,'biz|sub-ana');assert.equal(ana.ombUser,'biz|sub-ana');
    assert.equal(app.passwordRead(),false);
  } finally {fs.rmSync(app.dir,{recursive:true,force:true});}
}));
