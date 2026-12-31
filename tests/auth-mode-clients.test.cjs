// D115 through the client's own entry points against a real gateway (tests/auth-mode-gateway.cjs):
// the Desktop app's sign-in modules (panel-sign-in.ts and panel-biz-session.ts, the code
// panel-windows.ts runs, given an HTTP cookie session as Electron's).
// Set FYSO_TEST_CADDY to the pinned caddy binary; the tests skip without one.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'), http=require('node:http');
const {gateway,available,PASSWORD}=require('./auth-mode-gateway.cjs');
const repo=path.resolve(__dirname,'..');

/** What the browser does with the Biz authorization page: back to the loopback redirect with a code. */
const browse=async(url)=>{const u=new URL(url);const r=new URL(u.searchParams.get('redirect_uri'));const st=u.searchParams.get('state');r.searchParams.set('code',`code-${st}`);r.searchParams.set('state',st);await (await fetch(r)).text();};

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

async function desktop(port,ses,{browser=false,reauthorize=false}={}) {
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
  },{reauthorize});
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

test('Desktop, managed environment: an expired Biz consent is renewed in the browser, never kept',{skip:!available},()=>gateway({mode:'managed',extension:true,browser:'ana'},async({port,state})=>{
  const ses=cookieSession(port);
  assert.equal((await desktop(port,ses,{browser:true})).biz,'signed-in');
  state.reauthorize.add('ana');
  const again=await desktop(port,ses,{browser:true});
  assert.equal(again.biz,'signed-in','never "already" on the stale cookie');assert.equal(again.calls.browser.length,1);
  assert.equal(again.calls.password,0);
  assert.equal(JSON.parse((await ses.fetch(`${again.panelUrl}/api/session`)).body).auth.username,'biz|sub-ana');
}));

test('Desktop, managed environment: a denied account switches to an authorized one, with its own identity and permissions',{skip:!available},()=>gateway({mode:'managed',extension:true,browser:'bruno'},async({port,state})=>{
  const ses=cookieSession(port);
  state.denied.add('bruno');
  const {panelUrl}=await desktop(port,ses,{browser:true});
  const capabilities=async()=>JSON.parse((await ses.fetch(`${panelUrl}/api/panel-access`)).body).capabilities;
  assert.deepEqual(await capabilities(),[]);
  state.browser='ana';
  assert.equal((await desktop(port,ses,{browser:true,reauthorize:true})).biz,'signed-in');
  assert.deepEqual(await capabilities(),['app:panel'],'the new account brings its own permissions');
  assert.equal(JSON.parse((await ses.fetch(`${panelUrl}/api/session`)).body).auth.username,'biz|sub-ana');
  assert.equal(JSON.parse((await ses.fetch(`http://omb.t.localhost:${port}/api/bots`)).body).headers['remote-user'],'biz|sub-ana');
}));
