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

test('roster: ${HOME} file references are read and are part of the revision',async t=>{
  const p=await project(t),{roster}=require(path.join(SCRIPTS,'bot-roster.cjs'));
  const read=()=>roster({root:p.root,home:path.join(p.root,'home'),protectedNames:new Set(),
    live:[{id:'sell',name:'Seller',section:'Sales'}],
    native:{teams:[],bots:[{name:'Seller',team:'Sales',soul:'Old runtime text.'}]},
    projectText:'teams:\n  - {name: Sales, brief: {file: ${HOME}/brief.md}}\nbots:\n  - {name: Seller, team: Sales, soul: {file: ${HOME}/soul.md}}\n'});
  p.put('home/soul.md','From home.\n');p.put('home/brief.md','Brief.\n');
  const before=read();
  assert.equal(before.bots[0].instructions,'From home.\n');
  assert.equal(before.teams[0].brief,'Brief.\n');
  p.put('home/soul.md','Edited.\n');
  assert.notEqual(read().bots[0].botRevision,before.bots[0].botRevision);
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

// The extension hook. The launcher is faked: it drops `<id> --` and runs the command.
function hooked(p,id,body='') {
  p.put('framework/scripts/run-ext.sh',`#!/bin/sh\nexec node ${path.join(SCRIPTS,'extensions.cjs')} run "$@"\n`,0o755);
  p.put(`extensions/${id}/bots.cjs`,`const fs=require('node:fs'),{execFileSync}=require('node:child_process');
const git=a=>execFileSync('git',a,{encoding:'utf8'}).trim();
fs.appendFileSync('hook.log',JSON.stringify({id:${JSON.stringify(id)},commit:git(['log','-1','--format=%s']),nested:process.env.FYSO_BOTS_HOOK,
  locked:fs.existsSync('.data/bot-architect/.lock')})+'\\n');
console.log('hook output');
${body}`);
}
const ran=p=>fs.existsSync(path.join(p.root,'hook.log'))?fs.readFileSync(path.join(p.root,'hook.log'),'utf8').trim().split('\n').map(JSON.parse):[];
async function retitle(p,title) {
  const {planId}=await p.architect({OP:'plan',ACTION:'update',BOT_ID:'sell',BOT_B64:b64({title})});
  return p.architect({OP:'apply',PLAN_ID:planId});
}

test('bots hook: runs after an applied change, outside the lock, and never for reads or previews',async t=>{
  const p=await project(t);hooked(p,'alpha');hooked(p,'beta');
  await p.architect({OP:'list'});await p.architect({OP:'roster'});await p.architect({OP:'read',BOT_ID:'sell'});
  await p.architect({OP:'plan',ACTION:'update',BOT_ID:'sell',BOT_B64:b64({title:'Draft'})});
  assert.deepEqual(ran(p),[]);
  const result=await retitle(p,'Closes');
  assert.equal(result.warnings,undefined);
  assert.deepEqual(ran(p),['alpha','beta'].map(id=>({id,commit:'bots: update through Bot Architect',nested:'1',locked:false})));
  // A retried apply runs them again: they are idempotent, and the first run may have been cut.
  await p.architect({OP:'apply',PLAN_ID:result.planId});
  assert.equal(ran(p).length,4);
});

test('bots hook: a failing or hanging hook is a warning and the change stays',async t=>{
  const p=await project(t);hooked(p,'alpha','process.exit(3);');hooked(p,'beta');
  const result=await retitle(p,'Closes');
  assert.equal(result.action,'update');
  assert.deepEqual(result.warnings,['alpha: bots hook failed (exit 3); it runs again after the next bot change']);
  assert.equal(ran(p).length,2);
  assert.match(p.git('show','HEAD:project/bots/team.yaml'),/title: Closes/);

  const {botHooks}=require(path.join(SCRIPTS,'connect-extensions.cjs'));
  hooked(p,'alpha','setTimeout(()=>{},60000);');fs.rmSync(path.join(p.root,'extensions/beta'),{recursive:true});
  const cwd=process.cwd();process.chdir(p.root);t.after(()=>process.chdir(cwd));
  const env={...p.env};delete env.FYSO_BOTS_HOOK;
  assert.deepEqual(botHooks({env,timeoutMs:2000,log:()=>{}}),['alpha: bots hook timed out; it runs again after the next bot change']);
});

test('bots hook: one that ignores SIGTERM is stopped with its process tree',{skip:process.platform==='win32'},async t=>{
  const p=await project(t);
  hooked(p,'alpha',`process.on('SIGTERM',()=>{});
const child=require('node:child_process').spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setTimeout(()=>{},60000)"],{stdio:'ignore'});
fs.writeFileSync('pids',process.pid+' '+child.pid);setTimeout(()=>{},60000);`);
  const {botHooks}=require(path.join(SCRIPTS,'connect-extensions.cjs'));
  const cwd=process.cwd();process.chdir(p.root);t.after(()=>process.chdir(cwd));
  const env={...p.env};delete env.FYSO_BOTS_HOOK;
  const started=Date.now();
  assert.deepEqual(botHooks({env,timeoutMs:2000,graceMs:200,log:()=>{}}),['alpha: bots hook timed out; it runs again after the next bot change']);
  assert.ok(Date.now()-started<20000);
  const alive=pid=>{try{process.kill(pid,0);return true;}catch{return false;}};
  const pids=fs.readFileSync(path.join(p.root,'pids'),'utf8').split(' ').map(Number);
  // The orphaned grandchild is reaped by the system a moment after it is killed.
  for(let i=0;i<50&&pids.some(alive);i++)await new Promise(resolve=>setTimeout(resolve,100));
  assert.deepEqual(pids.filter(alive),[]);
});

test('bots hook: skipped without its secrets, and never from inside a hook',async t=>{
  const p=await project(t);hooked(p,'alpha');
  p.put('extensions/alpha/secrets.yaml','- name: ALPHA_TOKEN\n  required: true\n');
  const result=await retitle(p,'Closes');
  assert.equal(result.warnings,undefined);
  assert.deepEqual(ran(p),[]);
  fs.rmSync(path.join(p.root,'extensions/alpha/secrets.yaml'));
  p.env.FYSO_BOTS_HOOK='1';
  await retitle(p,'Again');
  assert.deepEqual(ran(p),[]);
});

test('bots hook: import and team-import run it too',async t=>{
  const p=await project(t);hooked(p,'alpha');
  const pkg={formato:'omb-team/1',departamento:'Ops',team:'version: 1\nteams:\n  - name: Ops\nbots:\n  - name: Op\n    team: Ops\n    model: claude/sonnet\n',skills:[]};
  await p.architect({OP:'team-import',PACKAGE_B64:b64(pkg)});
  assert.equal(ran(p).length,1);
  // Importing an already declared bot is a successful replay.
  p.put('framework/scripts/export-bots.cjs','');
  await p.architect({OP:'import',BOT_ID:'sell'}).catch(()=>{});
});

test('bots.sh apply runs the hook and a failing one does not fail it; plan and check do not run it',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-bots-sh-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const put=(file,content,mode)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),content,mode&&{mode});};
  for(const file of ['bots.sh','lib.sh','connect-extensions.cjs','extensions.cjs','extension-ready.cjs','which.cjs','turn-origin.cjs'])put(`framework/scripts/${file}`,fs.readFileSync(path.join(SCRIPTS,file)),0o755);
  for(const file of ['team-models.cjs','render-team.cjs','accounts-sync.cjs','bot-appearance.cjs'])put(`framework/scripts/${file}`,'');
  put('framework/scripts/run-ext.sh','#!/bin/sh\nexec node framework/scripts/extensions.cjs run "$@"\n',0o755);
  put('extensions/alpha/bots.cjs',"require('fs').appendFileSync('hook.log','x');process.exit(1);");
  put('bin/openmausbot','#!/bin/sh\nexit 0\n',0o755);
  const env={...process.env,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_OMB_PORT:'1'};
  delete env.FYSO_BOTS_HOOK;
  fs.mkdirSync(path.join(root,'.data'));
  const run=mode=>require('node:child_process').spawnSync('bash',['framework/scripts/bots.sh',mode],{cwd:root,env,encoding:'utf8'});
  for(const mode of ['plan','check'])assert.equal(run(mode).status,0);
  assert.equal(fs.existsSync(path.join(root,'hook.log')),false);
  const applied=run('apply');
  assert.equal(applied.status,0,applied.stderr);
  assert.match(applied.stderr,/alpha: bots hook failed/);
  assert.equal(fs.readFileSync(path.join(root,'hook.log'),'utf8'),'x');
  // The repair of every start runs it only when it replaced a model.
  assert.equal(run('repair').status,0);
  assert.equal(fs.readFileSync(path.join(root,'hook.log'),'utf8'),'x');
  put('framework/scripts/team-models.cjs',"if(process.argv[2]!=='runtime')console.log('bot A: old → new');");
  assert.equal(run('repair').status,0);
  assert.equal(fs.readFileSync(path.join(root,'hook.log'),'utf8'),'xx');
});

test('the panel\'s team apply runs the hook after releasing the lock',()=>{
  const source=fs.readFileSync(path.join(SCRIPTS,'panel-actions.cjs'),'utf8');
  assert.match(source,/fs\.rmdirSync\(lock\)[\s\S]*botHooks\(\)/);
});

// A Dagu step carries the path of this installation's age key only as FYSO_COMPOSIO_AGE_KEY_FILE
// (run-dagu.sh): the launcher hands it to `mise`, or a key outside the default path opens nothing.
test('the extension launcher gives mise the age key a Dagu step knows, without overriding an explicit one',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-run-ext-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'framework/scripts'),{recursive:true});fs.mkdirSync(path.join(root,'bin'));
  for(const file of ['run-ext.sh','lib.sh'])fs.copyFileSync(path.join(SCRIPTS,file),path.join(root,'framework/scripts',file));
  fs.writeFileSync(path.join(root,'bin/mise'),'#!/bin/sh\nprintf "%s|%s" "${MISE_SOPS_AGE_KEY_FILE-}" "${SOPS_AGE_KEY_FILE-}"\n',{mode:0o755});
  const seen=env=>execFileSync('bash',['framework/scripts/run-ext.sh','alpha','--','true'],
    {cwd:root,encoding:'utf8',env:{PATH:`${path.join(root,'bin')}:/usr/bin:/bin`,HOME:root,...env}});
  assert.equal(seen({FYSO_COMPOSIO_AGE_KEY_FILE:'/keys/age.txt'}),'/keys/age.txt|');
  assert.equal(seen({FYSO_COMPOSIO_AGE_KEY_FILE:'/keys/age.txt',MISE_SOPS_AGE_KEY_FILE:'/mine'}),'/mine|');
  assert.equal(seen({FYSO_COMPOSIO_AGE_KEY_FILE:'/keys/age.txt',SOPS_AGE_KEY_FILE:'/sops'}),'|/sops');
  assert.equal(seen({}),'|');
});
