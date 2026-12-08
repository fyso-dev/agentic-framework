// Marketplace catalogs (D31) against throwaway local git repos.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync, execFileSync}=require('node:child_process');
const source=path.resolve(__dirname,'../template');
const git=(cwd,...args)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@example.invalid',...args],{cwd,encoding:'utf8'});
function repo(dir,files,tags=[]) {
  fs.mkdirSync(dir,{recursive:true});
  for(const [file,text] of Object.entries(files))fs.writeFileSync(path.join(dir,file),text);
  git(dir,'init','-q');git(dir,'add','.');git(dir,'commit','-qm','init');
  for(const tag of tags)git(dir,'tag',tag);
  return dir;
}
function fixture(fn) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-market-')), root=path.join(base,'project');
  fs.mkdirSync(root);
  fs.cpSync(path.join(source,'framework/scripts'),path.join(root,'framework/scripts'),{recursive:true});
  fs.mkdirSync(path.join(root,'bin'));
  fs.symlinkSync(path.join(source,'framework/panel/node_modules/yaml/bin.mjs'),path.join(root,'bin/yaml'));
  const env={...process.env,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH};
  const put=(file,text)=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);};
  const run=(...args)=>spawnSync(process.execPath,['framework/scripts/marketplace.cjs',...args],{cwd:root,env,encoding:'utf8'});
  try {fn({base,root,put,run});}finally{fs.rmSync(base,{recursive:true,force:true});}
}
const ext=(base,name,tags)=>repo(path.join(base,name),{'copier.yml':'_answers_file: x\n'},tags);
const catalog=(base,name,entries)=>repo(path.join(base,name),{'marketplace.yaml':JSON.stringify({name,extensions:entries})});

test('catalog lists entries with the highest version tag and install state',()=>fixture(({base,put,run})=>{
  const sample=ext(base,'ext-sample',['v1.2.0','v1.10.0','v1.9.3','nightly']);
  const empty=ext(base,'ext-empty',[]);
  const cat=catalog(base,'cat',[
    {id:'sample',src:sample,name:{es:'Ejemplo',en:'Sample'},description:'Demo',tags:['demo']},
    {id:'empty',src:empty}]);
  put('project/marketplaces.yaml',JSON.stringify([cat]));
  put('.copier-answers.ext-sample.yml','_commit: v1.2.0\n_src_path: '+sample+'\n');
  const result=run('json');assert.equal(result.status,0,result.stderr);
  const data=JSON.parse(result.stdout);
  assert.deepEqual(data.catalogs,[{source:cat,name:'cat'}]);
  const [s,e]=data.extensions;
  assert.equal(s.latest,'v1.10.0');assert.equal(s.installed,true);assert.equal(s.version,'v1.2.0');assert.equal(s.update,true);
  assert.equal(s.name,'Ejemplo');assert.deepEqual(s.name_i18n,{es:'Ejemplo',en:'Sample'});assert.deepEqual(s.tags,['demo']);
  assert.equal(e.latest,null);assert.equal(e.installed,false);assert.equal(e.update,false);
}));

test('an unreachable catalog is reported without hiding the others; the first catalog wins an id',()=>fixture(({base,put,run})=>{
  const a=ext(base,'ext-a',['v1.0.0']), b=ext(base,'ext-b',['v2.0.0']);
  const first=catalog(base,'first',[{id:'dup',src:a}]), second=catalog(base,'second',[{id:'dup',src:b},{id:'other',src:b}]);
  put('project/marketplaces.yaml',JSON.stringify([path.join(base,'missing'),first,second]));
  const data=JSON.parse(run('json').stdout);
  assert.ok(data.catalogs[0].error);
  assert.deepEqual(data.extensions.map(e=>[e.id,e.catalog,e.latest]),[['dup','first','v1.0.0'],['other','second','v2.0.0']]);
  const resolved=run('resolve','dup');assert.equal(resolved.status,0,resolved.stderr);
  assert.equal(resolved.stdout.trim(),`${a}\tv1.0.0`);
  const unknown=run('resolve','nope');assert.equal(unknown.status,1);assert.match(unknown.stderr,/not in any catalog/);
}));

test('an invalid catalog entry is rejected',()=>fixture(({base,put,run})=>{
  const cat=catalog(base,'bad',[{id:'../x',src:'y'}]);
  put('project/marketplaces.yaml',JSON.stringify([cat]));
  const data=JSON.parse(run('json').stdout);
  assert.match(data.catalogs[0].error,/invalid entry/);assert.deepEqual(data.extensions,[]);
}));

test('a catalog is read from a bare clone, and one without marketplace.yaml is an error',()=>fixture(({base,put,run})=>{
  // Confined steps cannot write under `.git/` (sandbox-runtime), so no working tree is checked out.
  const sample=ext(base,'ext-sample',['v1.0.0']);
  const cat=catalog(base,'cat',[{id:'sample',src:sample}]), none=repo(path.join(base,'none'),{'README.md':'x'});
  put('project/marketplaces.yaml',JSON.stringify([none,cat]));
  const data=JSON.parse(run('json').stdout);
  assert.match(data.catalogs[0].error,/marketplace\.yaml/);
  assert.deepEqual(data.extensions.map(e=>[e.id,e.latest]),[['sample','v1.0.0']]);
}));

test('pre-releases are not offered, and an installed pre-release updates to its release',()=>fixture(({base,put,run})=>{
  // Copier skips pre-releases without --prereleases: offering one would promise a version
  // the update does not install.
  const beta=ext(base,'ext-beta',['v1.2.0','v1.3.0-beta.1']);
  const final=ext(base,'ext-final',['v1.3.0-beta.1','v1.3.0']);
  const cat=catalog(base,'cat',[{id:'beta',src:beta},{id:'final',src:final}]);
  put('project/marketplaces.yaml',JSON.stringify([cat]));
  put('.copier-answers.ext-beta.yml','_commit: v1.2.0\n_src_path: '+beta+'\n');
  put('.copier-answers.ext-final.yml','_commit: v1.3.0-beta.1\n_src_path: '+final+'\n');
  const [b,f]=JSON.parse(run('json').stdout).extensions;
  assert.equal(b.latest,'v1.2.0');assert.equal(b.update,false);
  assert.equal(f.latest,'v1.3.0');assert.equal(f.update,true);
  assert.equal(run('resolve','beta').stdout.trim(),`${beta}\tv1.2.0`);
}));

test('gh: shorthand expands to a GitHub git URL',()=>fixture(({root})=>{
  const code="const {gitUrl}=require('./framework/scripts/marketplace.cjs');console.log(gitUrl('gh:fyso-dev/fyso-extensions'),gitUrl('/abs/path'))";
  const result=spawnSync(process.execPath,['-e',code],{cwd:root,env:{...process.env,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH},encoding:'utf8'});
  assert.equal(result.stdout.trim(),'https://github.com/fyso-dev/fyso-extensions.git /abs/path',result.stderr);
}));

test('a catalog that follows a ref installs and updates its extensions at that ref when they have it',()=>fixture(({base,put,run})=>{
  const sample=ext(base,'ext-sample',['v1.0.0']);
  git(sample,'checkout','-qb','canary');fs.writeFileSync(path.join(sample,'new.txt'),'x');git(sample,'add','.');git(sample,'commit','-qm','canary work');
  const head=git(sample,'rev-parse','HEAD').trim();
  const plain=ext(base,'ext-plain',['v2.0.0']);
  const cat=catalog(base,'cat',[{id:'sample',src:sample},{id:'plain',src:plain}]);
  put('project/marketplaces.yaml',`- source: ${cat}\n  follow: canary\n`);
  // Copier's describe of the canary head: already there, no update.
  put('.copier-answers.ext-sample.yml',`_commit: v1.0.0-1-g${head.slice(0,7)}\n_src_path: ${sample}\n`);
  put('.copier-answers.ext-plain.yml',`_commit: v1.0.0\n_src_path: ${plain}\n`);
  const result=run('json');assert.equal(result.status,0,result.stderr);
  const data=JSON.parse(result.stdout);
  assert.deepEqual(data.catalogs,[{source:cat,name:'cat',follow:'canary'}]);
  const [s,p]=data.extensions;
  assert.equal(s.latest,'canary');assert.equal(s.follows,'canary');assert.equal(s.update,false);
  // A repo without the followed ref keeps its latest release, compared as versions.
  assert.equal(p.latest,'v2.0.0');assert.equal(p.follows,undefined);assert.equal(p.update,true);
  assert.equal(run('resolve','sample').stdout.trim(),`${sample}\tcanary`);
  assert.equal(run('resolve','plain').stdout.trim(),`${plain}\tv2.0.0`);
  // The followed branch moved past the install: an update.
  put('.copier-answers.ext-sample.yml',`_commit: v1.0.0\n_src_path: ${sample}\n`);
  assert.equal(JSON.parse(run('json').stdout).extensions[0].update,true);
}));

test('without follow, a ref branch of the extension changes nothing',()=>fixture(({base,put,run})=>{
  const sample=ext(base,'ext-sample',['v1.0.0']);
  git(sample,'checkout','-qb','canary');
  const cat=catalog(base,'cat',[{id:'sample',src:sample}]);
  put('project/marketplaces.yaml',`- ${cat}\n`);
  const [s]=JSON.parse(run('json').stdout).extensions;
  assert.equal(s.latest,'v1.0.0');assert.equal(s.follows,undefined);
  assert.equal(run('resolve','sample').stdout.trim(),`${sample}\tv1.0.0`);
}));

test('an invalid marketplaces.yaml item or followed ref is refused',()=>fixture(({base,put,run})=>{
  const cat=catalog(base,'cat',[]);
  for(const bad of [`- {source: ${cat}, follow: "-x"}\n`,`- {source: ${cat}, other: 1}\n`,`- {follow: canary}\n`,`- 3\n`]){
    put('project/marketplaces.yaml',bad);
    const result=run('json');assert.equal(result.status,1,bad);assert.match(result.stderr,/expected a list of git sources/);
  }
}));

test('ext:follow makes every catalog follow a ref, keeps comments, and commits only that file',()=>fixture(({root,put})=>{
  git(root,'init','-q');
  put('project/marketplaces.yaml','# Catalogs.\n- gh:fyso-dev/fyso-extensions\n# Private one.\n- {source: gh:acme/catalog, follow: old}\n');
  put('other.txt','uncommitted');
  git(root,'add','project');git(root,'commit','-qm','init');
  const env={...process.env,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.invalid',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.invalid'};
  const follow=ref=>spawnSync(process.execPath,['framework/scripts/ext.cjs','follow',ref],{cwd:root,env,encoding:'utf8'});
  const ok=follow('canary');assert.equal(ok.status,0,ok.stderr);
  const text=fs.readFileSync(path.join(root,'project/marketplaces.yaml'),'utf8');
  assert.match(text,/# Catalogs\./);assert.match(text,/# Private one\./);
  const code="const {sources}=require('./framework/scripts/marketplace.cjs');console.log(JSON.stringify(sources()))";
  const listed=spawnSync(process.execPath,['-e',code],{cwd:root,env,encoding:'utf8'});
  assert.deepEqual(JSON.parse(listed.stdout),[{source:'gh:fyso-dev/fyso-extensions',follow:'canary'},{source:'gh:acme/catalog',follow:'canary'}]);
  assert.equal(git(root,'log','-1','--format=%s').trim(),'ext: follow canary');
  assert.deepEqual(git(root,'show','--name-only','--format=','HEAD').trim().split('\n'),['project/marketplaces.yaml']);
  assert.match(git(root,'status','--porcelain'),/\?\? other\.txt/);
  // Again: nothing changes, nothing is committed.
  assert.equal(follow('canary').status,0);assert.equal(git(root,'rev-list','--count','HEAD').trim(),'2');
  const bad=follow('--x');assert.equal(bad.status,1);assert.match(bad.stderr,/Usage: ext\.cjs follow/);
}));

test('without project/marketplaces.yaml, ext:follow writes the official catalog followed',()=>fixture(({root})=>{
  git(root,'init','-q');git(root,'commit','-q','--allow-empty','-m','init');
  const env={...process.env,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.invalid',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.invalid'};
  const ok=spawnSync(process.execPath,['framework/scripts/ext.cjs','follow','canary'],{cwd:root,env,encoding:'utf8'});assert.equal(ok.status,0,ok.stderr);
  const code="const {sources}=require('./framework/scripts/marketplace.cjs');console.log(JSON.stringify(sources()))";
  const listed=spawnSync(process.execPath,['-e',code],{cwd:root,env,encoding:'utf8'});
  assert.deepEqual(JSON.parse(listed.stdout),[{source:'gh:fyso-dev/fyso-extensions',follow:'canary'}]);
}));
