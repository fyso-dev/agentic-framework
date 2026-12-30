// A real Caddy with the template's Caddyfile in either authority mode (D115), for direct requests
// and for the Desktop and Herdr sign-in entry points. Fakes: the web login (Tinyauth's routes) and
// a managed-access extension with id `biz` (session.caddy, session-end.caddy, bearer.caddy,
// panel-access.caddy and the profile routes the clients use). Like the web login's, its session
// cookie covers every host of the environment (Domain=<web domain>), so OpenMausBot gets it too. Set FYSO_TEST_CADDY to the pinned
// caddy binary; callers skip without one.
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), http=require('node:http'), net=require('node:net');
const {spawn,spawnSync}=require('node:child_process');
const crypto=require('node:crypto');
const template=path.resolve(__dirname,'../template');
const caddy=process.env.FYSO_TEST_CADDY||'caddy';
const available=spawnSync(caddy,['version'],{encoding:'utf8'}).status===0;
const ADMIN='tinyauth-session-abc=admin-session';
const PASSWORD='kfmt-pwze-rqsu-7dnx';
const freePort=()=>new Promise(resolve=>{const s=net.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const listen=(handler)=>new Promise(resolve=>{const s=http.createServer(handler).listen(0,'127.0.0.1',()=>resolve(s));});
const request=(port,host,{method='GET',headers={},path:pathname='/',body}={})=>new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,method,path:pathname,headers:{Host:host,...headers}},res=>{
    let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:text}));
  });
  req.on('error',reject);req.end(body);
});
const profile=cookie=>/(?:^|;\s*)fyso_biz_profile=(\w+)/.exec(cookie||'')?.[1];
const PEOPLE={
  ana:{'Remote-User':'biz|sub-ana','Remote-Name':'Ana "A" \\ Diaz','Remote-Email':'ana@example.com','Remote-Groups':'org'},
  bruno:{'Remote-User':'biz|sub-bruno','Remote-Name':'Bruno','Remote-Email':'','Remote-Groups':'org'},
};

/**
 * Runs `fn({port, seen, panel, omb, auth, state})` against a gateway in `mode` (null = unset),
 * with the `biz` extension's gateway files when `extension`. `state.claim` is the person a
 * pending grant signs in (the claim of panel-biz-session.ts), or null; `state.browser` is the person
 * who signs in to Biz in the browser during the loopback hand-off (the code the callback redeems).
 */
async function gateway({mode,extension,claim=null,browser=null},fn) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-auth-mode-'));
  const put=(file,text)=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);};
  const seen={login:[],ext:[]};
  // `reauthorize`: people whose consent Biz asks to renew (until a new callback); `denied`: people without access.
  const state={claim,browser,noHandoff:false,reauthorize:new Set(),denied:new Set()};
  const handoffs=new Map();
  const port=await freePort(), admin=await freePort();
  const login=await listen((req,res)=>{
    seen.login.push(`${req.method} ${req.url}`);
    const signedIn=(req.headers.cookie||'').includes('admin-session');
    if (req.url==='/api/auth/caddy') {
      if (signedIn) res.writeHead(200,{'Remote-User':'admin','Remote-Name':'Admin','Remote-Email':'','Remote-Groups':''});
      else if ((req.headers['x-forwarded-uri']||'').startsWith('/api/')) res.writeHead(401);
      else res.writeHead(302,{Location:`http://auth.t.localhost:${port}/login`});
      return res.end();
    }
    if (req.url==='/api/context/user') {
      res.setHeader('content-type','application/json');
      return res.end(JSON.stringify({auth:{authenticated:signedIn,username:signedIn?'admin':'',name:signedIn?'Admin':'',providerId:'local'}}));
    }
    if (req.url==='/api/user/login'&&req.method==='POST') {
      let body='';req.on('data',c=>body+=c);
      return req.on('end',()=>{
        const ok=(()=>{try{return JSON.parse(body).password===PASSWORD;}catch{return false;}})();
        res.writeHead(ok?200:401,ok?{'Set-Cookie':`${ADMIN}; Domain=t.localhost; Path=/; HttpOnly`}:{});res.end();
      });
    }
    if (req.url==='/api/user/logout') {res.writeHead(200);return res.end();}
    res.writeHead(200,{'content-type':'text/html'});res.end('local login page');
  });
  const ext=await listen((req,res)=>{
    seen.ext.push(`${req.method} ${req.url}`);
    const uri=req.headers['x-forwarded-uri']||'';
    const who=profile(req.headers.cookie);
    const json=(status,value,headers={})=>{res.writeHead(status,{'content-type':'application/json',...headers});res.end(JSON.stringify(value));};
    if (!extension&&req.url.startsWith('/profile/')) {res.writeHead(404);return res.end();}
    if (req.url.split('?')[0]==='/session/check') {
      if (PEOPLE[who]) res.writeHead(200,PEOPLE[who]);
      else if (/^\/api\/ext\/biz\/profile\/(status|handoff|login)/.test(uri)||uri.startsWith('/extensions/biz/')) res.writeHead(200,{'X-Fyso-Session-Public':'biz'});
      else if (uri==='/api/claims-other') res.writeHead(200,{'X-Fyso-Session-Public':'other'});
      else if (uri.startsWith('/api/')) return json(401,{state:'sign-in'});
      // The real extension answers a page with 303 See Other to its sign-in.
      else res.writeHead(303,{Location:'/extensions/biz/sign-in'});
      return res.end();
    }
    if (req.url.split('?')[0]==='/native/check') {
      if (req.headers.authorization==='Bearer good-token') res.writeHead(200,PEOPLE.ana);
      else res.writeHead(401);
      return res.end();
    }
    if (req.url==='/profile/logout') {res.writeHead(204,{'Set-Cookie':'fyso_biz_profile=; Domain=t.localhost; Path=/; Max-Age=0'});return res.end();}
    if (req.url==='/profile/status') return json(200,{connected:!!PEOPLE[who]});
    if (req.url==='/profile/handoff/claim'&&req.method==='POST') {
      if (!state.claim) {res.writeHead(404);return res.end();}
      res.writeHead(204,{'Set-Cookie':`fyso_biz_profile=${state.claim}; Domain=t.localhost; Path=/; HttpOnly`});state.claim=null;return res.end();
    }
    // With `state.noHandoff` the extension predates the hand-off: its own form signs in, inside the window.
    if (state.noHandoff) {
      const route=req.url.split('?')[0];
      if (route==='/profile/handoff') {res.writeHead(404);return res.end();}
      if (route==='/profile/sign-in') {res.writeHead(200,{'content-type':'text/html'});return res.end('<form method="post" action="/api/ext/biz/profile/login?consent=1&amp;return_to=%2Fwork"><button>Continue</button></form>');}
      if (route==='/profile/login'&&req.method==='POST') {
        res.writeHead(303,{Location:new URL(req.url,'http://ext').searchParams.get('return_to'),'Set-Cookie':`fyso_biz_profile=${state.browser}; Domain=t.localhost; Path=/; HttpOnly`});return res.end();
      }
    }
    // The browser hand-off (fyso-ext-biz docs/integration.md): the sign-in address with a loopback
    // redirect, then the callback that redeems the code for the person who signed in to Biz.
    if (req.url.startsWith('/profile/handoff?')&&req.method==='POST') {
      const redirect=new URL(req.url,'http://ext').searchParams.get('redirect_uri');
      const id=crypto.randomBytes(8).toString('hex');handoffs.set(id,redirect);
      return json(200,{url:`https://biz.test/oauth/authorize?redirect_uri=${encodeURIComponent(redirect)}&state=${id}`,state:id});
    }
    if (req.url.startsWith('/profile/callback?')) {
      const q=new URL(req.url,'http://ext').searchParams;
      if (!handoffs.has(q.get('state'))||q.get('code')!==`code-${q.get('state')}`||!PEOPLE[state.browser]) {res.writeHead(400);return res.end();}
      // Like the extension: while another subject's session is there, the callback refuses the new one.
      if (PEOPLE[who]&&who!==state.browser) {res.writeHead(403);return res.end();}
      handoffs.delete(q.get('state'));state.reauthorize.delete(state.browser);
      res.writeHead(302,{Location:'/','Set-Cookie':`fyso_biz_profile=${state.browser}; Domain=t.localhost; Path=/; HttpOnly`});return res.end();
    }
    if (req.url==='/profile/access') {
      if (!PEOPLE[who]) return json(401,{state:'sign-in'});
      if (state.reauthorize.has(who)) return json(200,{capabilities:[],reauthorizeRequired:true});
      return json(200,{capabilities:state.denied.has(who)?[]:['app:panel']});
    }
    // With `state.autoRedirect` the page behaves as the extension's in a managed environment: without an `error` it
    // goes straight on to Biz; with one it stays, with its form (return destination and renewed consent).
    if (state.autoRedirect&&req.url.split('?')[0]==='/profile/sign-in') {
      const q=new URL(req.url,'http://ext').searchParams;
      if (!q.has('error')) {
        const callback=`http://${req.headers['x-forwarded-host']}/extensions/biz/oauth/callback`;
        res.writeHead(303,{Location:`https://biz.test/oauth/authorize?redirect_uri=${encodeURIComponent(callback)}&state=web`});return res.end();
      }
      res.writeHead(200,{'content-type':'text/html'});
      return res.end('<form method="post" action="/api/ext/biz/profile/login?consent=1&amp;return_to=%2Fwork"><button>Continue</button></form>');
    }
    if (req.url==='/profile/sign-in') {res.writeHead(200,{'content-type':'text/html'});return res.end('biz sign-in');}
    json(200,{ext:true,url:req.url,user:req.headers['remote-user']||null});
  });
  const app=await listen((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({url:req.url,headers:req.headers}));});
  fs.cpSync(path.join(template,'framework/caddy'),path.join(root,'framework/caddy'),{recursive:true});
  fs.copyFileSync(path.join(template,'Caddyfile'),path.join(root,'Caddyfile'));
  put('panel/index.html','<!doctype html>panel');
  const extPort=ext.address().port;
  // The extension's private API as fyso_ext_upstream reaches it, on plain loopback for the test.
  put('framework/caddy/ext-tcp.caddy',`(fyso_ext_upstream) {\n reverse_proxy 127.0.0.1:${extPort}\n}\n(fyso_ext_forward_auth) {\n forward_auth 127.0.0.1:${extPort} {\n  uri {args[1]}\n  {block}\n }\n}\n`);
  if (extension) {
    put('extensions/biz/session.caddy','import fyso_ext_forward_auth biz /session/check {\n copy_headers Remote-User Remote-Name Remote-Email Remote-Groups X-Fyso-Session-Public\n}\n');
    put('extensions/biz/session-end.caddy','rewrite * /profile/logout\nimport fyso_ext_upstream biz\n');
    put('extensions/biz/bearer.caddy','import fyso_ext_forward_auth biz /native/check {\n copy_headers Remote-User Remote-Name Remote-Email Remote-Groups\n}\n');
    put('extensions/biz/panel-access.caddy','rewrite * /profile/access\nimport fyso_ext_upstream biz\n');
  }
  const env={...process.env,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_PANEL_ROOT:path.join(root,'panel'),
    FYSO_CADDY_ADMIN_PORT:String(admin),FYSO_HTTP_PORT:String(port),FYSO_WEB_DOMAIN:'t.localhost',FYSO_EXT_NETWORK:'tcp',
    FYSO_AUTH_UPSTREAM:'127.0.0.1:'+login.address().port,FYSO_MCP_SOCKET:'mcp.sock',FYSO_CONNECTOR_SETUP_SOCKET:'c.sock',
    FYSO_DAGU_PORT:String(app.address().port),FYSO_OMB_PORT:String(app.address().port),FYSO_OMB_TOKEN:'omb-token',FYSO_DAGU_AUTH:'Basic dGVjaA==',
    FYSO_BIND:'127.0.0.1',FYSO_WEB_PORT_SUFFIX:':'+port};
  if (mode) env.FYSO_AUTH_MODE=mode; else delete env.FYSO_AUTH_MODE;
  const child=spawn(caddy,['run','--config',path.join(root,'Caddyfile'),'--adapter','caddyfile'],{env,stdio:['ignore','ignore',process.env.FYSO_TEST_DEBUG?'inherit':'ignore']});
  try {
    let up=false;
    for (let i=0;i<100&&!up;i++) {
      up=await new Promise(r=>{const s=net.connect(port,'127.0.0.1',()=>{s.destroy();r(true);});s.on('error',()=>r(false));});
      if (!up) await new Promise(r=>setTimeout(r,100));
    }
    if (!up) throw Error('the gateway did not start');
    await fn({port,seen,state,panel:'panel.t.localhost',omb:'omb.t.localhost',auth:'auth.t.localhost',root});
  } finally {
    child.kill();for (const s of [login,ext,app]) s.close();fs.rmSync(root,{recursive:true,force:true});
  }
}

module.exports={gateway,request,available,caddy,template,ADMIN,PASSWORD};
