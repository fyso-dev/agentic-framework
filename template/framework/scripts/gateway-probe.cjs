// Identify this installation on every configured gateway host without exposing its paths.
const {createHash}=require('node:crypto');
const probePath='/.well-known/fyso-gateway';
const identity=env=>createHash('sha256').update(`${String(env.FYSO_ROOT||'').replaceAll('\\','/')}\0${env.FYSO_HTTP_PORT}`).digest('hex');

function hosts(routes) {
  return [...new Set((routes||[]).flatMap(route=>(route.match||[]).flatMap(match=>match.host||[])))];
}

function withGatewayProbe(config,env=process.env) {
  for(const server of Object.values(config.apps?.http?.servers||{})) {
    const names=hosts(server.routes);
    if(!names.length)continue;
    server.routes.unshift({
      match:[{host:names,path:[probePath],method:['HEAD']}],
      handle:[{handler:'static_response',status_code:204,headers:{
        'X-Fyso-Gateway':[identity(env)],'Cache-Control':['no-store'],
      }}],
      terminal:true,
    });
  }
  return config;
}

async function check(env=process.env,fetcher=globalThis.fetch,print=console.log) {
  const domain=(env.FYSO_WEB_DOMAIN||'').toLowerCase();
  if(env.FYSO_WEB_SCHEME!=='https'||!domain||domain==='localhost'||domain.endsWith('.localhost')){
    print('warn public gateway check skipped (no public HTTPS domain)');
    return true;
  }
  const port=env.FYSO_CADDY_ADMIN_PORT;
  if(!/^\d{1,5}$/.test(port||''))throw Error('invalid Caddy admin port');
  const admin=await fetcher(`http://127.0.0.1:${port}/config/apps/http/servers`,{signal:AbortSignal.timeout(3000),redirect:'error'});
  if(!admin.ok)throw Error('could not read active gateway hosts');
  const names=[...new Set(Object.values(await admin.json()).flatMap(server=>hosts(server.routes)))];
  const dns=/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;
  const publicHosts=names.filter(name=>dns.test(name)&&!name.endsWith('.localhost'));
  if(!publicHosts.length){print('warn no concrete public gateway hosts');return true;}
  const results=await Promise.all(publicHosts.map(async name=>{
    try{
      const response=await fetcher(`https://${name}${probePath}`,{
        method:'HEAD',signal:AbortSignal.timeout(5000),redirect:'manual',
        headers:{'Cache-Control':'no-cache'},
      });
      return response.status===204&&response.headers.get('x-fyso-gateway')===identity(env)
        ? ['ok',name] : ['bad',name];
    }catch{return ['warn',name];}
  }));
  for(const [status,name] of results)print(`${status} ${name}`);
  return !results.some(([status])=>status==='bad');
}

module.exports={withGatewayProbe,check};
if(require.main===module){
  if(process.argv[2]==='prepare'){
    const fs=require('node:fs');
    process.stdout.write(JSON.stringify(withGatewayProbe(JSON.parse(fs.readFileSync(0,'utf8')))));
  }else check().then(ok=>{if(!ok)process.exitCode=1;}).catch(error=>{
    console.error(error.message);
    process.exitCode=1;
  });
}
