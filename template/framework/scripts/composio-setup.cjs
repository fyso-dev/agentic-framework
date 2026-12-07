// Small panel glue: native Composio validation, SOPS persistence and OMB activation;
// managed MCP definitions; extension secrets (D50, extension-secrets.cjs).
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {execFileSync}=require('node:child_process');
const {timingSafeEqual}=require('node:crypto');
class SetupError extends Error {constructor(code,status=400){super(code);this.code=code;this.status=status;}}
function validate(input) {
  if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==1||typeof input.apiKey!=='string')throw new SetupError('invalidInput');
  const key=input.apiKey.trim();
  if(key.length<8||key.length>4096||/\s|[\x00-\x1f\x7f]/.test(key))throw new SetupError('invalidInput');
  return key;
}
async function configure(input,env=process.env,request=fetch,command=execFileSync) {
  const apiKey=validate(input),root=env.FYSO_ROOT,data=env.FYSO_DATA;
  if(!root||!data||!/^\d+$/.test(env.FYSO_OMB_PORT||''))throw new SetupError('unavailable',503);
  fs.mkdirSync(data,{recursive:true});const lock=path.join(data,'connector-settings.lock');
  try{fs.mkdirSync(lock);}catch{throw new SetupError('busy',409);}
  const file=path.join(root,'secrets.enc.yaml'),temporary=path.join(lock,'secrets.enc.yaml');
  let original,persisted=false;
  const run=(bin,args,extra={})=>command(bin,args,{cwd:root,encoding:'utf8',stdio:['pipe','pipe','pipe'],timeout:30000,env,...extra});
  try {
    // Verify access, without creating sessions, connections or auth configs.
    let response;
    try{response=await request('https://backend.composio.dev/api/v3.1/auth_configs?limit=1',{redirect:'error',headers:{'x-api-key':apiKey},signal:AbortSignal.timeout(15000)});}
    catch{throw new SetupError('providerUnavailable',502);}
    if(!response.ok)throw new SetupError(response.status===401||response.status===403?'invalidKey':'providerUnavailable',response.status===401||response.status===403?422:502);
    let listing;try{listing=await response.json();}catch{throw new SetupError('providerUnavailable',502);}
    if(!Array.isArray(listing.items))throw new SetupError('providerUnavailable',502);
    if(run('git',['status','--porcelain','--','secrets.enc.yaml']).trim())throw new SetupError('pendingSecrets',409);
    original=fs.readFileSync(file);fs.writeFileSync(temporary,original,{mode:0o600});
    // Never put the secret in command arguments, a plaintext file or Dagu data.
    run('sops',['set','--value-stdin',temporary,'["COMPOSIO_API_KEY"]'],{input:JSON.stringify(apiKey)});
    fs.renameSync(temporary,file);
    run('git',['add','--','secrets.enc.yaml']);
    let changed=false;try{run('git',['diff','--cached','--quiet','--','secrets.enc.yaml']);}catch{changed=true;}
    if(changed)run('git',['commit','-qm','connectors: configure Composio','--','secrets.enc.yaml']);
    persisted=true;
    // Native OMB updates its credential environment and config in place.
    let active=false;
    try {
      const result=await request(`http://127.0.0.1:${env.FYSO_OMB_PORT}/api/config`,{method:'PATCH',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({composio:{apiKey}}),signal:AbortSignal.timeout(15000)});
      active=result.ok&&(await result.json()).composio?.configured===true;
    }catch{}
    return {saved:true,active};
  }catch(error){
    if(original&&!persisted){fs.writeFileSync(file,original);try{run('git',['restore','--staged','--','secrets.enc.yaml']);}catch{}}
    if(error instanceof SetupError)throw error;
    // Never return CLI stderr, native errors, provider bodies or key fragments.
    throw new SetupError('saveFailed',500);
  }finally{fs.rmSync(lock,{recursive:true,force:true});}
}
// Framework updates from the panel (fyso-update): Copier cannot run inside the sandbox
// (git init/clone write .git/config, and templates may hold .mcp.json), so the confined
// Dagu step asks this unconfined service to run update.sh. Never routed by Caddy; admin
// credentials as every call here; only a tag/branch of the project's own template source.
const UPDATE_REF=/^[A-Za-z0-9._/-]{0,100}$/;
let updating=false;
function runUpdate(ref,env=process.env,command=require('node:child_process').execFile) {
  return new Promise((resolve,reject)=>{
    command('mise',['exec','--','framework/scripts/update.sh'],{cwd:env.FYSO_ROOT,encoding:'utf8',maxBuffer:16*1024*1024,timeout:20*60*1000,
      env:{...env,REF:ref,SRC:''}},(error,stdout,stderr)=>{
      const last=String(stdout||'').trim().split('\n').pop()||'';
      if(error){
        const detail=String(stderr||error.message).slice(-4000);
        let conflict;
        try{conflict=JSON.parse(last);}catch{}
        if(conflict?.error==='conflict')return reject(Object.assign(new SetupError('conflict',409),{conflict,detail}));
        return reject(Object.assign(new SetupError('updateFailed',500),{detail}));
      }
      try{resolve(JSON.parse(last));}catch{reject(Object.assign(new SetupError('updateFailed',500),{detail:String(stderr||'').slice(-4000)}));}
    });
  });
}
function runExtension({mode,id},env=process.env) {
  return new Promise((resolve,reject)=>{
    const childEnv={...env};
    delete childEnv.FYSO_CONFINED;
    require('node:child_process').execFile('mise',['exec','--','node','framework/scripts/ext.cjs','apply',mode,id],{
      cwd:env.FYSO_ROOT,env:childEnv,encoding:'utf8',timeout:20*60*1000,maxBuffer:16*1024*1024,
    },(error,stdout)=>{
      if(error)return reject(new SetupError('extensionApplyFailed',500));
      try{resolve(JSON.parse(String(stdout).trim().split('\n').pop()));}
      catch{reject(new SetupError('extensionApplyFailed',500));}
    });
  });
}
function createServer(env=process.env,save=configure,manage=require('./managed-mcp.cjs').operate,saveExtension=(...args)=>require('./extension-secrets.cjs').configure(...args),describeRemote=(...args)=>require('./agent-remote.cjs').describe(...args),update=runUpdate,applyExtension=runExtension) {
  const expected=Buffer.from('Basic '+Buffer.from(`${env.FYSO_ADMIN_USER}:${env.FYSO_ADMIN_PASSWORD}`).toString('base64'));
  const origin=require('./web-origin.cjs').origin('panel',env,env.FYSO_WEB_DOMAIN||'localhost');
  return http.createServer(async(req,res)=>{
    const reply=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(body));};
    if(req.url==='/health'&&req.method==='GET')return reply(200,{ok:true});
    const supplied=Buffer.from(req.headers.authorization||'');
    if(supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return reply(401,{error:'unauthorized'});
    const extensionApply=req.url==='/internal/extension-apply';
    if(extensionApply||req.url==='/internal/framework-update'){
      if(req.method!=='POST')return reply(405,{error:'methodNotAllowed'});
      // Internal only: a browser request carries an Origin and is refused.
      if(req.headers.origin||req.headers['sec-fetch-site'])return reply(403,{error:'origin'});
      if(req.headers['content-type']?.split(';')[0]!=='application/json')return reply(415,{error:'invalidInput'});
      let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>1024)return reply(413,{error:'invalidInput'});}
      let input;try{input=JSON.parse(body||'{}');}catch{return reply(400,{error:'invalidInput'});}
      const keys=input&&typeof input==='object'&&!Array.isArray(input)?Object.keys(input):['?'];
      const ref=typeof input?.ref==='string'?input.ref:'';
      if(extensionApply){
        if(keys.length!==2||keys.some(k=>k!=='mode'&&k!=='id')||
          !['add','update','remove','recover'].includes(input?.mode)||
          typeof input?.id!=='string'||!/^[a-z][a-z0-9-]{1,30}$/.test(input.id))return reply(400,{error:'invalidInput'});
      }else if(keys.some(k=>k!=='ref')||!UPDATE_REF.test(ref))return reply(400,{error:'invalidInput'});
      if(updating)return reply(409,{error:'busy'});
      updating=true;
      try{return reply(200,await (extensionApply?applyExtension(input,env):update(ref,env)));}
      catch(error){if(error.detail)console.error(error.detail);return reply(error.status||500,{error:error.code||'updateFailed',...error.conflict,...(error.detail&&{detail:error.detail})});}
      finally{updating=false;}
    }
    const mcp=/^\/api\/connectors\/mcp(?:\/([a-z][a-z0-9_-]{0,31}))?$/.exec(req.url||'');
    const extension=/^\/api\/extensions\/([a-z][a-z0-9-]{1,30})\/secrets$/.exec(req.url||'');
    // Remote MCP connection commands, token included (D65): read on request, never through Dagu.
    const remote=req.url==='/api/agent/remote';
    if(req.url!=='/api/composio/setup'&&!mcp&&!extension&&!remote)return reply(404,{error:'notFound'});
    const allowed=mcp?(mcp[1]?['PATCH','DELETE']:['POST']):['POST'];
    if(!allowed.includes(req.method))return reply(405,{error:'methodNotAllowed'});
    if(req.headers.origin!==origin||req.headers['sec-fetch-site']==='cross-site')return reply(403,{error:'origin'});
    if(req.method!=='DELETE'&&req.headers['content-type']?.split(';')[0]!=='application/json')return reply(415,{error:'invalidInput'});
    try {
      let body='';for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>8192)throw new SetupError('invalidInput',413);}
      let input;try{input=body?JSON.parse(body):{};}catch{throw new SetupError('invalidInput');}
      if(mcp){const op=req.method==='POST'?'create':req.method==='PATCH'?'enable':'remove';const result=await manage(op,mcp[1]||input.name,input,env);return reply(200,result);}
      if(extension)return reply(200,await saveExtension(extension[1],input,env));
      if(remote){
        const agent=require('./agent-remote.cjs');
        try{return reply(200,describeRemote(env));}catch(error){if(error instanceof agent.RemoteError)return reply(error.status,{error:error.code});throw error;}
      }
      const result=await save(input,env);reply(result.active?200:202,result);
    }catch(error){const known=error instanceof SetupError||error instanceof require('./managed-mcp.cjs').McpError||error instanceof require('./extension-secrets.cjs').SecretsError;reply(known?error.status:500,{error:known?error.code:'saveFailed'});}
  });
}
async function listenSocket(server,socket) {
  if(fs.existsSync(socket)) {
    const stat=fs.lstatSync(socket);
    if(!stat.isSocket()||stat.uid!==process.getuid())throw Error('unsafe connector setup socket');
    await new Promise((resolve,reject)=>{
      const probe=require('node:net').connect(socket);
      probe.once('connect',()=>{probe.destroy();reject(Error('connector setup already running'));});
      probe.once('error',error=>{if(error.code==='ECONNREFUSED'||error.code==='ENOENT')resolve();else reject(error);});
      probe.setTimeout(1000,()=>{probe.destroy();reject(Error('connector setup socket busy'));});
    });
    fs.unlinkSync(socket);
  }
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(socket,resolve);});
  fs.chmodSync(socket,0o600);
}
module.exports={validate,configure,createServer,listenSocket,runUpdate,SetupError};
if(require.main===module){
  const windows = process.platform === 'win32';
  const endpoint = windows ? 'FYSO_CONNECTOR_SETUP_PORT' : 'FYSO_CONNECTOR_SETUP_SOCKET';
  for(const name of ['FYSO_ROOT','FYSO_DATA','FYSO_OMB_PORT','FYSO_HTTP_PORT',endpoint,'FYSO_ADMIN_USER','FYSO_ADMIN_PASSWORD'])if(!process.env[name])throw new Error(`Missing ${name}`);
  process.umask(0o077);
  const server=createServer();
  const listen = windows ? require('./private-loopback.cjs').listenLoopback : listenSocket;
  Promise.resolve().then(()=>listen(server,process.env[endpoint])).catch(()=>{console.error('Connector setup listener unavailable');process.exitCode=1;});
  process.once('SIGTERM',()=>server.close(()=>process.exit(0)));
}
