const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {redactStagedMemoryLogs,isMemoryLogFile}=require('../template/framework/scripts/redact-memory-logs.cjs');
const {checkPaths}=require('../template/framework/scripts/check-paths.cjs');

// A synthetic home inside the pattern check-paths flags: the real one may not be (root's is /root).
const HOME='/'+'home/'+'tester';
process.env.HOME=HOME;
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
      const home=HOME;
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
      fs.writeFileSync(path.join(root,file),`# ${HOME}/notes\n`);
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      const touched=redactStagedMemoryLogs(process.env);
      assert.deepEqual(touched,[]);
      assert.equal(checkPaths([file]),1);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

const writeLog=(root,file,content)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),content);};

test('never follows a memory log staged as a symlink, leaving its target intact',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const target=path.join(root,'live-memory.md');
      const original=`kept as-is: ${HOME}/project\n`;
      fs.writeFileSync(target,original);
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
      fs.symlinkSync(target,path.join(root,file));
      execFileSync('git',['add','--',file],{cwd:root,stdio:'pipe'});
      assert.deepEqual(redactStagedMemoryLogs(process.env),[]);
      assert.equal(fs.readFileSync(target,'utf8'),original);
      assert.ok(fs.lstatSync(path.join(root,file)).isSymbolicLink());
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('replaces a hard-linked memory log without modifying the other linked file',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const other=path.join(root,'outside-repo-copy.md');
      const original=`kept as-is: ${HOME}/project\n`;
      fs.writeFileSync(other,original);
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
      fs.linkSync(other,path.join(root,file));
      fs.chmodSync(path.join(root,file),0o640);
      execFileSync('git',['add','--',file],{cwd:root,stdio:'pipe'});
      assert.deepEqual(redactStagedMemoryLogs(process.env),[file]);
      assert.equal(fs.readFileSync(other,'utf8'),original);
      assert.ok(fs.readFileSync(path.join(root,file),'utf8').includes('${HOME}/project'));
      assert.notEqual(fs.statSync(path.join(root,file)).ino,fs.statSync(other).ino);
      if(process.platform!=='win32')assert.equal(fs.statSync(path.join(root,file)).mode&0o777,0o640);
      assert.deepEqual(fs.readdirSync(path.dirname(path.join(root,file))),['2026-12-08.md']);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('redacts a log that was committed as a symlink and is now staged as a regular file',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
      fs.symlinkSync('elsewhere.md',path.join(root,file));
      execFileSync('git',['add','--',file],{cwd:root,stdio:'pipe'});
      execFileSync('git',['commit','-qm','symlink log'],{cwd:root,stdio:'pipe',env:gitEnv});
      fs.unlinkSync(path.join(root,file));
      fs.writeFileSync(path.join(root,file),`ran it from ${HOME}/project\n`);
      execFileSync('git',['add','--',file],{cwd:root,stdio:'pipe'});
      assert.equal(execFileSync('git',['diff','--cached','--name-status'],{cwd:root,encoding:'utf8'}).trim(),`T\t${file}`);
      assert.deepEqual(redactStagedMemoryLogs(process.env),[file]);
      assert.ok(fs.readFileSync(path.join(root,file),'utf8').includes('${HOME}/project'));
      assert.equal(checkPaths([file]),0);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('redacts the log of a bot whose name Git would quote without -z',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      execFileSync('git',['config','core.quotePath','true'],{cwd:root,stdio:'pipe'});
      const file='state/memory/Señora Bot/memory/log/2026-12-08.md';
      writeLog(root,file,`ran it from ${HOME}/project\n`);
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      assert.deepEqual(redactStagedMemoryLogs(process.env),[file]);
      assert.equal(checkPaths(['state']),0);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('redacts every root in a token, placeholder-looking ones included, so the gate passes',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const tmpRoot='/private/'+'tmp/', users='/'+'Users/', homeRoot='/'+'home/';
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      writeLog(root,file,[
        `nested: ${tmpRoot}run${users}someone/project and ${HOME}/x${tmpRoot}y`,
        `placeholders: ${homeRoot}.../notes and ${users}... and ${users}-/z`,
      ].join('\n')+'\n');
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      assert.deepEqual(redactStagedMemoryLogs(process.env),[file]);
      assert.equal(checkPaths([file]),0);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('the real scanner lets snapshot commit report no changes when redaction brings a log back to HEAD',{skip:!process.env.FYSO_TEST_GITLEAKS},()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const {snapshot}=require('../template/framework/scripts/snapshot.cjs');
      writeLog(root,'framework/scripts/bot-versioning.cjs','');
      for(const dir of ['project/workflows','project/wiki'])writeLog(root,`${dir}/.keep`,'');
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      writeLog(root,file,'ran it from ${HOME}/project\n');
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      execFileSync('git',['commit','-qm','seed'],{cwd:root,stdio:'pipe',env:gitEnv});
      const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'});
      writeLog(root,file,`ran it from ${HOME}/project\n`);
      const logs=[],log=console.log;console.log=(...a)=>logs.push(a.join(' '));
      try{snapshot('commit',{...gitEnv,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_OMB_PORT:'1'});}finally{console.log=log;}
      assert.ok(logs.includes('no changes'));
      assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}),head);
      assert.equal(execFileSync('git',['status','--porcelain'],{cwd:root,encoding:'utf8'}),'');
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('redacts a home root that starts right after a stripped tmp root, so the joined token passes the gate',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const tmpRoot='/private/'+'tmp/', varFolders='/var/'+'folders/', homeRoot='/'+'home/';
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      writeLog(root,file,[
        `linux: ${tmpRoot}home/someone/project`,
        `mac: ${tmpRoot}Users/someone/project and ${varFolders}Users/someone`,
        `nested: ${homeRoot}someone${homeRoot}other/x`,
      ].join('\n')+'\n');
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      assert.deepEqual(redactStagedMemoryLogs(process.env),[file]);
      assert.equal(checkPaths([file]),0);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('redacts a 28 KB line of nested roots without exhausting the stack, and snapshot with the real scanner still completes',{skip:!process.env.FYSO_TEST_GITLEAKS},()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const {snapshot}=require('../template/framework/scripts/snapshot.cjs');
      writeLog(root,'framework/scripts/bot-versioning.cjs','');
      for(const dir of ['project/workflows','project/wiki'])writeLog(root,`${dir}/.keep`,'');
      const tmpRoot='/private/'+'tmp/', varFolders='/var/'+'folders/';
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      // Every segment opens a new known root inside the previous one's continuation, so the
      // whole line is a single token holding thousands of nested roots to strip.
      const line=`from ${HOME}/x`+Array.from({length:2000},(_,i)=>`${i%2?tmpRoot:varFolders}r${i}`).join('');
      assert.ok(line.length>=28*1024);
      const original=`${line}\n`;
      writeLog(root,file,original);
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      assert.deepEqual(redactStagedMemoryLogs(process.env),[file]);
      const redacted=fs.readFileSync(path.join(root,file),'utf8');
      assert.ok(redacted.startsWith('from ${HOME}/x${TMPDIR}/r0${TMPDIR}/r1'));
      assert.ok(redacted.includes('${TMPDIR}/r1999'));
      assert.ok(!redacted.includes('[redacted'));
      assert.equal(checkPaths([file]),0);
      execFileSync('git',['commit','-qm','seed'],{cwd:root,stdio:'pipe',env:gitEnv});
      const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'});
      writeLog(root,file,original);
      const logs=[],log=console.log;console.log=(...a)=>logs.push(a.join(' '));
      try{snapshot('commit',{...gitEnv,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_OMB_PORT:'1'});}finally{console.log=log;}
      assert.ok(logs.includes('no changes'));
      assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}),head);
      assert.equal(fs.readFileSync(path.join(root,file),'utf8'),redacted);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('leaves a log nested below memory/log/ intact, so the gate still fails it',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const file='state/memory/TestBot/memory/log/archive/notes.md';
      const original=`ran it from ${HOME}/project\n`;
      writeLog(root,file,original);
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      assert.ok(!isMemoryLogFile(file));
      assert.deepEqual(redactStagedMemoryLogs(process.env),[]);
      assert.equal(fs.readFileSync(path.join(root,file),'utf8'),original);
      assert.equal(checkPaths([file]),1);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('splits a year of logs from a dozen bots into batches that fit the Windows command-line cap',()=>{
  const {pathBatches}=require('../template/framework/scripts/redact-memory-logs.cjs');
  const files=[];
  for(let bot=0;bot<12;bot++)for(let day=0;day<720;day++)files.push(`state/memory/Bot-${bot}/memory/log/day-${String(day).padStart(4,'0')}.md`);
  const batches=[...pathBatches(files)];
  assert.ok(batches.length>1);
  assert.deepEqual(batches.flat(),files);
  for(const batch of batches)assert.ok(batch.reduce((n,f)=>n+f.length+3,0)<32767-200);
});

test('redacts the logs of every index batch, not just the first',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const files=[];
      for(let bot=0;bot<3;bot++)for(let day=1;day<=5;day++){
        const file=`state/memory/Bot${bot}/memory/log/2026-12-0${day}.md`;
        writeLog(root,file,`[From User] ran it from ${HOME}/project\n`);
        files.push(file);
      }
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      // ~120 chars per batch: three paths at most, so 15 logs need at least five batches.
      const touched=redactStagedMemoryLogs(process.env,{maxBatchChars:120});
      assert.deepEqual([...touched].sort(),[...files].sort());
      assert.equal(checkPaths(files),0);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('throws when Git cannot be queried instead of skipping every log',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'redact-memory-logs-nogit-'));
  try{
    withCwd(root,()=>{
      const prior=process.env.GIT_CEILING_DIRECTORIES;
      process.env.GIT_CEILING_DIRECTORIES=path.dirname(root);
      try{assert.throws(()=>redactStagedMemoryLogs(process.env),/git ls-files failed/);}
      finally{if(prior===undefined)delete process.env.GIT_CEILING_DIRECTORIES;else process.env.GIT_CEILING_DIRECTORIES=prior;}
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('the real scanner rejects a snapshot whose redaction would strip a credential label',{skip:!process.env.FYSO_TEST_GITLEAKS},()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const {snapshot}=require('../template/framework/scripts/snapshot.cjs');
      for(const dir of ['project/workflows','project/wiki'])writeLog(root,`${dir}/.keep`,'');
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      // Another account's path has no variable to stand in for it, so the whole run, label
      // included, would be redacted and leave a bare `=<value>` gitleaks no longer flags.
      const original=`from ${'/'+'Users/'}other-person/my_api_key=${'Zq8Xp3Lm7'+'Rt2Wv9Ny4Kb6'}\n`;
      writeLog(root,file,original);
      const head=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'});
      assert.throws(()=>snapshot('commit',{...gitEnv,FYSO_ROOT:root,FYSO_DATA:path.join(root,'.data'),FYSO_OMB_PORT:'1'}),/snapshot checks failed/);
      assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}),head);
      assert.equal(execFileSync('git',['diff','--cached','--name-only'],{cwd:root,encoding:'utf8'}),'');
      assert.equal(fs.readFileSync(path.join(root,file),'utf8'),original);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('redacts a regular log committed before the redactor and unchanged since, but never an untracked one',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      writeLog(root,file,`ran it from ${HOME}/project\n`);
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      execFileSync('git',['commit','-qm','legacy log'],{cwd:root,stdio:'pipe',env:gitEnv});
      const untracked='state/memory/TestBot/memory/log/2026-12-09.md';
      const original=`not staged: ${HOME}/project\n`;
      writeLog(root,untracked,original);
      assert.equal(execFileSync('git',['diff','--cached','--name-only'],{cwd:root,encoding:'utf8'}),'');
      assert.equal(checkPaths([file]),1);
      assert.deepEqual(redactStagedMemoryLogs(process.env),[file]);
      assert.ok(fs.readFileSync(path.join(root,file),'utf8').includes('${HOME}/project'));
      assert.equal(checkPaths([file]),0);
      assert.equal(fs.readFileSync(path.join(root,untracked),'utf8'),original);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('still skips a log committed as a symlink and unchanged since',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const target=path.join(root,'live-memory.md');
      const original=`kept as-is: ${HOME}/project\n`;
      fs.writeFileSync(target,original);
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
      fs.symlinkSync(target,path.join(root,file));
      execFileSync('git',['add','--',file],{cwd:root,stdio:'pipe'});
      execFileSync('git',['commit','-qm','symlink log'],{cwd:root,stdio:'pipe',env:gitEnv});
      assert.deepEqual(redactStagedMemoryLogs(process.env),[]);
      assert.equal(fs.readFileSync(target,'utf8'),original);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('redacts a Windows root that starts right after a Unix path, so the gate passes',()=>{
  const root=fixture();
  try{
    withCwd(root,()=>{
      const users='/'+'Users/', win='C:'+'\\Users\\';
      const file='state/memory/TestBot/memory/log/2026-12-08.md';
      writeLog(root,file,[
        `known: ${HOME}/x${win}bob\\project`,
        `unknown: ${users}someone/x${win}bob\\project`,
        `bare: ${HOME}/${win}bob`,
      ].join('\n')+'\n');
      execFileSync('git',['add','-A'],{cwd:root,stdio:'pipe'});
      assert.deepEqual(redactStagedMemoryLogs(process.env),[file]);
      // The known home before it is kept; the other account's Windows root is redacted.
      assert.ok(fs.readFileSync(path.join(root,file),'utf8').startsWith('known: ${HOME}/x[redacted: absolute path removed]\\project'));
      assert.equal(checkPaths([file]),0);
    });
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});
