// Conversational CRUD is orchestration: native OMB partial teams + Dagu + Git snapshots.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const protectedNames=new Set(['mausbot','workflow architect','run operator','builder','bot architect']);
const key=name=>String(name).trim().toLowerCase();
const sha=value=>crypto.createHash('sha256').update(value).digest('hex');
const canonical=value=>JSON.stringify(value);
// `team` places the bot in an existing OMB team (D81); `chief`, `manages` and rooms stay out:
// bot-management powers need a person's explicit decision in team.yaml.
const allowed=new Set(['name','title','description','model','soul','approval','computer','cwd','tools','team']);
function validatePatch(input,root) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw new Error('expected one native bot entry');
  for(const field of Object.keys(input)) if(!allowed.has(field)) throw new Error(`unsupported profile field: ${field}`);
  const value={...input};
  for(const [field,text] of Object.entries(value)) if(field!=='tools' && typeof text!=='string') throw new Error(`${field} must be text`);
  if(value.tools!==undefined) value.tools=require('./connections.cjs').validateTools(value.tools);
  if(value.name!==undefined && !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u.test(value.name)) throw new Error('invalid bot name');
  if(value.team!==undefined) {
    value.team=value.team.trim();
    if(!/^[^\r\n]{1,60}$/u.test(value.team)) throw new Error('team must be one line of at most 60 characters');
  }
  if(value.approval!==undefined && !['ask','full'].includes(value.approval)) throw new Error('approval must be ask or full');
  if(value.computer!==undefined && value.computer!=='off') throw new Error('this surface supports computer off only');
  if(value.cwd!==undefined && !['${FYSO_ROOT}',root].includes(value.cwd)) throw new Error('cwd must be the project root');
  if(value.cwd) value.cwd='${FYSO_ROOT}';
  if(value.model!==undefined && !/^[\w.-]+\/[\w.\/:_-]+$/.test(value.model)) throw new Error('model must be a native engine/model identifier');
  return value;
}
function guardTarget(bot,action,patch={}) {
  if(!bot) throw new Error('exact bot ID was not found');
  if(key(bot.name)==='bot architect') throw new Error('Bot Architect cannot change its own active profile');
  // A bot an extension manages from its source of truth (managed-bots.cjs) changes there.
  require('./managed-bots.cjs').guardBot(process.env.FYSO_ROOT||process.cwd(),bot.name);
  if(action==='delete' && (bot.chiefOfStaff || protectedNames.has(key(bot.name)))) throw new Error('framework/chief bots cannot be deleted');
  if(patch.name && key(patch.name)!==key(bot.name) && (bot.chiefOfStaff || protectedNames.has(key(bot.name)))) throw new Error('framework/chief bots cannot be renamed');
  if(action==='delete' && (bot.busy || bot.waitingForTeammates || (bot.activity && bot.activity!=='idle') || (bot.tasks||[]).some(t=>t.busy))) throw new Error('the bot is active; wait until it is idle');
}
function yamlLib() {return require('./which.cjs').yaml();}

// After a change of the project's bots, the extensions' `bots.cjs` hooks (D123), outside the lock.
async function main(env=process.env) {
  const result=await operate(env);
  if(!['apply','import','team-import'].includes(env.OP) || !require('node:fs').globSync('extensions/*/bots.cjs').length) return result;
  const warnings=require('./connect-extensions.cjs').botHooks({env});
  return warnings.length?{...result,warnings}:result;
}

async function operate(env) {
  const root=env.FYSO_ROOT,data=env.FYSO_DATA,port=env.FYSO_OMB_PORT;
  if(!root||!data||!port) throw new Error('run through mise with project environment');
  process.chdir(root);
  const base=path.join(data,'bot-architect'),projectFile=path.join(root,'project/bots/team.yaml');
  fs.mkdirSync(base,{recursive:true,mode:0o700});
  const yaml=yamlLib();
  const cli=(args)=>{
    try{return require('./omb-cli.cjs').ombExec([...args,'--port',String(port)]);}
    catch(error){
      let detail;try{detail=JSON.parse(String(error.stdout)).error;}catch{}
      throw new Error(typeof detail==='string'?`OpenMausBot: ${detail}`:'OpenMausBot command failed; inspect the native run logs');
    }
  };
  // A fresh connection per request: the sync steps below (snapshot, CLI, git) block the event loop past
  // OpenMausBot's keep-alive, so a pooled socket may already be closed when it is reused ("fetch failed").
  const request=(url,init={})=>fetch(url,{...init,headers:{...init.headers,connection:'close'}});
  async function sections() {const res=await request(`http://127.0.0.1:${port}/api/sidebar-sections`,{signal:AbortSignal.timeout(10000)});if(!res.ok)throw new Error('native team list unavailable');return (await res.json()).sections??[];}
  async function bots() {const res=await request(`http://127.0.0.1:${port}/api/bots`,{signal:AbortSignal.timeout(10000)});if(!res.ok)throw new Error('native bot list unavailable');return (await res.json()).bots;}
  async function state() {
    const live=await bots();
    // A folder of its own: a read-only `roster` may run beside the Dagu run (an extension's bots hook).
    const dir=fs.mkdtempSync(path.join(base,'export.'));
    try {
      const exported=path.join(dir,'team.yaml');cli(['team','export','--out',exported]);
      const native=yaml.parse(fs.readFileSync(exported,'utf8'));
      const projectText=fs.readFileSync(projectFile,'utf8');
      const profiles=require('./bot-roster.cjs').inlineExport(native,{root,base:dir});
      // Accounts run bots on generated instances: a bot's account is not a change of its profile.
      const accounts=require('./accounts-sync.cjs');accounts.portableTeam(profiles,accounts.readInstanceMap(data));
      return {live,native,profiles,projectText,digest:sha(canonical(native)+projectText+canonical(live.map(b=>[b.id,b.name]).sort()))};
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
  }
  const roster=current=>require('./bot-roster.cjs').roster({root,live:current.live,native:current.profiles,projectText:current.projectText,protectedNames});
  const op=env.OP||'list';
  if(op==='connections')return require('./connections.cjs').inventory(env);
  if(op==='import')return require('./import-bot.cjs').importBot(env);
  if(op.startsWith('team-'))return teamTemplate(op,env,{root,base,port}).catch(error=>{throw new Error(error.detail?`${error.message}: ${error.detail}`:error.message);});
  if(op==='list') {
    // The list stays usable when the export or team.yaml cannot be read; revisions are then unknown.
    let live,revisions=new Map();
    try {const current=await state();live=current.live;revisions=new Map(roster(current).bots.map(b=>[b.id,b.botRevision]));}
    catch {live=await bots();}
    return {bots:live.map(b=>({id:b.id,name:b.name,team:b.section||'',title:b.title,model:b.modelSelection,busy:b.busy,activity:b.activity,botRevision:revisions.get(b.id)??null}))};
  }
  if(op==='roster') return roster(await state());
  if(op==='read') {
    const current=await state(),bot=current.live.find(b=>b.id===env.BOT_ID);
    if(!bot)throw new Error('exact bot ID was not found');
    if(current.live.filter(b=>key(b.name)===key(bot.name)).length!==1)throw new Error('native team name is ambiguous across teams');
    return {id:bot.id,bot:current.native.bots?.find(b=>key(b.name)===key(bot.name)),mcpServers:bot.mcpServers??null,revision:current.digest,botRevision:roster(current).bots.find(b=>b.id===bot.id)?.botRevision??null};
  }
  if(op==='plan') {
    const action=env.ACTION;
    if(!['create','update','delete'].includes(action))throw new Error('ACTION must be create, update or delete');
    const origin=env.ORIGIN||'',actor=env.ACTOR||'',expected=env.BOT_REVISION||'';
    if(origin && !/^[a-z][a-z0-9-]{0,31}$/.test(origin))throw new Error('ORIGIN must be a short lowercase name');
    if(actor && !/^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]{1,80}$/u.test(actor))throw new Error('ACTOR must be one printable line of at most 80 characters');
    if(expected && !/^[a-f0-9]{64}$/.test(expected))throw new Error('invalid BOT_REVISION');
    if(expected && action==='create')throw new Error('BOT_REVISION applies to update and delete');
    const current=await state();
    if(expected) {
      const now=roster(current).bots.find(b=>b.id===env.BOT_ID);
      if(now?.botRevision!==expected)throw new Error(`bot changed: ${now?.name??'it'} is not as it was opened; read it again`);
    }
    let patch={};
    if(action!=='delete') {
      if(!env.BOT_B64 || env.BOT_B64.length>90000)throw new Error('BOT_B64 must encode one small native bot entry');
      patch=validatePatch(JSON.parse(Buffer.from(env.BOT_B64,'base64').toString('utf8')),root);
    }
    const target=current.live.find(b=>b.id===env.BOT_ID);
    if(target && current.live.filter(b=>key(b.name)===key(target.name)).length!==1)throw new Error('native team name is ambiguous across teams');
    if(action==='create') {
      if(!patch.name||!patch.model||!patch.soul)throw new Error('create requires name, model and inline soul');
      if(current.live.some(b=>key(b.name)===key(patch.name)))throw new Error('bot name already exists');
      patch={approval:'ask',computer:'off',cwd:'${FYSO_ROOT}',...patch};
    } else guardTarget(target,action,patch);
    if(action==='update' && patch.name && current.live.some(b=>b.id!==target.id && key(b.name)===key(patch.name)))throw new Error('bot name already exists');
    if(patch.team!==undefined) {
      // Only an existing team: creating one (and its brief) is a team.yaml decision.
      const team=(await sections()).find(name=>key(name)===key(patch.team));
      if(!team)throw new Error('team does not exist; declare it in project/bots/team.yaml first');
      patch.team=team;
    }
    let connectionsRevision;
    if(patch.tools) connectionsRevision=await require('./connections.cjs').checkSelection(patch.tools,env,target,request);
    const plan={...(connectionsRevision ? {connectionsRevision} : {}),action,targetId:target?.id||null,targetName:target?.name||null,patch,base:current.digest,...(origin&&{origin}),...(actor&&{actor})};
    const planId=sha(canonical(plan)),dir=path.join(base,'plans',planId);
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    fs.writeFileSync(path.join(dir,'plan.json'),canonical(plan),{mode:0o600});
    let preview;
    if(action==='delete') preview={plan:[`delete bot ${target.name} (${target.id})`],created:0,changed:0,deleted:1};
    else {
      const desired={...patch,name:patch.name||target.name};
      if(action==='update' && patch.name && patch.name!==target.name)desired.was=target.name;
      const candidate=JSON.stringify({version:1,bots:[desired]}).replaceAll('${FYSO_ROOT}',root);
      const candidateFile=path.join(dir,'team.json');fs.writeFileSync(candidateFile,candidate,{mode:0o600});
      execFileSync('gitleaks',['dir',dir,'--no-banner','--redact'],{stdio:['ignore','ignore','pipe']});
      preview=JSON.parse(cli(['team','apply',candidateFile,'--dry-run','--json']));
      if(preview.deleted || preview.created!==(action==='create'?1:0) || preview.changed>(action==='update'?1:0))throw new Error('native preview would change an unrelated bot');
    }
    return {planId,action,botId:target?.id||null,preview};
  }
  if(op!=='apply')throw new Error('OP must be list, roster, read, plan or apply');
  if(!/^[a-f0-9]{64}$/.test(env.PLAN_ID||''))throw new Error('invalid PLAN_ID');
  const dir=path.join(base,'plans',env.PLAN_ID),receipt=path.join(dir,'receipt.json');
  if(fs.existsSync(receipt))return {...JSON.parse(fs.readFileSync(receipt,'utf8')),replayed:true};
  const plan=JSON.parse(fs.readFileSync(path.join(dir,'plan.json'),'utf8'));
  if(sha(canonical(plan))!==env.PLAN_ID)throw new Error('plan integrity check failed');
  const lock=path.join(base,'.lock');fs.mkdirSync(lock);
  try {
    const current=await state();
    if(current.digest!==plan.base)throw new Error('plan is stale; request a fresh preview');
    const target=current.live.find(b=>b.id===plan.targetId);
    if(plan.patch.tools && await require('./connections.cjs').checkSelection(plan.patch.tools,env,target,request)!==plan.connectionsRevision)throw new Error('connections changed; request a fresh preview');
    if(plan.action!=='create')guardTarget(target,plan.action,plan.patch);
    // Build and scan the future project file BEFORE touching the runtime.
    const marker='__FYSO_ROOT__';
    const doc=yaml.parseDocument(fs.readFileSync(projectFile,'utf8').replaceAll('${FYSO_ROOT}',marker));
    if(doc.errors.length)throw new Error('project team file is invalid');
    const declared=doc.toJS().bots||[];
    const index=declared.findIndex(b=>key(b.name)===key(plan.targetName));
    if(plan.action==='delete') {if(index>=0)doc.get('bots').items.splice(index,1);}
    else if(index>=0)for(const [field,value] of Object.entries(plan.patch))doc.setIn(['bots',index,field],typeof value==='string'?value.replaceAll('${FYSO_ROOT}',marker):value);
    else doc.addIn(['bots'],{name:plan.patch.name||plan.targetName,...Object.fromEntries(Object.entries(plan.patch).map(([k,v])=>[k,typeof v==='string'?v.replaceAll('${FYSO_ROOT}',marker):v]))});
    const projectText=doc.toString().replaceAll(marker,'${FYSO_ROOT}');
    fs.writeFileSync(path.join(dir,'project.yaml'),projectText,{mode:0o600});
    execFileSync('gitleaks',['dir',dir,'--no-banner','--redact'],{stdio:['ignore','ignore','pipe']});
    const snapshot=()=>{for(const step of ['bots','memory','commit'])execFileSync(process.execPath,['framework/scripts/snapshot.cjs',step],{stdio:['ignore','pipe','pipe'],windowsHide:true});};
    snapshot();
    const before=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
    let native;
    if(plan.action==='delete') {
      guardTarget((await bots()).find(b=>b.id===plan.targetId),'delete');
      const res=await request(`http://127.0.0.1:${port}/api/bots/${encodeURIComponent(plan.targetId)}`,{method:'DELETE',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(10000)});
      if(!res.ok)throw new Error('native exact-ID deletion failed');native={deleted:1};
    } else native=JSON.parse(cli(['team','apply',path.join(dir,'team.json'),'--json']));
    const verified=await bots();
    const desiredName=plan.patch.name||plan.targetName;
    const found=verified.find(b=>key(b.name)===key(desiredName));
    if(plan.action==='delete' && verified.some(b=>b.id===plan.targetId))throw new Error('native deletion did not remove the target');
    if(plan.action==='create' && (!found || native.created!==1))throw new Error('native creation result did not match the plan');
    if(plan.action==='update' && (!found || found.id!==plan.targetId || native.created))throw new Error('native update changed target identity');
    if(plan.patch.team!==undefined && key(found?.section||'')!==key(plan.patch.team))throw new Error('native team did not match the plan');
    if(plan.patch.tools && canonical(require('./connections.cjs').validateTools(found?.toolScope||{}))!==canonical(plan.patch.tools))throw new Error('native tool selection did not match the plan');
    fs.writeFileSync(projectFile,projectText);
    execFileSync('git',['add','--','project/bots/team.yaml']);
    // Only the file committed here, as the snapshot does (D88): a template source saved elsewhere must not block it.
    execFileSync(process.execPath,['framework/scripts/check-paths.cjs','project/bots/team.yaml'],{stdio:['ignore','pipe','pipe'],windowsHide:true});
    try{execFileSync('git',['diff','--cached','--quiet','--','project/bots/team.yaml']);}
    catch{
      const trailers=[plan.origin&&`Fyso-Origin: ${plan.origin}`,plan.actor&&`Fyso-Actor: ${plan.actor}`].filter(Boolean).join('\n');
      execFileSync('git',['commit','-q','-m',`bots: ${plan.action} through Bot Architect`,...(trailers?['-m',trailers]:[]),'--','project/bots/team.yaml']);
    }
    snapshot();
    const live=await bots(),name=plan.patch.name||plan.targetName;
    const result={action:plan.action,planId:env.PLAN_ID,botId:plan.action==='delete'?plan.targetId:live.find(b=>key(b.name)===key(name))?.id,name,beforeCommit:before,commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),native};
    fs.writeFileSync(receipt,canonical(result),{mode:0o600});return result;
  } finally {fs.rmdirSync(lock);}
}

// Stage large package JSON through stdin; only a SHA-256 reference crosses Dagu's environment.
function stagePackage(data, env=process.env) {
  const limit=require('./team-template.cjs').MAX_BYTES;
  if(!env.FYSO_DATA || !Buffer.isBuffer(data) || data.length>limit) throw new Error('too_large');
  const pkg=JSON.parse(data.toString('utf8'));
  require('./team-template.cjs').validate(pkg);
  const ref=sha(data), dir=path.join(env.FYSO_DATA,'bot-architect','imports');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  try {fs.writeFileSync(path.join(dir,ref),data,{flag:'wx',mode:0o600});}
  catch(error) {if(error.code!=='EEXIST')throw error;}
  return {packageRef:ref};
}
async function stageFromStdin(env=process.env) {
  const chunks=[]; let size=0;
  for await (const chunk of process.stdin) {
    size+=chunk.length;
    if(size>require('./team-template.cjs').MAX_BYTES)throw new Error('too_large');
    chunks.push(chunk);
  }
  return stagePackage(Buffer.concat(chunks),env);
}
function stagedPackage(ref, base) {
  if(!/^[a-f0-9]{64}$/.test(ref))throw new Error('invalid PACKAGE_REF');
  const fd=fs.openSync(path.join(base,'imports',ref),fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const stat=fs.fstatSync(fd);
    if(!stat.isFile() || stat.size>require('./team-template.cjs').MAX_BYTES)throw new Error('too_large');
    const data=fs.readFileSync(fd);
    if(sha(data)!==ref)throw new Error('package integrity check failed');
    return JSON.parse(data.toString('utf8'));
  } finally {fs.closeSync(fd);}
}

// Department templates (D82): list extension packages, export one department, import one.
async function teamTemplate(op,env,{root,base,port}) {
  const templates=require('./team-template.cjs');
  if(op==='team-templates')return {templates:templates.templates({root})};
  if(op==='team-export')return templates.exportDepartment(env.DEPARTMENT||'',{root,port,tmp:base});
  if(op!=='team-import')throw new Error('OP must be team-templates, team-export or team-import');
  if([env.PACKAGE_B64,env.PACKAGE_REF,env.SOURCE].filter(Boolean).length!==1)throw new Error('team-import needs PACKAGE_B64, PACKAGE_REF or SOURCE');
  if(env.SLUG && !/^[a-z0-9][a-z0-9-]{0,59}$/.test(env.SLUG))throw new Error('invalid SLUG');
  let pkg;
  if(env.PACKAGE_REF) pkg=stagedPackage(env.PACKAGE_REF,base);
  if(env.PACKAGE_B64) {
    if(env.PACKAGE_B64.length>Math.ceil(templates.MAX_BYTES*4/3)+8)throw new Error('too_large');
    try{pkg=JSON.parse(Buffer.from(env.PACKAGE_B64,'base64').toString('utf8'));}catch{throw new Error('PACKAGE_B64 must encode one omb-team/1 package');}
  }
  // A managed department is imported by its owner only (managed-bots.cjs), never through this surface.
  const source=/^extension:([a-z][a-z0-9-]{1,30})\/([a-z0-9][a-z0-9-]{0,59})$/.exec(env.SOURCE||'');
  const department=pkg?.departamento ?? (source ? templates.extensionPackage(source[1],source[2],{root}).departamento : '');
  if(department)require('./managed-bots.cjs').guardDepartment(root,department);
  const lock=path.join(base,'.lock');fs.mkdirSync(lock);
  try {
    return await templates.importPackage(pkg||null,{source:env.SOURCE||undefined,slug:env.SLUG||undefined,root});
  } finally {fs.rmdirSync(lock);}
}

async function submit(params,env=process.env) {
  const {runId,output}=await require('./dagu-client.cjs').client(env).run('fyso-bot-architect',params,{output:'RESULT',timeoutMs:180000});
  return {runId,...output};
}
if(require.main===module) {
  (process.argv[2]==='stage-package' ? stageFromStdin() : process.argv[2]==='submit'?submit(JSON.parse(process.argv[3]||'{}')):main()).then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={validatePatch,guardTarget,stagePackage,stagedPackage};
