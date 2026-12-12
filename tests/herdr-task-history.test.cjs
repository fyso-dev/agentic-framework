const test = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./herdr-pages-ops-helpers.cjs');
const source = { owner:'org',repo:'repo',number:17 };
const bots = [{id:'builder',name:'Builder',tasks:[{threadId:'thread-1'},{threadId:'retry'}]}];
const detail = () => ({dagRunId:'canary-task-17',labels:['task_id=task-17'],params:'TASK_ID=task-17 TASK_SUMMARY=example SOURCE_OWNER=org SOURCE_REPO=repo SOURCE_NUMBER=17',startedAt:'2026-12-08T20:00:00Z',statusLabel:'waiting',nodes:[
 {step:{id:'dev',script:'openmausbot run --bot builder x'},statusLabel:'succeeded',startedAt:'2026-12-08T20:00:00Z',finishedAt:'2026-12-08T20:01:00Z'},
 {step:{id:'approval',humanTask:{prompt:'Review accepted. Human approval required.'}},statusLabel:'waiting',startedAt:'2026-12-08T20:01:00Z'},
 {step:{id:'qa',script:'openmausbot run --bot qa x'},statusLabel:'not_started'},
]});

test('native run source, phase agent, time and verified CLI output thread become one ordered history',async()=>{
 const {taskHistory,sourceReference,itemHistories}=await load('task-history.js');
 const run=taskHistory(detail(),{devResult:'Change verified.\nThread: thread-1\n'},[],bots);
 assert.deepEqual(run.source,source);assert.equal(run.rows[0].actor,'Builder');assert.equal(run.rows[0].threadId,'thread-1');
 assert.equal(run.rows[1].actorKind,'human');assert.equal(run.rows[1].prompt,'Review accepted. Human approval required.');
 assert.equal(run.rows[2].status,'not_started');assert.equal(run.rows[2].startedAt,null);
 assert.equal(itemHistories([run],{repository:'org/repo',number:17}).length,1);
 assert.equal(itemHistories([run],{repository:'other/repo',number:17}).length,0);
 assert.equal(sourceReference({...detail(),params:'SOURCE_OWNER=evil SOURCE_REPO=repo SOURCE_NUMBER=17 injected'}),null);
 const unavailable=taskHistory(detail(),{devResult:'Thread: alien\n'},[],bots);assert.equal(unavailable.rows[0].threadId,null);
 const pending=detail();pending.nodes[0].statusLabel='not_started';delete pending.nodes[0].startedAt;
 assert.equal(taskHistory(pending,{devResult:'Thread: thread-1\n'},[],bots).rows[0].threadId,null);
});

test('run-scoped artifacts preserve retries and reject foreign run or source associations',async()=>{
 const {taskHistory}=await load('task-history.js');
 const record={phase:'dev',botId:'builder',threadId:'thread-1',dagRunId:detail().dagRunId,source,startedAt:'2026-12-08T20:00:00Z',finishedAt:'2026-12-08T20:01:00Z'};
 const rows=taskHistory(detail(),{},[record,{...record,threadId:'retry',startedAt:'2026-12-08T20:02:00Z'},
 {...record,dagRunId:'foreign'},{...record,source:{...source,owner:'foreign'}}],bots).rows;
 assert.deepEqual(rows.filter(r=>r.phase==='dev').map(r=>r.threadId),['thread-1','retry']);
 assert.equal(rows.find(r=>r.threadId==='thread-1').status,'recorded');
});

test('collector reads native list, detail, outputs and optional artifact; incomplete pages do not become history',async()=>{
 const {readTaskHistories}=await load('task-history.js');const calls=[];
 const answer=await readTaskHistories(async path=>{calls.push(path);
 if(path.startsWith('/dag-runs?'))return {dagRuns:[{name:'canary-task',dagRunId:detail().dagRunId}]};
 if(path.endsWith('/outputs'))return {outputs:{devResult:'Thread: thread-1\n'}};
 if(path.includes('/artifacts/'))throw Object.assign(Error('missing'),{status:404});
 return {dagRunDetails:detail()};},'canary-task',bots);
 assert.equal(answer.histories[0].rows[0].threadId,'thread-1');assert.equal(calls.length,4);
 await assert.rejects(readTaskHistories(async()=>({dagRuns:[],nextCursor:'same'}),'canary-task',bots),/pagination/);
});

test('history cache retains the last result on failure but never shares it across environments',async()=>{
 const {refreshTaskHistory}=await load('pages/github-project-state.js');const state={};
 await refreshTaskHistory(state,async()=>({histories:[{runId:'a'}]}),'env-a',true,()=>0);
 await refreshTaskHistory(state,async()=>{throw Error('503');},'env-a',true,()=>1);
 assert.equal(state.histories[0].runId,'a');assert.equal(state.historyError,true);
 await refreshTaskHistory(state,async()=>{throw Error('401');},'env-b',true,()=>2);
 assert.deepEqual(state.histories,[]);
});


test('an artifact permission denial cannot hide authorized run/output history or cause a direct-port fallback',async()=>{
 const {readTaskHistories}=await load('task-history.js');
 const result=await readTaskHistories(async path=>{
  if(path.startsWith('/dag-runs?'))return {dagRuns:[{name:'canary-task',dagRunId:detail().dagRunId}]};
  if(path.endsWith('/outputs'))return {outputs:{devResult:'Thread: thread-1\n'}};
  if(path.includes('/artifacts/'))throw Object.assign(Error('denied'),{status:403});
  return {dagRunDetails:detail()};
 },'canary-task',bots);
 assert.equal(result.histories[0].correlationUnavailable,true);
 assert.equal(result.histories[0].rows[0].threadId,'thread-1');
});

test('approval actions re-read source and iteration; push-back carries native Review feedback',async()=>{
 const {resolveTaskApproval}=await load('task-history.js');const writes=[];
 const d=detail();d.nodes[1].step.humanTask.pushBack={rewindTo:'dev'};
 const read=async p=>p.endsWith('/outputs')?{outputs:{reviewVerdict:'VERDICT: changes-requested\nMissing implementation'}}:{dagRunDetails:d};
 const post=async(p,b)=>writes.push({p,b});
 const request={source,iteration:0,decision:'approve'};
 await resolveTaskApproval(read,post,'canary-task',d.dagRunId,request);
 assert.equal(writes[0].p.endsWith('/human-tasks/approval/complete'),true);
 await resolveTaskApproval(read,post,'canary-task',d.dagRunId,{...request,decision:'push-back'});
 assert.equal(writes[1].p.endsWith('/push-back?expectedIteration=0'),true);
 assert.deepEqual(writes[1].b,{scope_issue:false,notes:'VERDICT: changes-requested\nMissing implementation'});
 for(const bad of [{...request,source:{...source,number:99}},{...request,iteration:1},{...request,decision:'delete'}]) {
  await assert.rejects(resolveTaskApproval(read,post,'canary-task',d.dagRunId,bad));
 }
 d.nodes[1].statusLabel='succeeded';
 await assert.rejects(resolveTaskApproval(read,post,'canary-task',d.dagRunId,request));
 assert.equal(writes.length,2);
});

test('verdict is derived before summary truncation, preserves bot identity and never accepts prose as a verdict', async()=>{
 const {reviewVerdict,taskHistory,historySummary,currentStage}=await load('task-history.js');
 assert.equal(reviewVerdict('The reviewer said changes-requested might apply.'),null);
 assert.equal(reviewVerdict('VERDICT: accepted\nVERDICT: changes-requested'),null);
 assert.equal(reviewVerdict('> VERDICT: accepted'),null);
 const d=detail();d.nodes[0].step.id='review';
 const run=taskHistory(d,{reviewVerdict:'x'.repeat(800)+'\nVERDICT: changes-requested\n'},[],[{...bots[0],mascotPath:'mods/fyso/mascots/real.svg'}]);
 assert.equal(run.rows[0].verdict,'changes');assert.equal(run.rows[0].mascotPath,'mods/fyso/mascots/real.svg');
 assert.equal(currentStage(run).phase,'approval');
 assert.equal(historySummary('## Title\n- **Fixed** `case` [details](https://example.test)'),'Title Fixed case details');
});
