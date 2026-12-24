// Shared bots (D123): what the Bot Architect offers a caller that shows and edits the project's
// bots, and the extension hook that runs after they change.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');
const {execFileSync,execFile}=require('node:child_process'),{promisify}=require('node:util');
const YAML=require('yaml');

const SCRIPTS=path.join(__dirname,'../template/framework/scripts');
const b64=value=>Buffer.from(JSON.stringify(value)).toString('base64');
const TEAM=`version: 1
teams:
  - name: Crew
    brief: {file: briefs/crew.md}
  - name: Sales
    brief: Sell well.
defaults:
  cwd: \${FYSO_ROOT}
bots:
  - name: Crew Developer
    team: Crew
    model: claude/sonnet
    soul: Writes code.
  - name: Bot Architect
    model: claude/sonnet
    soul: {file: \${FYSO_ROOT}/framework/bots/souls/architect.md}
  - name: MausBot
    chief: true
    model: claude/sonnet
    soul: Chief.
  - name: Seller
    team: Sales
    title: Sells
    model: claude/sonnet
    soul: Sells.
`;

// A project with its own fake OpenMausBot: the running bots live in live.json, and `team export`
// answers with the native form of them (instructions inline), as OpenMausBot does.
async function project(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-shared-bots-')),bin=path.join(root,'bin');
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(file,content,mode)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),content,mode&&{mode});};
  put('.gitignore','bin/\n.data/\nlive.json\n');
  put('project/bots/team.yaml',TEAM);
  put('project/bots/briefs/crew.md','Ship carefully.\n');
  put('framework/bots/souls/architect.md','Designs bots.\n');
  put('framework/scripts/check-paths.cjs',fs.readFileSync(path.join(SCRIPTS,'check-paths.cjs')));
  put('framework/scripts/snapshot.cjs','');
  const live=[
    {id:'dev',name:'Crew Developer',section:'Crew',model:'claude/sonnet',soul:'Writes code.'},
    {id:'arch',name:'Bot Architect',section:'',model:'claude/sonnet',soul:'Designs bots.\n'},
    {id:'chief',name:'MausBot',section:'',model:'claude/sonnet',soul:'Chief.',chiefOfStaff:true},
    {id:'sell',name:'Seller',section:'Sales',title:'Sells',model:'claude/sonnet',soul:'Sells.'},
  ];
  put('live.json',JSON.stringify(live));
  put('bin/gitleaks','#!/bin/sh\nexit 0\n',0o755);
  put('bin/openmausbot',`#!/usr/bin/env node
const fs=require('node:fs'),args=process.argv.slice(2),[cmd,sub,file]=args,live=JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root,'live.json'))}));
if(cmd==='team'&&sub==='export'){
  fs.writeFileSync(args[args.indexOf('--out')+1],JSON.stringify({version:1,teams:[{name:'Crew',brief:'Ship carefully.'},{name:'Sales',brief:'Sell well.'}],
    bots:live.map(b=>({name:b.name,...(b.section&&{team:b.section}),...(b.title&&{title:b.title}),soul:b.soul,model:b.model,approval:'ask',computer:'off'}))}));
  process.exit(0);
}
if(cmd==='team'&&sub==='apply'){
  const patch=JSON.parse(fs.readFileSync(file,'utf8')).bots[0];
  let bot=live.find(b=>b.name===(patch.was||patch.name)),created=0;
  if(!bot){bot={id:'new',section:''};live.push(bot);created=1;}
  if(!args.includes('--dry-run')){for(const f of ['name','title','model','soul'])if(patch[f]!==undefined)bot[f]=patch[f];if(patch.team)bot.section=patch.team;
    fs.writeFileSync(${JSON.stringify(path.join(root,'live.json'))},JSON.stringify(live));}
  console.log(JSON.stringify({created,changed:1-created,deleted:0,plan:[]}));
}
`,0o755);
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  git('init','-q');git('config','user.name','Test');git('config','user.email','test@example.invalid');git('add','.');git('commit','-qm','initial');
  const server=http.createServer((req,res)=>{
    res.setHeader('content-type','application/json');
    const bots=JSON.parse(fs.readFileSync(path.join(root,'live.json'),'utf8')).map(b=>({...b,modelSelection:b.model,activity:'idle'}));
    res.end(JSON.stringify(req.url.startsWith('/api/bots')?{bots}:{sections:['Crew','Sales']}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const env={...process.env,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_OMB_PORT:String(server.address().port),PATH:bin+path.delimiter+process.env.PATH};
  for(const name of ['OP','ACTION','BOT_ID','BOT_B64','PLAN_ID','BOT_REVISION','ORIGIN','ACTOR'])delete env[name];
  const architect=async extra=>JSON.parse((await promisify(execFile)(process.execPath,[path.join(SCRIPTS,'bot-architect.cjs')],{env:{...env,...extra}})).stdout);
  const roster=async()=>(await architect({OP:'roster'}));
  const bot=async name=>(await roster()).bots.find(b=>b.name===name);
  const refuses=(extra,pattern)=>assert.rejects(architect(extra),error=>pattern.test(error.stderr)||assert.fail(error.stderr));
  return {root,put,env,git,architect,roster,bot,refuses};
}

test('roster: every bot with its team, instructions as text, lock and revision, and each brief once',async t=>{
  const p=await project(t);
  const result=await p.roster();
  assert.equal(result.version,1);
  assert.deepEqual(result.teams,[{name:'Crew',brief:'Ship carefully.\n',briefFromFile:true},{name:'Sales',brief:'Sell well.',briefFromFile:false}]);
  assert.deepEqual(result.bots.map(b=>b.name),['Crew Developer','Bot Architect','MausBot','Seller']);
  const [dev,architect,chief,seller]=result.bots;
  assert.deepEqual({...seller,botRevision:'-'},{id:'sell',name:'Seller',title:'Sells',team:'Sales',model:'claude/sonnet',
    instructions:'Sells.',instructionsFromFile:false,declared:true,renamable:true,locked:null,botRevision:'-'});
  assert.equal(dev.title,'');
  assert.equal(architect.instructions,'Designs bots.\n');
  assert.equal(architect.instructionsFromFile,true);
  assert.equal(architect.locked.code,'bot-architect');
  assert.equal(architect.renamable,false);
  assert.equal(chief.renamable,false);
  assert.equal(chief.locked,null);
  for(const b of result.bots)assert.match(b.botRevision,/^[a-f0-9]{64}$/);
  assert.deepEqual(fs.readdirSync(path.join(p.root,'.data/bot-architect')),[]);
});

test('roster: a bot an extension manages is visible and locked with its owner',async t=>{
  const p=await project(t);
  p.put('project/bots/managed.json',JSON.stringify({version:1,owners:{biz:{departments:['Sales'],bots:{Seller:'x'}}}}));
  assert.deepEqual((await p.bot('Seller')).locked,{code:'managed',reason:'managed by biz; change it there'});
});

test('list and read carry the same per-bot revision; only that bot\'s changes move it',async t=>{
  const p=await project(t);
  const before=await p.roster(),rev=name=>before.bots.find(b=>b.name===name).botRevision;
  const listed=(await p.architect({OP:'list'})).bots.find(b=>b.id==='sell');
  assert.equal(listed.botRevision,rev('Seller'));
  assert.equal((await p.architect({OP:'read',BOT_ID:'sell'})).botRevision,rev('Seller'));
  // A native change of another bot, then of this one's declaration only, then of its live profile.
  const live=()=>JSON.parse(fs.readFileSync(path.join(p.root,'live.json'),'utf8'));
  const setLive=(id,fields)=>p.put('live.json',JSON.stringify(live().map(b=>b.id===id?{...b,...fields}:b)));
  setLive('dev',{title:'Other'});
  assert.equal((await p.bot('Seller')).botRevision,rev('Seller'));
  p.put('project/bots/team.yaml',TEAM.replace('title: Sells','title: Sells more'));
  const declared=(await p.bot('Seller')).botRevision;
  assert.notEqual(declared,rev('Seller'));
  setLive('sell',{soul:'Tuned.'});
  assert.notEqual((await p.bot('Seller')).botRevision,declared);
  // A soul file's content is part of its bot's revision.
  p.put('framework/bots/souls/architect.md','Changed.\n');
  assert.notEqual((await p.bot('Bot Architect')).botRevision,rev('Bot Architect'));
});

test('list still answers when team.yaml cannot be parsed for revisions',async t=>{
  const p=await project(t);
  p.put('project/bots/team.yaml','bots: [');
  const bots=(await p.architect({OP:'list'})).bots;
  assert.equal(bots.length,4);
  assert.ok(bots.every(b=>b.botRevision===null));
});

test('plan refuses a bot that changed since it was opened, and malformed origin, actor or revision',async t=>{
  const p=await project(t);
  const {botRevision}=await p.bot('Seller');
  const plan={OP:'plan',ACTION:'update',BOT_ID:'sell',BOT_B64:b64({title:'Closes'})};
  assert.match((await p.architect({...plan,BOT_REVISION:botRevision})).planId,/^[a-f0-9]{64}$/);
  await p.refuses({...plan,BOT_REVISION:'0'.repeat(64)},/^bot changed: Seller/);
  await p.refuses({...plan,BOT_REVISION:'latest'},/invalid BOT_REVISION/);
  await p.refuses({OP:'plan',ACTION:'create',BOT_B64:b64({name:'N',model:'claude/sonnet',soul:'S'}),BOT_REVISION:botRevision},/applies to update and delete/);
  for(const ORIGIN of ['Crew','1x','a b','x'.repeat(33)])await p.refuses({...plan,ORIGIN},/ORIGIN/);
  for(const ACTOR of ['two\nlines','tab\there','x'.repeat(81),'bell\u0007','rtl\u202e'])await p.refuses({...plan,ACTOR},/ACTOR/);
  const plain=await p.architect(plan),named=await p.architect({...plan,ORIGIN:'crew',ACTOR:'Ana'});
  assert.notEqual(plain.planId,named.planId);
});

test('apply writes origin and actor as commit trailers, never through a shell',async t=>{
  const p=await project(t);
  const actor='Ana $(touch pwned) `touch pwned` "q"';
  const {planId}=await p.architect({OP:'plan',ACTION:'update',BOT_ID:'sell',BOT_B64:b64({title:'Closes'}),ORIGIN:'crew',ACTOR:actor});
  await p.architect({OP:'apply',PLAN_ID:planId});
  assert.equal(p.git('log','-1','--format=%s'),'bots: update through Bot Architect');
  assert.equal(p.git('log','-1','--format=%(trailers:key=Fyso-Origin,valueonly)').trim(),'crew');
  assert.equal(p.git('log','-1','--format=%(trailers:key=Fyso-Actor,valueonly)').trim(),actor);
  assert.equal(fs.existsSync(path.join(p.root,'pwned')),false);
  assert.equal(YAML.parse(p.git('show','HEAD:project/bots/team.yaml').replaceAll('${FYSO_ROOT}','x')).bots.find(b=>b.name==='Seller').title,'Closes');
});

test('the workflow passes the new parameters with empty defaults and no shell line',()=>{
  const dag=YAML.parse(fs.readFileSync(path.join(__dirname,'../template/framework/workflows/bot-architect.yaml'),'utf8'));
  for(const name of ['BOT_REVISION','ORIGIN','ACTOR'])assert.ok(dag.params.some(param=>param[name]===''),name);
  assert.deepEqual(dag.steps.map(s=>s.run),['node framework/scripts/bot-architect.cjs']);
});
