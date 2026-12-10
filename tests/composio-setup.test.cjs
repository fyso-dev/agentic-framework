const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {configure,createServer,validate}=require('../template/framework/scripts/composio-setup.cjs');
const key='fixture-composio-key-not-a-credential';
async function fixture(fn){const root=fs.mkdtempSync(path.join(os.tmpdir(),'composio-setup-'));try{
 const env={...process.env,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_OMB_PORT:'19544',FYSO_HTTP_PORT:'19540',FYSO_ADMIN_USER:'fixture',FYSO_ADMIN_PASSWORD:'fixture'};
 fs.writeFileSync(path.join(root,'secrets.enc.yaml'),'original encrypted data');
 const commands=[],requests=[];
 const command=(bin,args,options)=>{commands.push({bin,args,input:options.input});if(bin==='sops')fs.writeFileSync(args[2],'new encrypted data');if(args[0]==='diff')throw Error('changed');return '';};
 const request=async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>url.startsWith('https:')?{items:[]}:{composio:{configured:true}}};};
 await fn({root,env,commands,requests,command,request});
}finally{fs.rmSync(root,{recursive:true,force:true});}}
test('setup accepts exactly one project key and never native config patches',()=>{
 for(const input of [{},{apiKey:''},{apiKey:key,features:{}},{apiKey:key,endpoint:'http://attacker.invalid'},[],null,{apiKey:'abc\n123456'}])assert.throws(()=>validate(input));
 assert.equal(validate({apiKey:' '+key+' '}),key);
});
test('invalid project key and malformed provider replies cannot modify project files',()=>fixture(async f=>{
 for(const reply of [{ok:false,status:401},{ok:false,status:403},{ok:true,json:async()=>({error:key})}]){
  await assert.rejects(configure({apiKey:key},f.env,async()=>reply,f.command));
  assert.equal(f.commands.length,0);assert.equal(fs.readFileSync(path.join(f.root,'secrets.enc.yaml'),'utf8'),'original encrypted data');
 }
}));
test('encrypted project save is scoped and native activation does not require a restart',()=>fixture(async f=>{
 assert.deepEqual(await configure({apiKey:key},f.env,f.request,f.command),{saved:true,active:true});
 assert.equal(f.requests.length,2);assert.equal(f.requests[0].options.redirect,'error');
 assert.equal(f.requests[0].options.headers['x-api-key'],key);
 const sops=f.commands.find(c=>c.bin==='sops');assert.equal(sops.input,JSON.stringify(key));
 assert.ok(f.commands.every(c=>!JSON.stringify(c.args).includes(key)));
 assert.ok(f.commands.find(c=>c.args[0]==='commit').args.includes('secrets.enc.yaml'));
 assert.deepEqual(JSON.parse(f.requests[1].options.body),{composio:{apiKey:key}});
 assert.equal(fs.existsSync(path.join(f.env.FYSO_DATA,'connector-settings.lock')),false);
}));
test('dirty secrets and concurrent setup are preserved rather than overwritten',()=>fixture(async f=>{
 await assert.rejects(configure({apiKey:key},f.env,f.request,(bin,args,options)=>args[0]==='status'?' M secrets.enc.yaml':f.command(bin,args,options)),{code:'pendingSecrets'});
 assert.equal(fs.readFileSync(path.join(f.root,'secrets.enc.yaml'),'utf8'),'original encrypted data');
 fs.mkdirSync(path.join(f.env.FYSO_DATA,'connector-settings.lock'));
 await assert.rejects(configure({apiKey:key},f.env,f.request,f.command),{code:'busy'});
 assert.equal(fs.existsSync(path.join(f.env.FYSO_DATA,'connector-settings.lock')),true);
}));
test('failed SOPS or commit cannot activate a key or leak stderr',()=>fixture(async f=>{
 for(const failing of ['sops','commit']){
  f.requests.length=0;
  await assert.rejects(configure({apiKey:key},f.env,f.request,(bin,args,options)=>{if(bin===failing||args[0]===failing)throw Error('private provider output '+key);return f.command(bin,args,options);}),error=>error.code==='saveFailed'&&!error.message.includes(key));
  assert.equal(f.requests.length,1);assert.equal(fs.readFileSync(path.join(f.root,'secrets.enc.yaml'),'utf8'),'original encrypted data');
 }
}));
test('failed native activation retains encrypted configuration and reports a partial result',()=>fixture(async f=>{
 const request=async(url,options)=>url.startsWith('https:')?f.request(url,options):Promise.reject(Error(key));
 const result=await configure({apiKey:key},f.env,request,f.command);
 assert.deepEqual(result,{saved:true,active:false});assert.ok(!JSON.stringify(result).includes(key));
 assert.equal(fs.readFileSync(path.join(f.root,'secrets.enc.yaml'),'utf8'),'new encrypted data');
}));
test('HTTP setup requires project login, exact origin, JSON and an exact route',()=>fixture(async f=>{
 let calls=0;const server=createServer(f.env,async()=>{calls++;return {saved:true,active:true};});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}`,headers={Authorization:'Basic '+Buffer.from('fixture:fixture').toString('base64'),Origin:'http://panel.localhost:19540','Content-Type':'application/json'};
 try{
  for(const [h,route,method,status] of [[{},'/api/composio/setup','POST',401],[{...headers,Origin:'http://evil.invalid'},'/api/composio/setup','POST',403],[{...headers,'Sec-Fetch-Site':'cross-site'},'/api/composio/setup','POST',403],[headers,'/api/config','POST',404],[headers,'/api/composio/setup','GET',405],[{...headers,'Content-Type':'text/plain'},'/api/composio/setup','POST',415]]){
   assert.equal((await fetch(url+route,{method,headers:h,body:method==='POST'?JSON.stringify({apiKey:key}):undefined})).status,status);
  }
  assert.equal(calls,0);
  const response=await fetch(url+'/api/composio/setup',{method:'POST',headers,body:JSON.stringify({apiKey:key})});assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');assert.deepEqual(await response.json(),{saved:true,active:true});assert.equal(calls,1);
 }finally{await new Promise(resolve=>server.close(resolve));}
}));
test('private socket keeps active listeners and non-socket files intact',
 {skip:process.platform==='win32'&&'Unix-domain socket transport'},()=>fixture(async f=>{
 const {listenSocket}=require('../template/framework/scripts/composio-setup.cjs');
 const socket=path.join(f.root,'s'),server=createServer(f.env,async()=>({saved:true,active:true}));
 await listenSocket(server,socket);
 try{
  assert.equal(fs.statSync(socket).mode&0o777,0o600);
  await assert.rejects(listenSocket(createServer(f.env),socket),/already running/);
  const response=await new Promise((resolve,reject)=>{require('node:http').get({socketPath:socket,path:'/health'},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));}).on('error',reject);});
  assert.equal(response,200);
  const regular=path.join(f.root,'keep');fs.writeFileSync(regular,'keep');
  await assert.rejects(listenSocket(createServer(f.env),regular),/unsafe/);assert.equal(fs.readFileSync(regular,'utf8'),'keep');
 }finally{await new Promise(resolve=>server.close(resolve));}
}));

test('connector loopback transport rejects invalid ports and leaves an active listener in place',()=>fixture(async f=>{
 const {listenLoopback}=require('../template/framework/scripts/private-loopback.cjs');
 const active=createServer(f.env);
 await new Promise(resolve=>active.listen(0,'127.0.0.1',resolve));
 const port=active.address().port;
 try {
  assert.throws(()=>listenLoopback(createServer(f.env),'0'),/explicit project loopback port/);
  await assert.rejects(listenLoopback(createServer(f.env),port),{code:'EADDRINUSE'});
  assert.equal((await fetch(`http://127.0.0.1:${port}/health`)).status,200);
 } finally { await new Promise(resolve=>active.close(resolve)); }
 const connector=createServer(f.env);
 await listenLoopback(connector,port);
 try {
  assert.equal(connector.address().address,'127.0.0.1');
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/composio/setup`,{method:'POST'})).status,401);
 } finally { await new Promise(resolve=>connector.close(resolve)); }
}));

test('managed MCP requests use the same private authentication and origin boundary',()=>fixture(async f=>{
 const calls=[],server=createServer(f.env,async()=>({saved:true,active:true}),async(...args)=>{calls.push(args.slice(0,3));return {saved:true,active:true};});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}/api/connectors/mcp`,headers={Authorization:'Basic '+Buffer.from('fixture:fixture').toString('base64'),Origin:'http://panel.localhost:19540','Content-Type':'application/json'};
 try{
  assert.equal((await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,Origin:'https://foreign.invalid'},body:'{}'})).status,403);
  assert.equal((await fetch(url,{method:'POST',headers,body:JSON.stringify({name:'demo',url:'https://example.invalid/mcp'})})).status,200);
  assert.equal((await fetch(url+'/demo',{method:'PATCH',headers,body:JSON.stringify({enabled:false})})).status,200);
  assert.equal((await fetch(url+'/demo',{method:'DELETE',headers})).status,200);
  assert.deepEqual(calls.map(call=>call.slice(0,2)),[['create','demo'],['enable','demo'],['remove','demo']]);
 }finally{await new Promise(resolve=>server.close(resolve));}
}));

test('remote MCP commands share the private boundary, answer POST only and never leak on errors (D65)',()=>fixture(async f=>{
 const agent=require('../template/framework/scripts/agent-remote.cjs'),token='t'.repeat(43);
 const env={...f.env,FYSO_PROJECT:'demo-shop',FYSO_WEB_DOMAIN:'host1.proxy.example.com',FYSO_WEB_SCHEME:'https'};
 let stored=token;
 const server=createServer(env,undefined,undefined,undefined,e=>agent.describe(e,stored));
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}/api/agent/remote`,headers={Authorization:'Basic '+Buffer.from('fixture:fixture').toString('base64'),Origin:'https://panel.host1.proxy.example.com','Content-Type':'application/json'};
 try{
  assert.equal((await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
  assert.equal((await fetch(url,{headers})).status,405);
  for(const Origin of ['https://foreign.invalid','http://panel.host1.proxy.example.com:19540'])
   assert.equal((await fetch(url,{method:'POST',headers:{...headers,Origin},body:'{}'})).status,403);
  const ok=await fetch(url,{method:'POST',headers,body:'{}'});
  assert.equal(ok.status,200);assert.equal(ok.headers.get('cache-control'),'no-store');
  const body=await ok.json();
  assert.equal(body.server,'fyso-demo-shop');assert.equal(body.url,'https://panel.host1.proxy.example.com/mcp');
  assert.deepEqual(body.clients.map(c=>c.id),['claude-code','codex','opencode','gemini','other']);
  for(const client of body.clients)assert.ok(client.commands.join('\n').includes(token)&&client.commands.join('\n').includes(body.url),client.id);
  assert.match(body.clients[1].commands[1],/--bearer-token-env-var FYSO_DEMO_SHOP_MCP_TOKEN$/);
  assert.equal(JSON.parse(body.clients[4].commands[0]).mcpServers['fyso-demo-shop'].headers.Authorization,`Bearer ${token}`);
  stored='';
  const missing=await fetch(url,{method:'POST',headers,body:'{}'});
  assert.equal(missing.status,409);assert.deepEqual(await missing.json(),{error:'noToken'});
 }finally{await new Promise(resolve=>server.close(resolve));}
 const plain=createServer({...env,FYSO_WEB_SCHEME:'http'},undefined,undefined,undefined,e=>agent.describe(e,token));
 await new Promise(resolve=>plain.listen(0,'127.0.0.1',resolve));
 try{
  const off=await fetch(`http://127.0.0.1:${plain.address().port}/api/agent/remote`,{method:'POST',headers:{...headers,Origin:'http://panel.host1.proxy.example.com:19540'},body:'{}'});
  assert.equal(off.status,409);const text=await off.text();assert.equal(text,'{"error":"httpsRequired"}');assert.ok(!text.includes(token));
 }finally{await new Promise(resolve=>plain.close(resolve));}
}));
test('framework updates run outside the sandbox only for the internal admin call with a plain ref',()=>fixture(async f=>{
 const refs=[];let release;
 const server=createServer(f.env,undefined,undefined,undefined,undefined,async ref=>{refs.push(ref);if(ref==='slow')await new Promise(r=>{release=r;});return {from:'v1',to:ref||'v2',commit:'abc',changed:true};});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}/internal/framework-update`;
 const admin={Authorization:'Basic '+Buffer.from('fixture:fixture').toString('base64'),'Content-Type':'application/json'};
 const call=(headers,body,method='POST')=>fetch(url,{method,headers,body:method==='POST'?body:undefined});
 try{
  assert.equal((await call({'Content-Type':'application/json'},'{"ref":"v2"}')).status,401);
  assert.equal((await call({...admin,Origin:'http://panel.localhost:19540'},'{"ref":"v2"}')).status,403,'a browser request is refused');
  assert.equal((await call(admin,'{}','GET')).status,405);
  assert.equal((await call({...admin,'Content-Type':'text/plain'},'{"ref":"v2"}')).status,415);
  for(const body of ['{"ref":"v2","src":"gh:evil/template"}','{"ref":"$(id)"}','{"ref":"../x y"}','[]','nope'])assert.equal((await call(admin,body)).status,400,body);
  assert.deepEqual(refs,[]);
  const ok=await call(admin,'{"ref":"v2"}');assert.equal(ok.status,200);assert.deepEqual(await ok.json(),{from:'v1',to:'v2',commit:'abc',changed:true});
  const latest=await call(admin,'{}');assert.equal(latest.status,200);
  const slow=call(admin,'{"ref":"slow"}');await new Promise(r=>setTimeout(r,50));
  assert.equal((await call(admin,'{"ref":"v3"}')).status,409,'one update at a time');
  release();assert.equal((await slow).status,200);
  assert.deepEqual(refs,['v2','','slow']);
 }finally{await new Promise(resolve=>server.close(resolve));}
}));

test('extension lifecycle delegation requires internal admin authentication and a catalog ID',()=>fixture(async f=>{
 const calls=[];
 const server=createServer(f.env,undefined,undefined,undefined,undefined,undefined,async input=>{calls.push(input);return {...input,changed:true};});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}/internal/extension-apply`;
 const headers={Authorization:'Basic '+Buffer.from('fixture:fixture').toString('base64'),'Content-Type':'application/json'};
 const post=(body,override={})=>fetch(url,{method:'POST',headers:{...headers,...override},body:JSON.stringify(body)});
 try {
  const input={mode:'update',id:'demo'};
  assert.equal((await post(input,{Authorization:''})).status,401);
  assert.equal((await post(input,{Origin:'http://panel.localhost:19540'})).status,403);
  assert.equal((await post({...input,id:'../demo'})).status,400);
  assert.equal((await post({...input,args:[]})).status,400);
  assert.equal((await post({...input,mode:'exec'})).status,400);
  assert.deepEqual(calls,[]);
  const ok=await post(input);
  assert.equal(ok.status,200);
  assert.deepEqual(await ok.json(),{...input,changed:true});
  assert.deepEqual(calls,[input]);
 } finally { await new Promise(resolve=>server.close(resolve)); }
}));

// A client that closes its connection after the response, as update.sh's does when it exits.
function closingRequest(url,{method='POST',headers={},body}={}){
 return new Promise((resolve,reject)=>{
  const request=require('node:http').request(url,{method,headers,agent:false},response=>{
   let text='';response.setEncoding('utf8');response.on('data',chunk=>{text+=chunk;});
   response.on('end',()=>resolve({status:response.statusCode,json:()=>JSON.parse(text)}));
  });
  request.on('error',reject);request.end(body);
 });
}
test('a panel update answers completely before the connector service restarts itself',()=>fixture(async f=>{
 const events=[];let pending=['connector-setup','dagu'];
 // A restart ends this process: every connection it still holds is cut at once.
 const service={status:()=>({processes:[]}),restart:async()=>{},restartLater:(name,env)=>{events.push([name,env.FYSO_ROOT]);server.closeAllConnections();}};
 const server=createServer(f.env,undefined,undefined,undefined,undefined,async()=>({from:'v1',to:'v2',commit:'abc',changed:true,restarted:['caddy'],pending}),undefined,service);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const url=`http://127.0.0.1:${server.address().port}/internal/framework-update`;
 const headers={Authorization:'Basic '+Buffer.from('fixture:fixture').toString('base64'),'Content-Type':'application/json'};
 try{
  for(const send of [closingRequest,(target,options)=>fetch(target,{method:'POST',...options})]){
   events.length=0;
   const response=await send(url,{headers,body:'{"ref":"v2"}'});
   assert.equal(response.status,200);
   assert.deepEqual(await response.json(),{from:'v1',to:'v2',commit:'abc',changed:true,restarted:['caddy'],pending:['connector-setup','dagu']},'the complete response arrives');
   // A keep-alive caller that does not close is not waited on for more than the grace period.
   for(let i=0;i<120&&!events.length;i++)await new Promise(r=>setTimeout(r,50));
   assert.deepEqual(events,[['connector-setup',f.root]],'the restart still happens afterwards');
  }
  pending=['dagu'];events.length=0;
  assert.equal((await closingRequest(url,{headers,body:'{}'})).status,200);
  await new Promise(r=>setTimeout(r,50));
  assert.deepEqual(events,[],'no self restart when its code did not change');
 }finally{await new Promise(resolve=>server.close(resolve));}
 // The update script learns which process runs it, so it never restarts that one itself.
 const {runUpdate}=require('../template/framework/scripts/composio-setup.cjs');
 let seen;
 await runUpdate('v2',f.env,(bin,args,options,done)=>{seen=options.env;done(null,'{"from":"v1","to":"v2","commit":null,"changed":false}\n','');});
 assert.equal(seen.FYSO_UPDATE_SELF,'connector-setup');assert.equal(seen.REF,'v2');
}));

test('the panel restarts only allowlisted framework processes, with web credentials and origin',()=>fixture(async f=>{
 const calls=[];let pending=['dagu','omb'];
 const service={status:()=>({processes:pending}),restart:async name=>{calls.push(name);},restartLater:name=>{calls.push(`later:${name}`);}};
 const server=createServer(f.env,undefined,undefined,undefined,undefined,undefined,undefined,service);
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const base=`http://127.0.0.1:${server.address().port}/api/framework/`;
 const headers={Authorization:'Basic '+Buffer.from('fixture:fixture').toString('base64'),Origin:'http://panel.localhost:19540','Content-Type':'application/json'};
 const post=(path,body,override={},method='POST')=>fetch(base+path,{method,headers:{...headers,...override},body:method==='POST'?JSON.stringify(body):undefined});
 try{
  for(const path of ['services','restart']){
   assert.equal((await post(path,{},{Authorization:''})).status,401);
   assert.equal((await post(path,{},{Origin:'https://foreign.invalid'})).status,403);
   assert.equal((await post(path,{},{Origin:''})).status,403,'an internal call without the panel origin is refused');
   assert.equal((await post(path,{},{'Sec-Fetch-Site':'cross-site'})).status,403);
   assert.equal((await post(path,{},{},'GET')).status,405);
   assert.equal((await post(path,{},{'Content-Type':'text/plain'})).status,415);
  }
  const status=await post('services',{});assert.equal(status.status,200);assert.deepEqual(await status.json(),{processes:['dagu','omb']});
  for(const processes of [[],['process-compose'],['dagu; id'],['dagu','dagu'],['../omb'],[1],'dagu',null])
   assert.equal((await post('restart',{processes})).status,400,JSON.stringify(processes));
  assert.equal((await post('restart',{processes:['dagu'],extra:true})).status,400);
  assert.deepEqual(calls,[]);
  // The panel's request reaches this service through Caddy: Caddy restarts only once the reply is out.
  const ok=await closingRequest(base+'restart',{headers,body:JSON.stringify({processes:['omb','dagu']})});
  assert.equal(ok.status,200);assert.deepEqual(ok.json(),{restarted:['dagu','omb','caddy']});
  await new Promise(r=>setTimeout(r,50));
  assert.deepEqual(calls,['dagu','omb','later:caddy'],'caddy follows OMB: it holds a session minted at its start');
  calls.length=0;
  const self=await closingRequest(base+'restart',{headers,body:JSON.stringify({processes:['connector-setup','mcp-remote']})});
  assert.equal(self.status,200);assert.deepEqual(self.json(),{restarted:['mcp-remote','connector-setup']});
  await new Promise(r=>setTimeout(r,50));
  assert.deepEqual(calls,['mcp-remote','later:connector-setup'],'the connector service restarts itself after it answered');
  calls.length=0;service.restart=async()=>{throw new (require('../template/framework/scripts/composio-setup.cjs').SetupError)('restartFailed',500);};
  const failed=await post('restart',{processes:['web-auth']});
  assert.equal(failed.status,500);assert.deepEqual(await failed.json(),{error:'restartFailed'});
 }finally{await new Promise(resolve=>server.close(resolve));}
}));

test('service fingerprints follow shared scripts and clear the pending state only after a restart',()=>{
 const state=require('../template/framework/scripts/service-state.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'service-state-'));
 const put=(file,text)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),text);};
 try{
  fs.copyFileSync(path.resolve(__dirname,'../template/process-compose.yaml'),path.join(root,'process-compose.yaml'));
  put('framework/scripts/lib.sh','# helpers\n');
  put('framework/scripts/run-composio-setup.sh','source "$(dirname "$0")/lib.sh"\nnode framework/scripts/composio-setup.cjs\n');
  put('framework/scripts/composio-setup.cjs',"require('./shared.cjs');\n");
  put('framework/scripts/shared.cjs','v1\n');
  put('framework/scripts/run-web-auth.sh','source "$(dirname "$0")/lib.sh"\n');
  put('framework/scripts/run-mcp-remote.sh','source "$(dirname "$0")/lib.sh"\nmise exec -- node framework/scripts/fyso-mcp.cjs\n');
  put('framework/scripts/fyso-mcp.cjs','');
  put('framework/scripts/run-dagu.sh','source "$(dirname "$0")/lib.sh"\nconfined_exec dagu start-all\n');
  put('framework/scripts/confine.cjs','v1\n');
  put('framework/scripts/run-omb.sh','source "$(dirname "$0")/lib.sh"\nconfined_exec PATH="$FYSO_ROOT/framework/bin:$PATH" openmausbot serve\n');
  put('framework/bin/pi','v1\n');
  const env={FYSO_DATA:path.join(root,'.data')};
  assert.deepEqual(state.stale(root,env),state.PROCESSES,'a process started before the tracking runs older code');
  for(const name of state.PROCESSES)state.started(name,root,env);
  assert.deepEqual(state.stale(root,env),[]);
  assert.ok(state.files(root,'dagu').includes('framework/scripts/confine.cjs'));
  put('framework/scripts/shared.cjs','v2\n');
  assert.deepEqual(state.stale(root,env),['connector-setup'],'a module the service requires');
  put('framework/scripts/lib.sh','# helpers v2\n');
  assert.deepEqual(state.stale(root,env),state.PROCESSES,'the sourced shared library');
  for(const name of state.PROCESSES)state.started(name,root,env);
  put('framework/bin/pi','v2\n');put('framework/scripts/confine.cjs','v2\n');
  assert.deepEqual(state.stale(root,env),['dagu','omb']);
  state.setPending(['dagu','omb'],root,env);
  assert.deepEqual(state.status(root,env),{processes:['dagu','omb']});
  state.started('dagu',root,env);
  assert.deepEqual(state.status(root,env),{processes:['omb']});
  state.started('omb',root,env);
  assert.deepEqual(state.status(root,env),{processes:[]});
  assert.equal(fs.existsSync(path.join(root,'.data/services/restart-pending.json')),false);
  assert.throws(()=>state.setPending(['caddy; id'],root,env),/unknown framework process/);
  assert.throws(()=>state.started('caddy',root,env),/unknown framework process/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('a confined update explains an older connector service; other errors are unchanged',()=>fixture(async f=>{
 const {spawn}=require('node:child_process');
 fs.mkdirSync(path.join(f.root,'framework/scripts'),{recursive:true});
 for(const name of ['update.sh','lib.sh'])fs.copyFileSync(path.resolve(__dirname,'../template/framework/scripts',name),path.join(f.root,'framework/scripts',name));
 const port=String(20000+process.pid%20000),socket=`/tmp/fyso-connectors-${port}.sock`;
 let answer;
 const server=require('node:http').createServer((req,res)=>{req.resume();req.on('end',()=>{res.writeHead(answer.status,{'Content-Type':'application/json'});res.end(JSON.stringify(answer.body));});});
 fs.rmSync(socket,{force:true});
 await new Promise(resolve=>server.listen(socket,resolve));
 const run=()=>new Promise(resolve=>{
  const child=spawn('bash',['framework/scripts/update.sh'],{cwd:f.root,env:{...f.env,FYSO_CONFINED:'1',FYSO_HTTP_PORT:port,REF:'',SRC:''}});
  let stdout='',stderr='';child.stdout.on('data',d=>{stdout+=d;});child.stderr.on('data',d=>{stderr+=d;});
  child.on('close',code=>resolve({code,stdout,stderr}));
 });
 try{
  answer={status:404,body:{error:'notFound'}};
  let result=await run();
  assert.equal(result.code,1);
  assert.match(result.stderr,/connector service is running an older version/);
  assert.match(result.stderr,/restart connector-setup/);assert.match(result.stderr,/mise run down && mise run up/);
  answer={status:500,body:{error:'updateFailed',detail:'copier said no'}};
  result=await run();
  assert.equal(result.code,1);
  assert.equal(result.stderr,'error: update failed (updateFailed)\ncopier said no\n');
  answer={status:200,body:{from:'v1',to:'v2',commit:null,changed:false}};
  result=await run();
  assert.equal(result.code,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),answer.body);
 }finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(socket,{force:true});}
}));
