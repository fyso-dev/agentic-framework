const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync,spawnSync}=require('node:child_process');
const script=path.join(__dirname,'../template/framework/scripts/app-pins.cjs');
const {validate,parseFile,operate}=require(script);

test('pins are an ordered list of distinct, installed app ids',()=>{
  const installed=new Set(['omb','dagu','crm']);
  assert.deepEqual(validate(['crm','omb'],installed),['crm','omb']);
  assert.deepEqual(validate([],installed),[]);
  for(const value of [null,undefined,'omb',{omb:true},[1],[''],['Omb'],['../x'],['omb','omb'],[' omb'],Array(51).fill('omb')])assert.throws(()=>validate(value,installed));
  assert.throws(()=>validate(['ghost'],installed),/unknown app: ghost/);
  assert.throws(()=>parseFile('{"pins":["omb"]}'),/invalid pinned apps file/);
  assert.throws(()=>parseFile('{"version":1,"pins":["omb"],"user":"x"}'),/invalid pinned apps file/);
  assert.throws(()=>parseFile('not json'),/invalid pinned apps file/);
  assert.deepEqual(parseFile('{"version":1,"pins":["dagu","omb"]}'),['dagu','omb']);
});

test('save versions the ordered list; read hides apps no longer installed',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-app-pins-')),env={FYSO_ROOT:root};
  const git=args=>execFileSync('git',args,{cwd:root,stdio:'pipe',encoding:'utf8'});
  const apps=list=>fs.writeFileSync(path.join(root,'.data/panel/apps.json'),JSON.stringify(list.map(id=>({id,enabled:true}))));
  fs.mkdirSync(path.join(root,'project'));fs.mkdirSync(path.join(root,'.data/panel'),{recursive:true});
  git(['init','-q']);git(['config','user.name','Pins fixture']);git(['config','user.email','fixture@example.invalid']);git(['commit','--allow-empty','-qm','fixture']);
  try {
    apps(['omb','dagu','crm']);
    assert.deepEqual(operate('read',undefined,env),{pins:[],versioned:false});
    assert.deepEqual(operate('save',['crm','omb'],env),{pins:['crm','omb'],versioned:true});
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'project/panel-menu.json'),'utf8')),{version:1,pins:['crm','omb']});
    assert.equal(git(['status','--porcelain','--','project']).trim(),'');
    assert.match(git(['log','-1','--format=%s']),/panel: save pinned apps/);
    // Reordering keeps the new order.
    operate('save',['omb','crm'],env);
    assert.deepEqual(operate('read',undefined,env).pins,['omb','crm']);
    // An uninstalled app is hidden on read, refused on save and dropped by the next save.
    apps(['omb','dagu']);
    assert.deepEqual(operate('read',undefined,env).pins,['omb']);
    assert.throws(()=>operate('save',['omb','crm'],env),/unknown app: crm/);
    operate('save',['omb'],env);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'project/panel-menu.json'),'utf8')).pins,['omb']);
    assert.throws(()=>operate('delete',undefined,env),/OP must be read or save/);
    assert.throws(()=>operate('read',undefined,{}),/explicit project environment/);
    // Uncommitted edits block a panel save.
    fs.appendFileSync(path.join(root,'project/panel-menu.json'),'\n');
    assert.throws(()=>operate('save',['dagu'],env),/existing pinned apps edits/);
    // The workflow entry decodes PINS_B64 and refuses an invalid payload.
    git(['checkout','--','project/panel-menu.json']);
    const run=(b64)=>spawnSync(process.execPath,[script],{env:{...process.env,FYSO_ROOT:root,OP:'save',PINS_B64:b64},encoding:'utf8'});
    const ok=run(Buffer.from('["dagu","omb"]').toString('base64'));
    assert.equal(ok.status,0,ok.stderr);assert.deepEqual(JSON.parse(ok.stdout).pins,['dagu','omb']);
    assert.notEqual(run('%%%').status,0);
    assert.notEqual(run(Buffer.from('{"pins":["omb"]}').toString('base64')).status,0);
  } finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('reading pins needs no workflow run; the workflow only saves',()=>{
  const root=path.join(__dirname,'..');
  const workflow=fs.readFileSync(path.join(root,'template/framework/workflows/app-pins.yaml'),'utf8');
  assert.match(workflow,/run: node framework\/scripts\/app-pins\.cjs save\n/);
  assert.doesNotMatch(workflow,/\bOP\b/);
  const caddy=fs.readFileSync(path.join(root,'template/Caddyfile'),'utf8');
  const route=caddy.slice(caddy.indexOf('handle /config/panel-menu.json {'));
  assert.ok(caddy.includes('handle /config/panel-menu.json {'));
  assert.match(route,/@read method GET HEAD[\s\S]*?root \* "\{\$FYSO_ROOT\}\/project"[\s\S]*?respond 405/);
});
