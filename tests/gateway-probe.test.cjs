const assert=require('node:assert/strict');
const {test}=require('node:test');
const {withGatewayProbe,check}=require('../template/framework/scripts/gateway-probe.cjs');

const env={FYSO_ROOT:'/fixture/project',FYSO_HTTP_PORT:'8400',FYSO_CADDY_ADMIN_PORT:'8408',
  FYSO_WEB_SCHEME:'https',FYSO_WEB_DOMAIN:'example.test'};
const configured=()=>({apps:{http:{servers:{main:{routes:[
  {match:[{host:['panel.example.test','dagu.example.test']}]},
  {match:[{host:['biz.example.test','panel.localhost','*.example.test']}]},
]}}}}});

test('gateway identifies the installation at each configured host before app routes',()=>{
  const routes=withGatewayProbe(configured(),env).apps.http.servers.main.routes;
  const probe=routes[0];
  assert.equal(routes.length,3);
  assert.deepEqual(probe.match,[{host:['panel.example.test','dagu.example.test','biz.example.test','panel.localhost','*.example.test'],
    path:['/.well-known/fyso-gateway'],method:['HEAD']}]);
  assert.equal(probe.terminal,true);
  assert.equal(probe.handle[0].status_code,204);
  assert.notDeepEqual(probe.handle,withGatewayProbe(configured(),{...env,FYSO_ROOT:'/fixture/other'}).apps.http.servers.main.routes[0].handle);
});

test('public gateway check fails on a foreign host and warns on network errors',async()=>{
  const {servers}=withGatewayProbe(configured(),env).apps.http;
  const identity=servers.main.routes[0].handle[0].headers['X-Fyso-Gateway'][0];
  const seen=[];
  const request=async(url,options)=>{
    if(url.startsWith('http://127.0.0.1:'))return Response.json(servers);
    assert.equal(options.method,'HEAD');
    assert.equal(options.redirect,'manual');
    if(url.includes('dagu.'))throw new TypeError('offline');
    if(url.includes('biz.'))return new Response(null,{status:204,headers:{'X-Fyso-Gateway':'foreign'}});
    return new Response(null,{status:204,headers:{'X-Fyso-Gateway':identity}});
  };
  assert.equal(await check(env,request,line=>seen.push(line)),false);
  assert.deepEqual(seen,['ok panel.example.test','warn dagu.example.test','bad biz.example.test']);
  assert.equal(await check({...env,FYSO_WEB_SCHEME:'http'},()=>assert.fail('local doctor should make no requests'),()=>{}),true);
});
