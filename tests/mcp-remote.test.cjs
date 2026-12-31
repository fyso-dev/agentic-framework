// Remote MCP (D63): the platform server over HTTP on a private socket, and the task that connects a client.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path'), http=require('node:http');
const {spawn,spawnSync}=require('node:child_process');
const scripts=path.resolve(__dirname,'../template/framework/scripts');
const TOKEN='t'.repeat(43);

function start(t,env,source=scripts) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-mcp-'));
  const socket=path.join(dir,'mcp.sock');
  const child=spawn(process.execPath,[path.join(source,'fyso-mcp.cjs'),'--http',socket],{env:{PATH:process.env.PATH,HOME:process.env.HOME,...env},stdio:['ignore','ignore','pipe']});
  t.after(()=>{child.kill();fs.rmSync(dir,{recursive:true,force:true});});
  const call=(method,urlPath,headers={},body)=>new Promise((resolve,reject)=>{
    const req=http.request({socketPath:socket,path:urlPath,method,headers:{...(body!==undefined&&{'Content-Type':'application/json'}),...headers}},res=>{
      let text='';res.on('data',c=>text+=c);res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:text?JSON.parse(text):null}));});
    req.on('error',reject);req.end(body===undefined?undefined:typeof body==='string'?body:JSON.stringify(body));
  });
  const ready=new Promise((resolve,reject)=>{child.stderr.once('data',resolve);child.once('exit',code=>reject(Error(`server exited ${code}`)));});
  return ready.then(()=>({socket,call,auth:{Authorization:`Bearer ${TOKEN}`}}));
}
const init={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'t',version:'0'}}};

test('a private extension policy filters discovery and blocks direct remote tool calls',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-mcp-policy-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'framework/scripts');
  fs.cpSync(scripts,source,{recursive:true});
  fs.copyFileSync(path.resolve(scripts,'../agent-context.md'),path.join(root,'framework/agent-context.md'));
  const extension=path.join(root,'extensions/policyfixture');
  fs.mkdirSync(extension,{recursive:true});
  fs.writeFileSync(path.join(extension,'mcp-authorize'),'');
  const port='48837';
  const socketPath=`/tmp/fyso-ext-policyfixture-${port}.sock`;
  const seen=[];
  const delegatedSecret='d'.repeat(43);
  const digest=require('node:crypto').createHash('sha256').update(delegatedSecret).digest('hex');
  const policy=http.createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const operation=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seen.push(operation);
    if(operation.principal.kind==='delegated'&&operation.principal.digest!==digest) {
      return res.writeHead(403).end();
    }
    res.writeHead(operation.method!=='tools/call'||operation.tool==='fyso_context'?204:403).end();
  });
  await new Promise((resolve,reject)=>policy.once('error',reject).listen(socketPath,resolve));
  t.after(()=>{if(policy.listening)policy.close();});
  const server=await start(t,{FYSO_WEB_SCHEME:'https',FYSO_MCP_TOKEN:TOKEN,FYSO_HTTP_PORT:port},source);
  const list=await server.call('POST','/mcp',server.auth,{jsonrpc:'2.0',id:1,method:'tools/list'});
  assert.deepEqual(list.body.result.tools.map(({name})=>name),['fyso_context']);
  const execute=name=>server.call('POST','/mcp',server.auth,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name}});
  assert.equal((await execute('fyso_status')).body.error.code,-32001);
  assert.ok((await execute('fyso_context')).body.result.structuredContent.guide);
  assert.ok(seen.every(({principal})=>principal.kind==='project'));
  const delegated={Authorization:`Bearer fyso-ext-policyfixture.${delegatedSecret}`};
  assert.equal((await server.call('POST','/mcp',delegated,init)).status,200);
  assert.equal((await server.call('POST','/mcp',{Authorization:`Bearer fyso-ext-policyfixture.${'x'.repeat(43)}`},init)).status,401);
  assert.ok(!JSON.stringify(seen).includes(delegatedSecret));
  await new Promise(resolve=>policy.close(resolve));
  assert.equal((await execute('fyso_context')).body.error.code,-32001);
});

test('an enabled relay reaches the Operate tools without HTTPS, and nothing else',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-mcp-relay-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'framework/scripts');
  fs.cpSync(scripts,source,{recursive:true});
  fs.copyFileSync(path.resolve(scripts,'../agent-context.md'),path.join(root,'framework/agent-context.md'));
  for(const id of ['relayfixture','otherrelay'])fs.mkdirSync(path.join(root,'extensions',id),{recursive:true});
  for(const id of ['relayfixture','otherrelay'])fs.writeFileSync(path.join(root,'extensions',id,'mcp-relay'),'');
  fs.mkdirSync(path.join(root,'project'));
  const file=path.join(root,'project/mcp-relay.json');
  const enable=value=>fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));
  const on={extension:'relayfixture',level:'operate'};
  const port='48838';
  const socketPath=`/tmp/fyso-ext-relayfixture-${port}.sock`;
  const secret='r'.repeat(43);
  const digest=require('node:crypto').createHash('sha256').update(secret).digest('hex');
  const seen=[];
  const issuer=http.createServer(async(req,res)=>{
    const chunks=[];
    for await (const chunk of req) chunks.push(chunk);
    const operation=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seen.push(operation);
    res.writeHead(operation.principal.digest===digest?204:403).end();
  });
  fs.rmSync(socketPath,{force:true});
  await new Promise((resolve,reject)=>issuer.once('error',reject).listen(socketPath,resolve));
  t.after(()=>{if(issuer.listening)issuer.close();});
  const dagu=http.createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{
    const m=JSON.parse(body); res.setHeader('Content-Type','application/json');
    if(m.method==='initialize')res.setHeader('Mcp-Session-Id','test');
    if(m.id===undefined){res.statusCode=202;return res.end();}
    const result=m.method==='initialize'?{}:m.method==='tools/list'?{tools:['dagu_read','dagu_execute','dagu_change'].map(name=>({name,inputSchema:{type:'object'}}))}:{content:[{type:'text',text:JSON.stringify(m.params)}]};
    res.end(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));
  });});
  await new Promise(resolve=>dagu.listen(0,'127.0.0.1',resolve));t.after(()=>dagu.close());
  const data=path.join(root,'.data');
  const server=await start(t,{FYSO_MCP_TOKEN:TOKEN,FYSO_HTTP_PORT:port,FYSO_DATA:data,FYSO_DAGU_PORT:String(dagu.address().port),DAGU_MCP_AUTH:'Basic fixture'},source);
  const relay={Authorization:`Bearer fyso-ext-relayfixture.${secret}`};
  const call=(name,args,id=7)=>server.call('POST','/mcp',relay,{jsonrpc:'2.0',...(id!==null&&{id}),method:'tools/call',params:{name,arguments:args}});

  // Off by default, and off for anything but the exact switch.
  for(const value of [null,'{broken',{extension:'relayfixture',level:'manage'},{...on,extra:true},{extension:'otherrelay',level:'operate'},{extension:'missing',level:'operate'}]) {
    if(value===null)fs.rmSync(file,{force:true});else enable(value);
    const refused=await server.call('POST','/mcp',relay,init);
    assert.equal(refused.status,403,JSON.stringify(value));assert.match(refused.body.error,/relay is off/);
  }
  assert.equal(seen.length,0);

  enable(on);
  assert.equal((await server.call('POST','/mcp',relay,init)).status,200);
  assert.equal((await server.call('POST','/mcp',{Authorization:`Bearer fyso-ext-relayfixture.${'x'.repeat(43)}`},init)).status,401);
  const project=await server.call('POST','/mcp',server.auth,init);
  assert.equal(project.status,404);assert.match(project.body.error,/no HTTPS provider/);
  const list=await server.call('POST','/mcp',relay,{jsonrpc:'2.0',id:2,method:'tools/list'});
  assert.deepEqual(list.body.result.tools.map(({name})=>name).sort(),['dagu_execute','dagu_read','fyso_bot_run','fyso_bots_list','fyso_context','fyso_project','fyso_status']);
  assert.ok((await call('fyso_context',{})).body.result.structuredContent.guide);
  assert.ok((await call('dagu_read',{target:'dags'})).body.result);
  for(const action of ['approve','reject'])
    assert.ok((await call('dagu_execute',{action,name:'orders',dagRunId:'r',stepName:'s'})).body.result,action);
  for(const [name,args] of [['dagu_change',{mode:'apply'}],['fyso_ext_install',{id:'x'}],['fyso_file_read',{path:'AGENTS.md'}],
    ['dagu_execute',{action:'start',name:'orders'}],['dagu_execute',{action:'approve',name:'orders',spec:'steps: []'}],
    ['dagu_execute',{action:'approve'}],['dagu_execute',undefined]])
    assert.equal((await call(name,args)).body.error.code,-32001,name);
  const batch=await server.call('POST','/mcp',relay,[{jsonrpc:'2.0',id:1,method:'ping'},{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'dagu_change',arguments:{}}}]);
  assert.deepEqual(batch.body[0].result,{});assert.equal(batch.body[1].error.code,-32001);
  assert.equal((await call('fyso_context',{},null)).status,202);   // unanswered calls never run

  const log=fs.readFileSync(path.join(data,'logs/mcp-relay.jsonl'),'utf8');
  const entries=log.trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(Object.keys(entries[0]),['time','extension','credential','tool','outcome']);
  assert.equal(entries[0].credential,digest.slice(0,12));
  assert.ok(entries.some(e=>e.tool==='fyso_context'&&e.outcome==='ok'));
  assert.ok(entries.some(e=>e.tool==='dagu_change'&&e.outcome==='refused'));
  for(const hidden of [secret,digest,'orders','steps: []'])assert.ok(!log.includes(hidden),hidden);
  assert.ok(!JSON.stringify(seen).includes('steps: []'),'arguments are not sent to the extension');

  // The project policy still has to agree.
  const policyDir=path.join(root,'extensions/strict');
  fs.mkdirSync(policyDir);fs.writeFileSync(path.join(policyDir,'mcp-authorize'),'');
  assert.equal((await call('fyso_context',{})).body.error.code,-32001);
  fs.rmSync(policyDir,{recursive:true});

  fs.rmSync(file);   // no restart
  const off=await call('fyso_context',{});
  assert.equal(off.status,403);assert.match(off.body.error,/relay is off/);
  enable(on);
  await new Promise(resolve=>issuer.close(resolve));
  assert.equal((await call('fyso_context',{})).status,401);
});

test('a relay credential stays limited to Operate when HTTPS is on',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-mcp-relay-https-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'framework/scripts');
  fs.cpSync(scripts,source,{recursive:true});
  fs.copyFileSync(path.resolve(scripts,'../agent-context.md'),path.join(root,'framework/agent-context.md'));
  const extension=path.join(root,'extensions/relaytls');
  fs.mkdirSync(extension,{recursive:true});
  for(const marker of ['mcp-relay','mcp-authorize'])fs.writeFileSync(path.join(extension,marker),'');
  fs.mkdirSync(path.join(root,'project'));
  const port='48839';
  const socketPath=`/tmp/fyso-ext-relaytls-${port}.sock`;
  const issuer=http.createServer((req,res)=>{req.resume();req.on('end',()=>res.writeHead(204).end());});
  fs.rmSync(socketPath,{force:true});
  await new Promise((resolve,reject)=>issuer.once('error',reject).listen(socketPath,resolve));
  t.after(()=>issuer.close());
  const server=await start(t,{FYSO_WEB_SCHEME:'https',FYSO_MCP_TOKEN:TOKEN,FYSO_HTTP_PORT:port,FYSO_DATA:path.join(root,'.data')},source);
  const relay={Authorization:`Bearer fyso-ext-relaytls.${'r'.repeat(43)}`};
  const install={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'fyso_ext_install',arguments:{id:'x'}}};
  assert.equal((await server.call('POST','/mcp',relay,init)).status,403);   // marker alone, switch off
  fs.writeFileSync(path.join(root,'project/mcp-relay.json'),JSON.stringify({extension:'relaytls',level:'operate'}));
  assert.equal((await server.call('POST','/mcp',relay,install)).body.error.code,-32001);
  assert.equal((await server.call('POST','/mcp',server.auth,init)).status,200);
});

test('the project token grants remote Dagu tools and an OpenMausBot conversation',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-remote-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cli=path.join(dir,'openmausbot');
  fs.writeFileSync(cli,`#!/usr/bin/env node\nlet input='';process.stdin.on('data',c=>input+=c);process.stdin.on('end',()=>console.log(JSON.stringify({ok:true,threadId:'thread-1',args:process.argv.slice(2),input})));\n`,{mode:0o755});
  const dagu=http.createServer((req,res)=>{let body='';req.on('data',c=>body+=c);req.on('end',()=>{
    const m=JSON.parse(body); res.setHeader('Content-Type','application/json');
    if(m.method==='initialize')res.setHeader('Mcp-Session-Id','test');
    if(m.id===undefined){res.statusCode=202;return res.end();}
    const result=m.method==='initialize'?{}:m.method==='tools/list'?{tools:[{name:'dagu_read',inputSchema:{type:'object'}},{name:'dagu_execute',inputSchema:{type:'object'}},{name:'dagu_change',inputSchema:{type:'object'}}]}:{content:[{type:'text',text:JSON.stringify(m.params)}]};
    res.end(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));
  });});
  await new Promise(resolve=>dagu.listen(0,'127.0.0.1',resolve));t.after(()=>dagu.close());
  const s=await start(t,{FYSO_WEB_SCHEME:'https',FYSO_MCP_TOKEN:TOKEN,FYSO_DAGU_PORT:String(dagu.address().port),DAGU_MCP_AUTH:'Basic fixture',FYSO_OMB_PORT:'19444',FYSO_DATA:dir,PATH:`${dir}:${process.env.PATH}`});
  assert.equal((fs.statSync(s.socket).mode&0o077),0);
  const hello=await s.call('POST','/mcp',s.auth,init);
  assert.equal(hello.status,200);assert.equal(hello.body.result.serverInfo.name,'fyso');assert.equal(hello.body.result.protocolVersion,'2025-06-18');
  assert.equal((await s.call('POST','/mcp',s.auth,{jsonrpc:'2.0',method:'notifications/initialized'})).status,202);
  const list=await s.call('POST','/mcp',s.auth,{jsonrpc:'2.0',id:2,method:'tools/list'});
  const names=list.body.result.tools.map(tool=>tool.name);
  for(const name of ['fyso_status','fyso_bot_run','dagu_read','dagu_execute','dagu_change'])assert.ok(names.includes(name),name);
  const forwarded=await s.call('POST','/mcp',s.auth,{jsonrpc:'2.0',id:3,method:'tools/call',params:{name:'dagu_execute',arguments:{action:'start',name:'example'}}});
  assert.deepEqual(JSON.parse(forwarded.body.result.content[0].text),{name:'dagu_execute',arguments:{action:'start',name:'example'}});
  const bot=await s.call('POST','/mcp',s.auth,{jsonrpc:'2.0',id:5,method:'tools/call',params:{name:'fyso_bot_run',arguments:{bot_id:'bot-1',message:'hello',task:'conversation-1'}}});
  const result=bot.body.result.structuredContent;
  assert.equal(result.threadId,'thread-1');
  assert.deepEqual(result.args,['run','--bot','bot-1','-','--port','19444','--json','--timeout','30m','--on-input','exit','--on-timeout','leave','--task','conversation-1']);
  assert.equal(result.input,'hello');
  const batch=await s.call('POST','/mcp',s.auth,[{jsonrpc:'2.0',id:4,method:'ping'},{jsonrpc:'2.0',method:'notifications/initialized'}]);
  assert.deepEqual(batch.body,[{jsonrpc:'2.0',id:4,result:{}}]);
});

test('the token is required, browsers are refused and only POST is served',async t=>{
  const s=await start(t,{FYSO_WEB_SCHEME:'https',FYSO_MCP_TOKEN:TOKEN});
  const none=await s.call('POST','/mcp',{},init);
  assert.equal(none.status,401);assert.equal(none.headers['www-authenticate'],'Bearer');
  for(const bad of [`Bearer ${'x'.repeat(43)}`,`Bearer ${TOKEN}x`,`Basic ${TOKEN}`,TOKEN])
    assert.equal((await s.call('POST','/mcp',{Authorization:bad},init)).status,401);
  assert.equal((await s.call('POST','/mcp',{...s.auth,Origin:'https://panel.host1.proxy.example.com'},init)).status,403);
  assert.equal((await s.call('GET','/mcp',s.auth)).status,405);
  assert.equal((await s.call('POST','/other',s.auth,init)).status,404);
  assert.equal((await s.call('POST','/mcp',s.auth,'{not json')).status,400);
  assert.equal((await s.call('POST','/mcp',s.auth,JSON.stringify({pad:'x'.repeat(1100000)}))).status,413);
  for(const r of [none]) assert.ok(!JSON.stringify(r.body).includes(TOKEN));
});

test('without an HTTPS provider, or without a token, the endpoint stays off even for the right token',async t=>{
  const plain=await start(t,{FYSO_MCP_TOKEN:TOKEN});
  const off=await plain.call('POST','/mcp',plain.auth,init);
  assert.equal(off.status,404);assert.match(off.body.error,/no HTTPS provider/);
  assert.deepEqual((await plain.call('GET','/health')).body,{ok:true,enabled:false,oauth:false});
  const untokened=await start(t,{FYSO_WEB_SCHEME:'https'});
  const missing=await untokened.call('POST','/mcp',{Authorization:'Bearer '},init);
  assert.equal(missing.status,404);assert.match(missing.body.error,/agent:remote/);
  const short=await start(t,{FYSO_WEB_SCHEME:'https',FYSO_MCP_TOKEN:'short'});
  assert.equal((await short.call('POST','/mcp',{Authorization:'Bearer short'},init)).status,404);
});

const remote=env=>spawnSync('bash',[path.join(scripts,'agent-remote.sh')],{encoding:'utf8',env:{PATH:process.env.PATH,HOME:process.env.HOME,FYSO_PROJECT:'demo-shop',FYSO_HTTP_PORT:'8400',...env}});
test('agent:remote refuses without HTTPS and names the fix',()=>{
  const r=remote({FYSO_WEB_DOMAIN:'demo-8400.localhost',FYSO_WEB_SCHEME:'http',FYSO_MCP_TOKEN:TOKEN});
  assert.notEqual(r.status,0);assert.match(r.stderr,/HTTPS provider extension/);assert.ok(!(r.stdout+r.stderr).includes(TOKEN));
});

test('the terminal task lists every client with the token it was given',()=>{
  const r=spawnSync(process.execPath,[path.join(scripts,'agent-remote.cjs')],{encoding:'utf8',env:{PATH:process.env.PATH,FYSO_PROJECT:'demo-shop',FYSO_HTTP_PORT:'8400',FYSO_WEB_DOMAIN:'host1.proxy.example.com',FYSO_WEB_SCHEME:'https',FYSO_MCP_TOKEN:TOKEN}});
  assert.equal(r.status,0,r.stderr);
  for(const line of [`claude mcp add --transport http --scope user fyso-demo-shop https://panel.host1.proxy.example.com/mcp --header "Authorization: Bearer ${TOKEN}"`,
    `export FYSO_DEMO_SHOP_MCP_TOKEN=${TOKEN}`,'codex mcp add fyso-demo-shop --url https://panel.host1.proxy.example.com/mcp --bearer-token-env-var FYSO_DEMO_SHOP_MCP_TOKEN',
    `opencode mcp add fyso-demo-shop --url https://panel.host1.proxy.example.com/mcp --header "Authorization=Bearer ${TOKEN}"`,
    `gemini mcp add --transport http --scope user fyso-demo-shop https://panel.host1.proxy.example.com/mcp -H "Authorization: Bearer ${TOKEN}"`])
    assert.ok(r.stdout.includes(line),line);
});

// The panel's Run action (D65), with real sops and age: FYSO_TEST_SOPS and FYSO_TEST_AGE_KEYGEN.
const sopsTools=[process.env.FYSO_TEST_SOPS,process.env.FYSO_TEST_AGE_KEYGEN];
test('the Dagu action creates the token once and reports the address, never the token',{skip:sopsTools.every(Boolean)?false:'requires explicit sops and age-keygen binaries'},t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-remote-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.cpSync(scripts,path.join(dir,'framework/scripts'),{recursive:true});
  const bin=path.join(dir,'bin');fs.mkdirSync(bin);fs.symlinkSync(sopsTools[0],path.join(bin,'sops'));
  const key=path.join(dir,'key.txt');assert.equal(spawnSync(sopsTools[1],['-o',key]).status,0);
  fs.writeFileSync(path.join(dir,'.sops.yaml'),`creation_rules:\n  - path_regex: secrets\\.enc\\.yaml$\n    age: ${/age1[a-z0-9]+/.exec(fs.readFileSync(key,'utf8'))[0]}\n`);
  const env={PATH:`${bin}:${process.env.PATH}`,HOME:process.env.HOME,SOPS_AGE_KEY_FILE:key,FYSO_PROJECT:`remote-${process.pid}`,FYSO_HTTP_PORT:'19970',FYSO_WEB_DOMAIN:'host1.proxy.example.com',FYSO_WEB_SCHEME:'https',MODE:'remote'};
  fs.writeFileSync(path.join(dir,'plain.yaml'),"FYSO_ADMIN_PASSWORD: 'technical-fixture'\n");
  const first=spawnSync(sopsTools[0],['encrypt','--filename-override','secrets.enc.yaml','--input-type','yaml','--output-type','yaml','plain.yaml'],{cwd:dir,env,encoding:'utf8'});
  fs.writeFileSync(path.join(dir,'secrets.enc.yaml'),first.stdout);fs.rmSync(path.join(dir,'plain.yaml'));
  const action=extra=>spawnSync(process.execPath,[path.join(dir,'framework/scripts/agent-connect-action.cjs')],{cwd:dir,env:{...env,...extra},encoding:'utf8'});
  const stored=()=>spawnSync(sopsTools[0],['decrypt','--extract','["FYSO_MCP_TOKEN"]','secrets.enc.yaml'],{cwd:dir,env,encoding:'utf8'}).stdout.trim();
  const created=action({});
  assert.equal(created.status,0,created.stderr);
  const token=stored();assert.equal(token.length,43);
  assert.deepEqual(JSON.parse(created.stdout),{mode:'remote',server:`fyso-remote-${process.pid}`,url:'https://panel.host1.proxy.example.com/mcp',created:true});
  assert.ok(!(created.stdout+created.stderr).includes(token));
  const secret=spawnSync(sopsTools[0],['decrypt','--extract','["FYSO_MCP_CLIENT_SECRET"]','secrets.enc.yaml'],{cwd:dir,env,encoding:'utf8'}).stdout.trim();
  assert.equal(secret.length,43,'the OAuth client secret (D90) is created with the token');assert.ok(!(created.stdout+created.stderr).includes(secret));
  const again=action({FYSO_MCP_TOKEN:token,FYSO_MCP_CLIENT_SECRET:secret});
  assert.equal(JSON.parse(again.stdout).created,false);assert.equal(stored(),token);assert.ok(!(again.stdout+again.stderr).includes(token));
  const plain=action({FYSO_WEB_SCHEME:'http'});
  assert.notEqual(plain.status,0);assert.match(plain.stderr,/HTTPS/);
});
