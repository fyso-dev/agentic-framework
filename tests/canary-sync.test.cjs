// The canary sync (D114, scripts/canary-sync.sh and canary-issue.sh) against throwaway repos and a
// fake gh that only records what it was asked: nothing is pushed, no issue is created.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync, execFileSync}=require('node:child_process');
const scripts=path.resolve(__dirname,'../scripts');
const ident=['-c','user.name=t','-c','user.email=t@example.invalid'];
const git=(cwd,...args)=>execFileSync('git',[...ident,...args],{cwd,encoding:'utf8'});
const env={...process.env,GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.invalid',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.invalid'};
const put=(dir,file,text)=>{fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});fs.writeFileSync(path.join(dir,file),text);};
const commit=(dir,files,message)=>{for(const [f,t] of Object.entries(files))put(dir,f,t);git(dir,'add','-A');git(dir,'commit','-qm',message);};

/** origin with main and canary (main + one more commit), and a clone on canary as the runner has it. */
function fixture(fn) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-canary-sync-'));
  try {
    const seed=path.join(base,'seed');fs.mkdirSync(seed);
    git(seed,'init','-q','-b','main');
    commit(seed,{'a.txt':'a\n','panel/dist/app.js':'built 1\n','panel/src/app.ts':'src 1\n'},'init');
    git(seed,'switch','-qc','canary');commit(seed,{'wip.txt':'in progress\n'},'wip');git(seed,'switch','-q','main');
    const origin=path.join(base,'origin.git');git(base,'clone','-q','--bare',seed,origin);
    const work=path.join(base,'work');git(base,'clone','-q','-b','canary',origin,work);
    const main=path.join(base,'main');git(base,'clone','-q','-b','main',origin,main);
    const onMain=(files,message)=>{commit(main,files,message);git(main,'push','-q','origin','main');};
    const sync=(extra={})=>{
      git(work,'fetch','-q','origin');
      const output=path.join(base,'output');fs.writeFileSync(output,'');
      const r=spawnSync('bash',[path.join(scripts,'canary-sync.sh')],{cwd:work,encoding:'utf8',env:{...env,GITHUB_OUTPUT:output,CANARY_REPORT:path.join(base,'report.md'),...extra}});
      assert.equal(r.status,0,r.stderr);
      const values=Object.fromEntries(fs.readFileSync(output,'utf8').trim().split('\n').map(l=>l.split('=')));
      return {...values,report:fs.existsSync(path.join(base,'report.md'))?fs.readFileSync(path.join(base,'report.md'),'utf8'):''};
    };
    fn({base,work,origin,onMain,sync});
  } finally { fs.rmSync(base,{recursive:true,force:true}); }
}

test('a clean main merges into canary with a merge commit; nothing new is up to date',()=>fixture(({work,onMain,sync})=>{
  onMain({'b.txt':'b\n'},'feature on main');
  const result=sync();
  assert.equal(result.status,'merged');assert.equal(result.regenerated,'false');
  assert.equal(result.revision,git(work,'rev-parse','HEAD').trim());
  assert.equal(git(work,'rev-list','--parents','-n','1','HEAD').trim().split(' ').length,3,'a merge commit (--no-ff)');
  assert.match(git(work,'log','-1','--format=%s'),/^Merge main \([0-9a-f]+\) into canary/);
  assert.ok(fs.existsSync(path.join(work,'wip.txt'))&&fs.existsSync(path.join(work,'b.txt')));
  assert.equal(sync().status,'up-to-date');
}));

test('a conflict leaves canary as it was and reports the files and the main commit',()=>fixture(({work,onMain,sync})=>{
  commit(work,{'a.txt':'canary\n'},'canary edit');
  const before=git(work,'rev-parse','HEAD').trim();
  onMain({'a.txt':'main\n'},'main edit');
  const result=sync();
  assert.equal(result.status,'conflict');assert.equal(result.revision,before);
  assert.equal(git(work,'status','--porcelain').trim(),'','the merge was aborted');
  assert.match(result.report,/- `a\.txt`/);assert.match(result.report,new RegExp(result.main));
}));

test('conflicts only in generated output are rebuilt and committed; anything else still conflicts',()=>fixture(({work,onMain,sync})=>{
  const regen={CANARY_REGENERATE_PATHS:'panel/dist/',CANARY_REGENERATE_COMMAND:'cat panel/src/app.ts > panel/dist/app.js'};
  commit(work,{'panel/dist/app.js':'built canary\n','panel/src/app.ts':'src 1\ncanary\n'},'canary panel');
  onMain({'panel/dist/app.js':'built main\n','panel/src/other.ts':'x\n'},'main panel');
  const result=sync(regen);
  assert.equal(result.status,'merged');assert.equal(result.regenerated,'true');
  assert.equal(fs.readFileSync(path.join(work,'panel/dist/app.js'),'utf8'),'src 1\ncanary\n');
  assert.equal(git(work,'status','--porcelain').trim(),'');
  // A source conflict next to the generated one: no regeneration.
  commit(work,{'panel/dist/app.js':'c2\n','a.txt':'canary\n'},'canary again');
  onMain({'panel/dist/app.js':'m2\n','a.txt':'main\n'},'main again');
  const again=sync(regen);
  assert.equal(again.status,'conflict');assert.match(again.report,/a\.txt/);
  // A failing build is a conflict too.
  git(work,'reset','-q','--hard','HEAD');
  const failing=sync({...regen,CANARY_REGENERATE_PATHS:'panel/dist/ a.txt',CANARY_REGENERATE_COMMAND:'exit 1'});
  assert.equal(failing.status,'conflict');assert.equal(git(work,'status','--porcelain').trim(),'');
}));

test('a generated asset deleted on main but changed on canary, with a failing rebuild, is a conflict and not committed',()=>fixture(({work,onMain,sync})=>{
  const regen={CANARY_REGENERATE_PATHS:'panel/dist/',CANARY_REGENERATE_COMMAND:'exit 1'};
  commit(work,{'panel/dist/app.js':'built canary\n'},'canary panel');
  const before=git(work,'rev-parse','HEAD').trim();
  const main=path.join(path.dirname(work),'main');
  git(main,'rm','-q','panel/dist/app.js');git(main,'commit','-qm','main drops the asset');git(main,'push','-q','origin','main');
  const result=sync(regen);
  assert.equal(result.status,'conflict');assert.equal(result.regenerated,'false');assert.equal(result.revision,before);
  assert.equal(git(work,'status','--porcelain').trim(),'','the merge was aborted');
  assert.equal(fs.readFileSync(path.join(work,'panel/dist/app.js'),'utf8'),'built canary\n');
  assert.match(result.report,/- `panel\/dist\/app\.js`/);
}));

/** A gh that records its arguments, and answers `issue list` with ISSUES (an issue number or empty). */
function fakeGh(base,open) {
  const bin=path.join(base,'bin');fs.mkdirSync(bin,{recursive:true});
  const log=path.join(base,'gh.log');
  fs.writeFileSync(path.join(bin,'gh'),`#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nif [ "$1 $2" = "issue list" ]; then printf '%s' "${open}"; fi\n`,{mode:0o755});
  const run=(...args)=>spawnSync('bash',[path.join(scripts,'canary-issue.sh'),...args],{encoding:'utf8',env:{...env,PATH:bin+path.delimiter+process.env.PATH,GITHUB_RUN_ID:'7'}});
  return {run,calls:()=>fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n'):[]};
}

test('the conflict issue: created with its label when none is open, updated when one is, closed after a good sync',()=>fixture(({base})=>{
  const body=path.join(base,'body.md');fs.writeFileSync(body,'report');
  const none=fakeGh(path.join(base,'none'),'');
  assert.equal(none.run('open','canary: conflict merging main',body).status,0);
  const created=none.calls();
  assert.match(created[0],/^issue list --state open --label canary/);
  assert.match(created[1],/^label create canary .*--force/);
  assert.equal(created[2],`issue create --title canary: conflict merging main --label canary --body-file ${body}`);
  assert.equal(none.run('close','canary: conflict merging main','ok').status,0);
  assert.equal(none.calls().length,4,'nothing to close: only the list');

  const one=fakeGh(path.join(base,'one'),'12');
  assert.equal(one.run('open','canary: conflict merging main',body).status,0);
  assert.deepEqual(one.calls().slice(1).map(c=>c.split(' ').slice(0,3).join(' ')),['issue edit 12','issue comment 12']);
  assert.equal(one.run('close','canary: tests failing','green again').status,0);
  assert.equal(one.calls().at(-1),'issue close 12 --comment green again');
  assert.equal(one.run('open','bad"title',body).status,2);
}));
