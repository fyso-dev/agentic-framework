// Panel Observability: account pool helpers (template/framework/panel/src/lib/accounts.ts).
const {test}=require('node:test'),assert=require('node:assert/strict');
const lib=()=>import('../template/framework/panel/src/lib/accounts.ts');
const acct=(id,engine,kind,priority,extra={})=>({id,engine,kind,origin:'local',priority,status:'backup',fiveHour:null,weekly:null,monthUsd:null,cap:{},resetsAt:null,...extra});

test('accounts group by engine in priority order, unknown engine and priority last',async()=>{
  const {accountGroups}=await lib();
  const groups=accountGroups([
    acct('x',null,null,null,{origin:'biz'}),
    acct('c2','codex','api',1,{cap:{monthlyUsd:20},monthUsd:5}),
    acct('b','claude','subscription',null),
    acct('a2','claude','subscription',2,{fiveHour:{usedPercent:81,resetsAt:null},cap:{fiveHour:80}}),
    acct('a1','claude','subscription',1,{status:'active',weekly:{usedPercent:40,resetsAt:'2026-12-12T00:00:00Z'},cap:{weekly:90}}),
  ],{a1:{turns:3,input:10,output:5}},[{kind:'accountsAllOverCap',engine:'codex'}]);
  assert.deepEqual(groups.map(g=>g.engine),['claude','codex',null]);
  assert.deepEqual(groups[0].accounts.map(a=>a.id),['a1','a2','b']);
  assert.equal(groups[1].allOverCap,true);
  assert.equal(groups[0].allOverCap,false);
  const [a1,a2]=groups[0].accounts;
  assert.deepEqual(a1.windows.map(w=>[w.name,w.used,w.cap,w.level]),[['fiveHour',null,null,'unknown'],['weekly',40,90,'ok']]);
  assert.equal(a1.usage.turns,3);
  assert.equal(a2.windows[0].level,'over');
  assert.equal(a2.usage,null);
  const api=groups[1].accounts[0];
  assert.deepEqual(api.windows,[]);
  assert.deepEqual(api.budget,{used:5,cap:20,level:'ok'});
});

test('cap levels: over at the cap, warn near it; plain thresholds without one; unknown stays unknown',async()=>{
  const {capLevel}=await lib();
  assert.equal(capLevel(null,80),'unknown');
  assert.equal(capLevel(80,80),'over');
  assert.equal(capLevel(70,80),'warn');
  assert.equal(capLevel(10,80),'ok');
  assert.equal(capLevel(91,null),'down');
  assert.equal(capLevel(71,null),'warn');
  assert.equal(capLevel(1,null),'ok');
});

test('plain windows stay for engines outside the pool; account alerts get their own text',async()=>{
  const {uncoveredSubscription,alertKey}=await lib();
  const sub=[{instanceId:'claude',engine:'claude'},{instanceId:'codex',engine:'codex'},{instanceId:'x',engine:null}];
  assert.deepEqual(uncoveredSubscription(sub,[acct('a','claude','subscription',1)]).map(w=>w.instanceId),['codex','x']);
  assert.equal(uncoveredSubscription(sub,[]).length,3);
  assert.equal(alertKey({kind:'subscription',account:'a'}),'subscriptionAccount');
  assert.equal(alertKey({kind:'subscription'}),'subscription');
  assert.equal(alertKey({kind:'accountApiBudget',account:'a'}),'accountApiBudget');
});

test('panel locales carry every account key in both languages',()=>{
  const read=l=>require(`../template/framework/panel/src/locales/${l}.json`);
  const es=read('es'),en=read('en');
  const keys=o=>Object.entries(o).flatMap(([k,v])=>v&&typeof v==='object'?keys(v).map(x=>`${k}.${x}`):[k]);
  const accountKeys=keys(es.observ.accounts);
  assert.ok(accountKeys.length>10);
  assert.deepEqual(accountKeys.sort(),keys(en.observ.accounts).sort());
  for(const k of ['active','backup','overCap','signedOut','unknown'])assert.ok(es.observ.accounts.status[k]);
  for(const k of ['local','biz','default'])assert.ok(es.observ.accounts.origin[k]);
  for(const k of ['subscription','api'])assert.ok(es.observ.accounts.kind[k]);
  for(const k of ['subscriptionAccount','accountApiBudget','accountsAllOverCap'])assert.ok(es.observ.alert[k]&&en.observ.alert[k]);
});
