const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {redactStagedMemoryLogs,isMemoryLogFile}=require('../template/framework/scripts/redact-memory-logs.cjs');
const {checkPaths}=require('../template/framework/scripts/check-paths.cjs');

const gitEnv={...process.env,GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'test@example.invalid'};

function fixture(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'redact-memory-logs-'));
  execFileSync('git',['init','-q'],{cwd:root,stdio:'pipe'});
  execFileSync('git',['commit','-qm','root','--allow-empty'],{cwd:root,stdio:'pipe',env:gitEnv});
  return root;
}
const withCwd=(root,fn)=>{const cwd=process.cwd();process.chdir(root);try{return fn();}finally{process.chdir(cwd);}};

test('isMemoryLogFile matches only state/**/memory/log/*.md',()=>{
  assert.ok(isMemoryLogFile('state/memory/Doc/memory/log/2026-12-08.md'));
  assert.ok(!isMemoryLogFile('state/memory/Doc/memory/skalo.md'));
  assert.ok(!isMemoryLogFile('project/workflows/snapshot.yaml'));
});

test('redacts a machine-specific path staged in a bot memory log, leaving the gate passing for that file',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const home=os.homedir();
      const tmpRoot='/private/'+'tmp/'; // built by concatenation so this fixture itself doesn't trip the gate it's testing
      const dir=path.join(root,'state/memory/TestBot/memory/log');
      fs.mkdirSync(dir,{recursive:true});
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      fs.writeFileSync(path.join(root,file),`[From User] ran it from ${home}/project and from ${tmpRoot}abc123\n`);
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      const touched=redactStagedMemoryLogs(process.env);
      assert.deepEqual(touched,[file]);
      const content=fs.readFileSync(path.join(root,file),'utf8');
      assert.ok(content.includes('${HOME}/project'));
      assert.ok(content.includes('${TMPDIR}/abc123'));
      assert.equal(checkPaths([file]),0);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('leaves a violation outside the memory-log glob alone, so the gate still fails it',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const file='project/workflows/example.yaml';
      fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
      fs.writeFileSync(path.join(root,file),`# ${os.homedir()}/notes\n`);
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      const touched=redactStagedMemoryLogs(process.env);
      assert.deepEqual(touched,[]);
      assert.equal(checkPaths([file]),1);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
