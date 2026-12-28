const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {origin}=require('../template/framework/scripts/turn-origin.cjs');

const CANARY='SECRET-CANARY';
const ids={OMB_BOT_ID:'bot-one',OMB_THREAD_ID:'thread_one'};
const claudeShape=env=>({mcpServers:{agents:{command:'node',env:{...env,OMB_COMMS_TOKEN:CANARY}},'fyso-biz':{env:{OMB_GATE_NAME:'fyso-biz'}}}});
const gatedShape=(env,name='agents')=>({mcpServers:{agents:{env:{OMB_GATE_NAME:name,OMB_GATE_UPSTREAM:JSON.stringify({env:{...env,OMB_COMMS_TOKEN:CANARY}})}}}});

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-turn-origin-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return (name,content)=>{const file=path.join(dir,name);fs.writeFileSync(file,typeof content==='string'?content:JSON.stringify(content));return file;};
}

// proxy (40) -> extensions.cjs run biz (30) -> mcp-gate (20) -> claude (10) -> OMB (2), as measured on OMB 0.1.141.
function tree(cli){
  const procs={
    40:{ppid:30,argv:['node','extensions/biz/mcp-proxy.cjs']},
    30:{ppid:20,argv:['node','framework/scripts/extensions.cjs','run','biz']},
    20:{ppid:10,argv:['omb-runtime','mcp-gate.js']},
    10:{ppid:2,argv:cli},
    2:{ppid:1,argv:['omb-runtime','openmausbot','serve']},
  };
  return {argv:pid=>procs[pid]?.argv??null,ppid:pid=>procs[pid]?.ppid??0};
}
const resolve=(cli,env={})=>origin({env,pid:40,proc:tree(cli)});
const assertOnlyIds=(value,bot,task)=>{assert.deepEqual(value,{bot,task});assert.doesNotMatch(JSON.stringify(value),new RegExp(CANARY));};

test('a Claude MCP child resolves the bot from its CLI ancestor descriptor',t=>{
  const file=fixture(t)('mcp.json',claudeShape(ids));
  assertOnlyIds(resolve(['claude','-p','--mcp-config',file,'--session-id','s']),'bot-one','thread_one');
});

test('a gated agents descriptor is unwrapped',t=>{
  const file=fixture(t)('mcp.json',gatedShape(ids));
  assertOnlyIds(resolve(['claude','--mcp-config',file]),'bot-one','thread_one');
});

test('two concurrent CLIs resolve their own bots',t=>{
  const write=fixture(t);
  const a=write('a.json',claudeShape(ids)),b=write('b.json',claudeShape({OMB_BOT_ID:'bot-two',OMB_THREAD_ID:'thread-two'}));
  assertOnlyIds(resolve(['claude','--mcp-config',a]),'bot-one','thread_one');
  assertOnlyIds(resolve(['claude','--mcp-config',b]),'bot-two','thread-two');
});

test('a proxy respawned after the descriptor was deleted resolves nothing and climbs no further',t=>{
  const write=fixture(t);
  const gone=path.join(path.dirname(write('outer.json',claudeShape(ids))),'settled.json');
  const procs={40:{ppid:10,argv:['node','proxy']},10:{ppid:5,argv:['claude','--mcp-config',gone]},5:{ppid:1,argv:['claude','--mcp-config',write('outer2.json',claudeShape(ids))]}};
  assert.equal(origin({env:{},pid:40,proc:{argv:p=>procs[p]?.argv??null,ppid:p=>procs[p]?.ppid??0}}),null);
});

test('a descriptor that names no valid bot resolves to null',t=>{
  const write=fixture(t);
  const cases={
    'wrong gate':gatedShape(ids,'not-agents'),
    'bad id':claudeShape({...ids,OMB_THREAD_ID:'bad thread'}),
    'missing id':claudeShape({OMB_BOT_ID:'bot-one'}),
    'non-string id':claudeShape({...ids,OMB_BOT_ID:42}),
    'too long':claudeShape({...ids,OMB_BOT_ID:'a'.repeat(129)}),
    'no agents mount':{mcpServers:{dagu:{env:ids}}},
    'broken json':'{broken',
  };
  for(const [name,content] of Object.entries(cases))
    assert.equal(resolve(['claude','--mcp-config',write(`${name}.json`,content)]),null,name);
});

test('a process tree without a descriptor resolves to null',()=>{
  assert.equal(resolve(['claude','-p']),null);
  assert.equal(resolve(['claude','--mcp-config']),null);
  assert.equal(origin({env:{},pid:40,proc:{argv:()=>null,ppid:()=>0}}),null);
  const loop={argv:()=>['node'],ppid:pid=>pid===40?41:40};
  assert.equal(origin({env:{},pid:40,proc:loop}),null);
});

test('Pi resolves only from OMB_MCP_CONFIG',t=>{
  const write=fixture(t);
  const cli=['claude','--mcp-config',write('claude.json',claudeShape({OMB_BOT_ID:'claude-bot',OMB_THREAD_ID:'claude-task'}))];
  assertOnlyIds(resolve(cli,{OMB_MCP_CONFIG:write('pi.json',gatedShape(ids))}),'bot-one','thread_one');
  assert.equal(resolve(cli,{OMB_MCP_CONFIG:write('pi-bad.json','{broken')}),null);
});

test('a Claude bot without the agents mount resolves from its session in this project',t=>{
  const write=fixture(t),FYSO_DATA=path.dirname(write('mcp.json',{mcpServers:{dagu:{env:{}}}})),file=path.join(FYSO_DATA,'mcp.json');
  fs.mkdirSync(path.join(FYSO_DATA,'omb'));
  const bots=[{id:'bot-one',tasks:[{threadId:'old',resumeCursors:{}},{threadId:'thread_one',resumeCursors:{claude:'s-1'}}]},{id:'bot-two',tasks:[{threadId:'bad thread',resumeCursors:{claude:'s-2'}}]},{id:'bot-three'}];
  write('omb/bots.json',bots);
  assertOnlyIds(resolve(['claude','--mcp-config',file,'--session-id','s-1'],{FYSO_DATA}),'bot-one','thread_one');
  assertOnlyIds(resolve(['claude','--mcp-config','/gone.json','--resume','s-1'],{FYSO_DATA}),'bot-one','thread_one');
  for(const id of ['s-2','s-9',''])assert.equal(resolve(['claude','--mcp-config',file,'--session-id',id],{FYSO_DATA}),null,id);
  assert.equal(resolve(['claude','--mcp-config',file],{FYSO_DATA}),null);
  assert.equal(resolve(['claude','--mcp-config',file,'--session-id','s-1']),null);
  write('omb/bots.json','{broken');
  assert.equal(resolve(['claude','--mcp-config',file,'--session-id','s-1'],{FYSO_DATA}),null);
});

test('Codex-style flattened env ids are not trusted',()=>{
  assert.equal(resolve(['codex','app-server'],ids),null);
});
