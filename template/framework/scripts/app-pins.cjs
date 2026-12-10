// Apps pinned to the panel menu: one ordered list of installed app ids per project,
// versioned in project/panel-menu.json. There is no per-user override.
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const FILE='project/panel-menu.json',VERSION=1,MAX=50,ID=/^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Ids of the apps installed and enabled in this project, from the panel's generated apps.json. */
function installedApps(root) {
  const file=path.join(root,'.data/panel/apps.json');
  let apps;
  try{apps=JSON.parse(fs.readFileSync(file,'utf8'));}catch{throw Error('installed apps unavailable');}
  if(!Array.isArray(apps))throw Error('installed apps unavailable');
  return new Set(apps.filter(app=>app && typeof app.id==='string' && app.enabled!==false).map(app=>app.id));
}

/** An ordered list of distinct, installed app ids; anything else is refused. */
function validate(input,installed) {
  if(!Array.isArray(input))throw Error('pins must be an ordered list of app ids');
  if(input.length>MAX)throw Error(`at most ${MAX} apps can be pinned`);
  const seen=new Set();
  for(const id of input) {
    if(typeof id!=='string' || !ID.test(id))throw Error('invalid app id');
    if(seen.has(id))throw Error(`app pinned twice: ${id}`);
    if(installed && !installed.has(id))throw Error(`unknown app: ${id}`);
    seen.add(id);
  }
  return [...input];
}

/** The versioned file: {"version":1,"pins":[...]} and nothing else. */
function parseFile(text) {
  let data;
  try{data=JSON.parse(text);}catch{throw Error('invalid pinned apps file');}
  if(!data || typeof data!=='object' || Array.isArray(data) || data.version!==VERSION || Object.keys(data).some(key=>key!=='version'&&key!=='pins'))throw Error('invalid pinned apps file');
  return validate(data.pins);
}

/** True when two pin lists hold the same ids in the same order. */
const same=(a,b)=>a.length===b.length && a.every((id,i)=>id===b[i]);

/** `base` is the stored list the save started from; a save based on an older list is refused. */
function operate(op,input,env=process.env,base) {
  if(!env.FYSO_ROOT)throw Error('explicit project environment required');
  const root=env.FYSO_ROOT,file=path.join(root,FILE),versioned=fs.existsSync(file);
  if(op==='read') {
    const stored=versioned?parseFile(fs.readFileSync(file,'utf8')):[];
    // Pins of apps no longer installed are hidden here and dropped on the next save.
    const installed=installedApps(root);
    return {pins:stored.filter(id=>installed.has(id)),versioned};
  }
  if(op!=='save')throw Error('OP must be read or save');
  const pins=validate(input,installedApps(root));
  if(!Array.isArray(base) || !base.every(id=>typeof id==='string'))throw Error('the pinned apps the save started from are required');
  const status=execFileSync('git',['status','--porcelain','--',FILE],{cwd:root,encoding:'utf8'});
  if(status.trim())throw Error('commit existing pinned apps edits before changing them in the panel');
  const stored=versioned?parseFile(fs.readFileSync(file,'utf8')):[];
  if(!same(stored,base))throw Error('the pinned apps changed since they were loaded; reload and try again');
  // The file was clean, so its worktree and index entries match HEAD: on failure put back
  // exactly that, touching no other path of the index or the worktree.
  const previous=versioned?fs.readFileSync(file):undefined;
  const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:'pipe'});
  try {
    fs.writeFileSync(file,JSON.stringify({version:VERSION,pins},null,2)+'\n');
    git('add','--',FILE);
    try{git('diff','--cached','--quiet','--',FILE);}
    catch{git('commit','-qm','panel: save pinned apps','--',FILE);}
  } catch {
    try{git('reset','-q','--',FILE);}catch{git('rm','-q','--cached','--ignore-unmatch','--',FILE);}
    if(previous)fs.writeFileSync(file,previous);else fs.rmSync(file,{force:true});
    throw Error('git refused to save the pinned apps; nothing was changed');
  }
  return {pins,versioned:true};
}

module.exports={validate,parseFile,installedApps,operate,FILE};
if(require.main===module) {
  const decode=value=>value?JSON.parse(Buffer.from(value,'base64').toString('utf8')):undefined;
  let input,base;
  try{input=decode(process.env.PINS_B64);base=decode(process.env.BASE_B64);}
  catch{console.error('invalid pinned apps payload');process.exit(1);}
  // The workflow only saves; people read the list through the read-only /config/panel-menu.json route.
  try{console.log(JSON.stringify(operate(process.argv[2]||'save',input,process.env,base)));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
