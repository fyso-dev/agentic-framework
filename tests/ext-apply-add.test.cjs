// `ext.cjs apply add` against a project whose Git index another process holds (issue 240): it
// waits a bounded time for that lock only, never touches it, and an install it could not commit
// is reported as incomplete and resumed by the next `apply add`.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawnSync}=require('node:child_process');
const source=path.resolve(__dirname,'../template');

// Copier stand-in: renders Biz's slots on copy or recopy.
const UVX=`#!/bin/sh
for arg in "$@"; do case "$arg" in copy|recopy) echo "$arg" >> .data/copier.log;; esac; done
mkdir -p .config/mise/conf.d extensions/biz
printf '_commit: v1.2.0\\n_src_path: gh:example/fyso-ext-biz\\n' > .copier-answers.ext-biz.yml
printf '[env]\\n' > .config/mise/conf.d/ext-biz.toml
printf 'Biz\\n' > extensions/biz/README.md
exit 0
`;
// Use real Git and acquire the fixture lock at the first extension commit attempt.
// In the transient case the holder releases it after Git has encountered it.
const GIT=`#!/bin/sh
if [ "$1" = commit ] && [ -n "$FAKE_LOCK" ] && [ ! -e .data/lock-injected ]; then
  touch .data/lock-injected
  printf 'held by another git\\n' > .git/index.lock
  "$REAL_GIT" "$@"
  status=$?
  if [ "$FAKE_LOCK" = transient ]; then rm .git/index.lock; fi
  exit "$status"
fi
exec "$REAL_GIT" "$@"
`;
const MISE=`#!/bin/sh
mkdir -p .data; echo "$*" >> .data/mise.log
case "$1" in exec) shift 2; exec "$@";; trust|install) exit 0;; esac
exit 2
`;
const MARKETPLACE=`if (process.argv[2]==='resolve') console.log('gh:example/fyso-ext-biz\\tv1.2.0'); else process.exit(2);\n`;

function fixture(fn) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-ext-add-'));
  const put=(file,text,mode)=>{const p=path.join(root,file);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text);if(mode)fs.chmodSync(p,mode);};
  fs.cpSync(path.join(source,'framework/scripts'),path.join(root,'framework/scripts'),{recursive:true});
  fs.cpSync(path.join(source,'framework/mcp.json'),path.join(root,'framework/mcp.json'));
  fs.mkdirSync(path.join(root,'bin'));
  fs.symlinkSync(path.join(source,'framework/panel/node_modules/yaml/bin.mjs'),path.join(root,'bin/yaml'));
  put('bin/git',GIT,0o755);put('bin/mise',MISE,0o755);put('bin/uvx',UVX,0o755);
  put('framework/scripts/marketplace.cjs',MARKETPLACE);
  put('.gitignore','.data/\n.mcp.json\nbin/\n');
  const ambient=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('FYSO_')&&!key.startsWith('GIT_')));
  const realGit=spawnSync('sh',['-c','command -v git'],{encoding:'utf8'}).stdout.trim();
  const env={...ambient,REAL_GIT:realGit,PATH:path.join(root,'bin')+path.delimiter+process.env.PATH,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_HTTP_PORT:'19400',
    GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@example.test',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@example.test',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(root,'.data','gitconfig')};
  const git=(...args)=>{const r=spawnSync('git',args,{cwd:root,env,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout;};
  const run=(args,extra={})=>spawnSync(args[0]==='node'?process.execPath:args[0],args.slice(1),{cwd:root,env:{...env,...extra},encoding:'utf8'});
  const apply=(extra)=>run(['node','framework/scripts/ext.cjs','apply','add','biz','--','-d','biz_access_organization=acme'],extra);
  fs.mkdirSync(path.join(root,'.data'));
  git('init','-q','-b','main');git('add','-A');git('commit','-q','-m','init');
  // Someone's unrelated work, staged before the install: it must stay staged and uncommitted.
  put('notes.txt','unrelated\n');git('add','notes.txt');
  const adds=()=>git('log','--format=%s').split('\n').filter(s=>s.startsWith('ext: add biz'));
  const staged=()=>git('diff','--cached','--name-only').trim().split('\n').filter(Boolean);
  const committedFiles=()=>git('show','--name-only','--format=','HEAD').trim().split('\n').sort();
  const copierRuns=()=>fs.readFileSync(path.join(root,'.data/copier.log'),'utf8').trim().split('\n');
  try {return fn({root,put,run,git,apply,adds,staged,committedFiles,copierRuns});}finally{fs.rmSync(root,{recursive:true,force:true});}
}
const SLOTS=['.config/mise/conf.d/ext-biz.toml','.copier-answers.ext-biz.yml','extensions/biz/README.md'];

test('apply add waits out a transient index lock: one commit of the extension slots only',()=>fixture(({root,git,apply,adds,staged,committedFiles})=>{
  const result=apply({FAKE_LOCK:'transient'});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stderr,/index\.lock': File exists/,'the lock was really met');
  assert.deepEqual(adds(),['ext: add biz v1.2.0']);
  const out=JSON.parse(result.stdout);
  assert.equal(out.changed,true);assert.equal(out.version,'v1.2.0');
  assert.equal(out.commit,git('rev-parse','--short','HEAD').trim());
  assert.deepEqual(committedFiles(),SLOTS);
  assert.deepEqual(staged(),['notes.txt']);
  assert.match(fs.readFileSync(path.join(root,'.data/mise.log'),'utf8'),/^install --dry-run-code$/m,'activated');
}));

test('a persistent index lock leaves an incomplete install that the next apply add resumes',()=>fixture(({root,git,apply,adds,staged,committedFiles,copierRuns})=>{
  const lock=path.join(root,'.git/index.lock');
  const started=Date.now();
  let result=apply({FAKE_LOCK:'hold',FYSO_EXT_GIT_LOCK_WAIT_MS:'1500'});
  assert.equal(result.status,3,result.stderr);
  assert.ok(Date.now()-started<15_000,'the wait is bounded');
  assert.match(result.stderr,/incomplete install of biz/);assert.doesNotMatch(result.stderr,/already installed/);
  assert.equal(result.stdout,'');
  assert.deepEqual(adds(),[]);
  assert.equal(fs.readFileSync(lock,'utf8'),'held by another git\n','the lock is left exactly as it was');
  // The other Git process ends and releases its lock.
  fs.rmSync(lock);
  result=apply();
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stderr,/resuming an incomplete install/);
  assert.deepEqual(copierRuns(),['copy','recopy'],'resumed at the recorded version, with its answers');
  assert.deepEqual(adds(),['ext: add biz v1.2.0']);
  assert.equal(JSON.parse(result.stdout).commit,git('rev-parse','--short','HEAD').trim());
  assert.deepEqual(committedFiles(),SLOTS);
  assert.deepEqual(staged(),['notes.txt']);
  assert.match(fs.readFileSync(path.join(root,'.data/mise.log'),'utf8'),/^install --dry-run-code$/m,'activated');
  // Committed now: the guard refuses a second install, and no duplicate commit appears.
  result=apply();
  assert.equal(result.status,1);assert.match(result.stderr,/biz is already installed/);
  assert.deepEqual(adds(),['ext: add biz v1.2.0']);
}));

test('other Git failures are not retried',()=>fixture(({root,put,apply,adds})=>{
  put('.git/hooks/pre-commit','#!/bin/sh\necho run >> .data/hook.log\necho "refused by hook" >&2\nexit 1\n',0o755);
  const result=apply();
  assert.equal(result.status,1);assert.doesNotMatch(result.stderr,/incomplete install/);
  assert.equal(fs.readFileSync(path.join(root,'.data/hook.log'),'utf8'),'run\n','one attempt');
  assert.deepEqual(adds(),[]);
}));
