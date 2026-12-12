// D115 through the clients' own entry points against a real gateway (tests/auth-mode-gateway.cjs):
// the Herdr shell's session helper (installer/herdr/mods/fyso/session.mjs, run as Herdr runs it,
// with curl and its cookie jar) and the Desktop app's sign-in modules (panel-sign-in.ts and
// panel-biz-session.ts, the code panel-windows.ts runs, given an HTTP cookie session as Electron's).
// Set FYSO_TEST_CADDY to the pinned caddy binary; the tests skip without one.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), http=require('node:http');
const {spawn,spawnSync}=require('node:child_process');
const {gateway,available,PASSWORD}=require('./auth-mode-gateway.cjs');
const repo=path.resolve(__dirname,'..');
const sessionHelper=path.join(repo,'installer/herdr/mods/fyso/session.mjs');
const curlResolves=spawnSync('curl',['--version'],{encoding:'utf8'}).status===0;
const skip=!available||!curlResolves;

/** What the browser does with the Biz authorization page: back to the loopback redirect with a code. */
const BROWSER="const u=new URL(process.argv[1]);const r=new URL(u.searchParams.get('redirect_uri'));const st=u.searchParams.get('state');r.searchParams.set('code','code-'+st);r.searchParams.set('state',st);fetch(r).then(x=>x.text(),()=>process.exit(1));";
const browse=async(url)=>{const u=new URL(url);const r=new URL(u.searchParams.get('redirect_uri'));const st=u.searchParams.get('state');r.searchParams.set('code',`code-${st}`);r.searchParams.set('state',st);await (await fetch(r)).text();};

/** A temporary Herdr app home and a `mise` that records being asked for the local password. */
function herdrHome() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-herdr-auth-'));
  const bin=path.join(dir,'bin');fs.mkdirSync(bin);
  const marker=path.join(dir,'password-read');
  fs.writeFileSync(path.join(bin,'mise'),`#!/bin/sh\necho read >> "${marker}"\necho ${PASSWORD}\n`,{mode:0o755});
  // The person's browser: signs in to Biz and returns to the loopback redirect with the code.
  const opened=path.join(dir,'opened');
  for (const name of ['open','xdg-open']) fs.writeFileSync(path.join(bin,name),`#!/bin/sh\necho "$1" >> "${opened}"\nexec "${process.execPath}" -e ${JSON.stringify(BROWSER)} "$1"\n`,{mode:0o755});
  return {dir,bin,marker,passwordRead:()=>fs.existsSync(marker),opened:()=>fs.existsSync(opened)?fs.readFileSync(opened,'utf8').split('\n').filter(Boolean):[]};
}

function herdr(home,port,command) {
  return new Promise((resolve)=>{
    const child=spawn(process.execPath,['--experimental-strip-types',sessionHelper,command],{
      cwd:home.dir,
      env:{...process.env,NODE_NO_WARNINGS:'1',HOME:home.dir,PATH:`${home.bin}:${process.env.PATH}`,LANG:'en',
        FYSO_HERDR_HOME:home.dir,FYSO_HERDR_ENV:'env-1',FYSO_HERDR_PANEL:`http://panel.t.localhost:${port}`,FYSO_BIZ_URL:'https://biz.test'},
    });
    let out='',err='';
    child.stdout.on('data',c=>out+=c);child.stderr.on('data',c=>err+=c);
    child.on('close',()=>{try{resolve(JSON.parse(out.trim().split('\n').at(-1)));}catch{resolve({raw:out,err});}});
  });
}
const jarOf=(home)=>path.join(home.dir,'data/fyso/sessions/env-1.cookies');
function curlWithJar(home,port,host,p) {
  // Async: the fake upstreams answer in this same process.
  return new Promise((resolve)=>{
    const child=spawn('curl',['-sS','-b',jarOf(home),'-o','-','-w','\n%{http_code}','--',`http://${host}:${port}${p}`]);
    let out='';child.stdout.on('data',c=>out+=c);
    child.on('close',()=>{const at=out.lastIndexOf('\n');resolve({status:Number(out.slice(at+1)),body:out.slice(0,at)});});
  });
}

test('Herdr, local environment (no Biz): signs in with the project password as before',{skip},()=>gateway({mode:null,extension:false},async({port})=>{
  const home=herdrHome();
  try {
    const out=await herdr(home,port,'sign-in');
    assert.equal(out.state,'unmanaged',JSON.stringify(out));
    assert.ok(home.passwordRead(),'the local password is used for a local environment');
    const session=await curlWithJar(home,port,'panel.t.localhost','/api/session');
    assert.equal(session.status,200);assert.equal(JSON.parse(session.body).auth.username,'admin');
  } finally {fs.rmSync(home.dir,{recursive:true,force:true});}
}));

test('Herdr, managed environment: a Biz sign-in shows that person, with email, and opens OpenMausBot as the same subject',{skip},()=>gateway({mode:'managed',extension:true,claim:'ana'},async({port,seen,state})=>{
  const home=herdrHome();
  try {
    const out=await herdr(home,port,'sign-in');
    assert.equal(out.result,'claimed',JSON.stringify(out));
    assert.equal(out.state,'signed-in');
    assert.deepEqual(out.person,{name:'Ana "A" \\ Diaz',email:'ana@example.com',user:'biz|sub-ana'});
    assert.equal(home.passwordRead(),false,'a managed environment never reads the local password');
    const chat=await curlWithJar(home,port,'omb.t.localhost','/api/bots');
    assert.equal(chat.status,200);assert.equal(JSON.parse(chat.body).headers['remote-user'],'biz|sub-ana');
    // Changing account: sign out, then a new sign-in as another person; nothing of the first remains.
    const out2=await herdr(home,port,'sign-out');
    assert.equal(out2.result,'signed-out');
    assert.equal((await curlWithJar(home,port,'panel.t.localhost','/api/session')).status,401);
    state.claim='bruno';
    const out3=await herdr(home,port,'sign-in');
    assert.equal(out3.person.user,'biz|sub-bruno',JSON.stringify(out3));assert.equal(out3.person.email,null);
    assert.equal(JSON.parse((await curlWithJar(home,port,'omb.t.localhost','/api/bots')).body).headers['remote-user'],'biz|sub-bruno');
    assert.deepEqual(seen.login,[],'the web login is never asked');
  } finally {fs.rmSync(home.dir,{recursive:true,force:true});}
}));

test('Herdr, managed environment: an Admin cookie in the jar is not a session and no silent local login happens',{skip},()=>gateway({mode:'managed',extension:true},async({port,seen})=>{
  const home=herdrHome();
  try {
    fs.mkdirSync(path.dirname(jarOf(home)),{recursive:true,mode:0o700});
    fs.writeFileSync(jarOf(home),`# Netscape HTTP Cookie File\n.t.localhost\tTRUE\t/\tFALSE\t0\ttinyauth-session-abc\tadmin-session\n`,{mode:0o600});
    const out=await herdr(home,port,'status');
    assert.notEqual(out.state,'signed-in',JSON.stringify(out));assert.notEqual(out.state,'unmanaged');
    assert.equal(home.passwordRead(),false);
    assert.equal((await curlWithJar(home,port,'omb.t.localhost','/api/bots')).status,401);
    assert.deepEqual(seen.login,[]);
  } finally {fs.rmSync(home.dir,{recursive:true,force:true});}
}));

test('Herdr, managed environment without a grant: the browser sign-in rejects the Admin cookie, opens /api/session and OpenMausBot as the Biz subject, and switches account',{skip},()=>gateway({mode:'managed',extension:true,browser:'ana'},async({port,seen,state})=>{
  const home=herdrHome();
  try {
    fs.mkdirSync(path.dirname(jarOf(home)),{recursive:true,mode:0o700});
    fs.writeFileSync(jarOf(home),`# Netscape HTTP Cookie File\n.t.localhost\tTRUE\t/\tFALSE\t0\ttinyauth-session-abc\tadmin-session\n`,{mode:0o600});
    assert.equal((await curlWithJar(home,port,'panel.t.localhost','/api/session')).status,401,'the Admin cookie is not a session');
    const out=await herdr(home,port,'sign-in');
    assert.equal(out.result,'signed-in',JSON.stringify(out));
    assert.equal(out.state,'signed-in');
    assert.equal(home.opened().length,1);assert.match(home.opened()[0],/^https:\/\/biz\.test\/oauth\/authorize\?/);
    assert.equal(home.passwordRead(),false);
    const who=JSON.parse((await curlWithJar(home,port,'panel.t.localhost','/api/session')).body).auth;
    assert.equal(who.username,'biz|sub-ana');assert.equal(who.email,'ana@example.com');
    assert.equal(JSON.parse((await curlWithJar(home,port,'omb.t.localhost','/api/bots')).body).headers['remote-user'],'biz|sub-ana');
    assert.equal((await herdr(home,port,'sign-out')).result,'signed-out');
    state.browser='bruno';
    const again=await herdr(home,port,'sign-in');
    assert.equal(again.result,'signed-in',JSON.stringify(again));assert.equal(again.person.user,'biz|sub-bruno');
    assert.equal(JSON.parse((await curlWithJar(home,port,'omb.t.localhost','/api/bots')).body).headers['remote-user'],'biz|sub-bruno');
    assert.deepEqual(seen.login,[]);
  } finally {fs.rmSync(home.dir,{recursive:true,force:true});}
}));

/** An HTTP session with a cookie jar, as the panel window's Electron session (connects to the gateway). */
function cookieSession(port) {
  const jar=[];
  const cookieFor=(host)=>jar.filter(c=>c.domain?host===c.domain||host.endsWith(`.${c.domain}`):host===c.host).map(c=>`${c.name}=${c.value}`).join('; ');
  const keep=(host,lines)=>{
    for (const line of lines||[]) {
      const [pair,...attrs]=line.split(';').map(s=>s.trim());
      const [name,value]=[pair.slice(0,pair.indexOf('=')),pair.slice(pair.indexOf('=')+1)];
      const domain=attrs.find(a=>/^domain=/i.test(a))?.slice(7).replace(/^\./,'')||null;
      const gone=attrs.some(a=>/^max-age=0$/i.test(a));
      const at=jar.findIndex(c=>c.name===name&&c.domain===domain&&(domain||c.host===host));
      if (at>=0) jar.splice(at,1);
      if (!gone) jar.push({name,value,domain,host});
    }
  };
  async function fetchIt(url,{method='GET',body,redirect='follow'}={}) {
    for (let hops=0;;hops++) {
      const u=new URL(url);
      const answer=await new Promise((resolve,reject)=>{
        const req=http.request({host:'127.0.0.1',port,method,path:u.pathname+u.search,headers:{Host:u.host,Cookie:cookieFor(u.hostname),...(body?{'Content-Type':'application/json'}:{})}},res=>{
          let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:text}));
        });
        req.on('error',reject);req.end(body);
      });
      keep(u.hostname,answer.headers['set-cookie']);
      if (redirect==='follow'&&answer.status>=300&&answer.status<400&&answer.headers.location&&hops<5) {url=new URL(answer.headers.location,url).href;method='GET';body=undefined;continue;}
      return {...answer,url};
    }
  }
  const cookies=(host)=>jar.filter(c=>c.domain?host===c.domain||host.endsWith(`.${c.domain}`):host===c.host)
    .map(c=>({name:c.name,value:c.value,path:'/',hostOnly:!c.domain,domain:c.domain??c.host}));
  return {fetch:fetchIt,jar,cookies,set:(cookie)=>keep('panel.t.localhost',[cookie])};
}

async function desktop(port,ses,{browser=false}={}) {
  const {signInToPanel}=await import(path.join(repo,'installer/desktop/src/environments/panel-sign-in.ts'));
  const {bizPanelSession,finishBizCallback}=await import(path.join(repo,'installer/desktop/src/environments/panel-biz-session.ts'));
  const {loopback}=await import(path.join(repo,'installer/desktop/src/biz/loopback.ts'));
  const panelUrl=`http://panel.t.localhost:${port}`;
  const calls={password:0,browser:[]};
  const signIn=await signInToPanel(panelUrl,'admin',{
    read:async(url)=>{const r=await ses.fetch(url,{redirect:'manual'});return {status:r.status,body:r.body};},
    check:async(url)=>{const r=await ses.fetch(url);return {status:r.status,url:r.url};},
    password:async()=>(calls.password++,{kind:'read',password:PASSWORD}),
    login:async(url,body)=>(await ses.fetch(url,{method:'POST',body})).status,
  });
  let biz=null;
  // The same deps panel-windows.ts gives it, over this cookie session instead of Electron's.
  if (signIn==='managed') biz=await bizPanelSession(panelUrl,'https://biz.test',{
    request:async(url,method)=>{const r=await ses.fetch(url,{method});return {status:r.status,body:r.body};},
    finishCallback:(url)=>finishBizCallback(url,panelUrl,true,{
      cookies:async()=>ses.cookies(new URL(panelUrl).hostname),
      get:async(callback)=>(await ses.fetch(callback)).status,
    }),
    loopback:(expected)=>loopback({state:expected,timeoutMs:browser?10000:50,page:()=>'ok'}),
    openBrowser:async(url)=>{calls.browser.push(url);if (browser) await browse(url);},
  });
  return {signIn,biz,calls,panelUrl};
}

test('Desktop, local environment (no Biz): the panel window signs in with the project password as before',{skip:!available},()=>gateway({mode:null,extension:false},async({port})=>{
  const ses=cookieSession(port);
  const {signIn,calls,panelUrl}=await desktop(port,ses);
  assert.equal(signIn,'signed-in');assert.equal(calls.password,1);
  const page=await ses.fetch(panelUrl);
  assert.equal(page.status,200);assert.equal(new URL(page.url).host,new URL(panelUrl).host);
  assert.equal(JSON.parse((await ses.fetch(`${panelUrl}/api/session`)).body).auth.username,'admin');
}));

test('Desktop, managed environment: the Biz session shows that person and OpenMausBot runs as the same subject',{skip:!available},()=>gateway({mode:'managed',extension:true,claim:'ana'},async({port,seen,state})=>{
  const ses=cookieSession(port);
  const {signIn,biz,calls,panelUrl}=await desktop(port,ses);
  assert.equal(signIn,'managed');assert.equal(biz,'claimed');assert.equal(calls.password,0);
  const who=JSON.parse((await ses.fetch(`${panelUrl}/api/session`)).body).auth;
  assert.equal(who.username,'biz|sub-ana');assert.equal(who.email,'ana@example.com');
  const chat=await ses.fetch(`http://omb.t.localhost:${port}/api/bots`);
  assert.equal(JSON.parse(chat.body).headers['remote-user'],'biz|sub-ana');
  // Sign out from the panel, then another account: a new sign-in, a new identity.
  assert.equal((await ses.fetch(`${panelUrl}/api/session/logout`,{method:'POST',body:'{}'})).status,204);
  assert.equal((await ses.fetch(`${panelUrl}/api/session`)).status,401);
  state.claim='bruno';
  const again=await desktop(port,ses);
  assert.equal(again.biz,'claimed');
  assert.equal(JSON.parse((await ses.fetch(`${panelUrl}/api/session`)).body).auth.username,'biz|sub-bruno');
  assert.deepEqual(seen.login,[]);
}));

test('Desktop, managed environment: an existing Admin cookie neither counts nor triggers a local login',{skip:!available},()=>gateway({mode:'managed',extension:true},async({port,seen})=>{
  const ses=cookieSession(port);
  ses.jar.push({name:'tinyauth-session-abc',value:'admin-session',domain:'t.localhost',host:null});
  const {signIn,biz,calls,panelUrl}=await desktop(port,ses);
  assert.equal(signIn,'managed');assert.equal(calls.password,0);
  assert.notEqual(biz,'already');assert.notEqual(biz,'claimed');
  const page=await ses.fetch(panelUrl);
  assert.equal(new URL(page.url).pathname,'/extensions/biz/sign-in','the window shows the Biz sign-in, never the local login');
  assert.equal((await ses.fetch(`http://omb.t.localhost:${port}/api/bots`)).status,401);
  assert.deepEqual(seen.login,[]);
}));

test('Desktop, managed environment without a grant: the browser sign-in rejects the Admin cookie, opens /api/session and OpenMausBot as the Biz subject, and switches account',{skip:!available},()=>gateway({mode:'managed',extension:true,browser:'ana'},async({port,seen,state})=>{
  const ses=cookieSession(port);
  ses.jar.push({name:'tinyauth-session-abc',value:'admin-session',domain:'t.localhost',host:null});
  const {signIn,biz,calls,panelUrl}=await desktop(port,ses,{browser:true});
  assert.equal(signIn,'managed');assert.equal(biz,'signed-in');assert.equal(calls.password,0);
  assert.equal(calls.browser.length,1);assert.match(calls.browser[0],/^https:\/\/biz\.test\/oauth\/authorize\?/);
  const who=JSON.parse((await ses.fetch(`${panelUrl}/api/session`)).body).auth;
  assert.equal(who.username,'biz|sub-ana');assert.equal(who.email,'ana@example.com');
  assert.equal(JSON.parse((await ses.fetch(`http://omb.t.localhost:${port}/api/bots`)).body).headers['remote-user'],'biz|sub-ana');
  assert.equal((await ses.fetch(`${panelUrl}/api/session/logout`,{method:'POST',body:'{}'})).status,204);
  state.browser='bruno';
  const again=await desktop(port,ses,{browser:true});
  assert.equal(again.biz,'signed-in');
  assert.equal(JSON.parse((await ses.fetch(`${panelUrl}/api/session`)).body).auth.username,'biz|sub-bruno');
  assert.equal(JSON.parse((await ses.fetch(`http://omb.t.localhost:${port}/api/bots`)).body).headers['remote-user'],'biz|sub-bruno');
  assert.deepEqual(seen.login,[]);
}));
