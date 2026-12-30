// D113: the bearer.caddy and native-sign-in.caddy slots of the gateway, against a real Caddy.
// Set FYSO_TEST_CADDY to the pinned caddy binary; the tests skip without one.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), http=require('node:http'), net=require('node:net');
const {spawn,spawnSync}=require('node:child_process');
const template=path.resolve(__dirname,'../template');
const caddy=process.env.FYSO_TEST_CADDY||'caddy';
const available=spawnSync(caddy,['version'],{encoding:'utf8'}).status===0;
const freePort=()=>new Promise(resolve=>{const s=net.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const listen=(handler)=>new Promise(resolve=>{const s=http.createServer(handler).listen(0,'127.0.0.1',()=>resolve(s));});
const request=(port,host,headers,pathname='/')=>new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,path:pathname,headers:{Host:host,...headers}},res=>{let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve({status:res.statusCode,body}));});
  req.on('error',reject);req.end();
});
async function gateway(withExtension,fn) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-bearer-'));
  const put=(file,text)=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);};
  const seen=[];
  // The web login (Tinyauth) always refuses; the extension accepts only one token; the app echoes what it receives.
  const login=await listen((req,res)=>{seen.push('login');res.statusCode=401;res.end();});
  const ext=await listen((req,res)=>{
    if (req.url.split('?')[0]==='/native/check') {
      if (req.headers.authorization==='Bearer good-token') {res.writeHead(200,{'Remote-User':'sub-1','Remote-Name':'Ana','Remote-Email':'a@x','Remote-Groups':'org'});}
      else res.writeHead(401);
      return res.end();
    }
    if (req.url==='/.well-known/fyso-native-sign-in') {res.writeHead(200,{'content-type':'application/json'});return res.end('{"version":1}');}
    res.writeHead(404);res.end();
  });
  const app=await listen((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(req.headers));});
  const port=await freePort(), admin=await freePort();
  fs.cpSync(path.join(template,'framework/caddy'),path.join(root,'framework/caddy'),{recursive:true});
  fs.copyFileSync(path.join(template,'Caddyfile'),path.join(root,'Caddyfile'));
  put('project/apps/echo/Caddyfile','http://echo.{$FYSO_WEB_DOMAIN}:{$FYSO_HTTP_PORT} {\n import fyso_login\n reverse_proxy 127.0.0.1:'+app.address().port+'\n}\n');
  if (withExtension) {
    put('extensions/fake/bearer.caddy','forward_auth 127.0.0.1:'+ext.address().port+' {\n uri /native/check\n copy_headers Remote-User Remote-Name Remote-Email Remote-Groups\n}\n');
    put('extensions/fake/native-sign-in.caddy','@fakeNative path /.well-known/fyso-native-sign-in /extensions/fake/native/token\nroute @fakeNative {\n reverse_proxy 127.0.0.1:'+ext.address().port+'\n}\n');
  }
  const env={...process.env,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_CADDY_ADMIN_PORT:String(admin),FYSO_HTTP_PORT:String(port),FYSO_WEB_DOMAIN:'t.localhost',
    FYSO_AUTH_UPSTREAM:'127.0.0.1:'+login.address().port,FYSO_MCP_SOCKET:'mcp.sock',FYSO_DAGU_PORT:'1',FYSO_OMB_PORT:String(app.address().port),FYSO_OMB_TOKEN:'t',FYSO_DAGU_AUTH:'b',FYSO_BIND:'127.0.0.1'};
  const child=spawn(caddy,['run','--config',path.join(root,'Caddyfile'),'--adapter','caddyfile'],{env,stdio:['ignore','ignore',process.env.FYSO_TEST_DEBUG?'inherit':'ignore']});
  try {
    for (let i=0;i<100;i++) {
      const up=await new Promise(r=>{const s=net.connect(port,'127.0.0.1',()=>{s.destroy();r(true);});s.on('error',()=>r(false));});
      if (up) break; await new Promise(r=>setTimeout(r,100));
    }
    await fn({port,seen});
  } finally {
    // Caddy writes into root until it exits: wait for the exit before removing the directory.
    const exited=child.exitCode!==null||child.signalCode!==null?Promise.resolve():new Promise(r=>child.once('exit',r));
    child.kill();await exited;for (const s of [login,ext,app]) s.close();fs.rmSync(root,{recursive:true,force:true});
  }
}
const host='echo.t.localhost';
test('bearer without an extension is refused and never reaches the app',{skip:!available},()=>gateway(false,async({port})=>{
  const r=await request(port,host,{Authorization:'Bearer good-token'});
  assert.equal(r.status,401);
  const d=await request(port,'panel.t.localhost',{},'/.well-known/fyso-native-sign-in');
  assert.equal(d.status,404,'no extension, no discovery');
}));
test('bearer slot: accepted token reaches the app with identity and no Authorization; refusals stay refused',{skip:!available},()=>gateway(true,async({port,seen})=>{
  const ok=await request(port,host,{Authorization:'Bearer good-token','Remote-User':'spoof','X-Forwarded-For':'6.6.6.6'});
  assert.equal(ok.status,200);
  const got=JSON.parse(ok.body);
  assert.equal(got['remote-user'],'sub-1');assert.equal(got['remote-groups'],'org');
  assert.equal(got.authorization,undefined);assert.notEqual(got['x-forwarded-for'],'6.6.6.6');
  assert.deepEqual(seen,[],'the web login is not asked for a bearer request');
  const bad=await request(port,host,{Authorization:'Bearer wrong','Remote-User':'spoof'});
  assert.equal(bad.status,401);
  const web=await request(port,host,{Authorization:'Basic abc','Remote-User':'spoof'});
  assert.equal(web.status,401);assert.deepEqual(seen,['login'],'a non-bearer request still goes to the web login');
  const d=await request(port,'panel.t.localhost',{},'/.well-known/fyso-native-sign-in');
  assert.equal(d.status,200);assert.equal(JSON.parse(d.body).version,1);
  const t=await request(port,'panel.t.localhost',{},'/extensions/fake/native/token');assert.equal(t.status,404,'the fake extension answers its own path');
}));
test('the page that opens the chat on an agent is on the chat\'s address, behind the same login',{skip:!available},()=>gateway(true,async({port,seen})=>{
  const omb='omb.t.localhost', page='/_fyso/open-agent.html?bot=b1', signed={Authorization:'Bearer good-token'};
  for (const at of [page,'/','/_fyso/other']) assert.equal((await request(port,omb,{},at)).status,401,at);
  assert.deepEqual(seen,['login','login','login']);
  const opened=await request(port,omb,signed,page);
  assert.equal(opened.status,200);assert.match(opened.body,/openmausbot\.lastConversation\.v1/);
  const chat=await request(port,omb,signed,'/');
  assert.equal(JSON.parse(chat.body).authorization,'Bearer t','everything else still reaches OpenMausBot with the gateway session');
}));
