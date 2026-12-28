const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {origin,turnKey}=require('../template/framework/scripts/turn-origin.cjs');

const CANARY='SECRET-CANARY';
const ids={OMB_BOT_ID:'bot-one',OMB_THREAD_ID:'thread_one'};
const claudeShape=env=>({mcpServers:{agents:{command:'node',env:{...env,OMB_COMMS_TOKEN:CANARY}},'fyso-biz':{env:{OMB_GATE_NAME:'fyso-biz'}}}});
const gatedShape=(env,name='agents')=>({mcpServers:{agents:{env:{OMB_GATE_NAME:name,OMB_GATE_UPSTREAM:JSON.stringify({env:{...env,OMB_COMMS_TOKEN:CANARY}})}}}});

function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'fyso-turn-origin-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return (name,content)=>{const file=path.join(dir,name);fs.writeFileSync(file,typeof content==='string'?content:JSON.stringify(content));return file;};
}

function project(write,bots,groups){
  fs.mkdirSync(path.join(path.dirname(write('.keep','')),'omb'));
  if(groups)write('omb/groups.json',groups);
  return path.dirname(path.dirname(write('omb/bots.json',bots)));
}
const assertOnlyIds=(value,bot,task)=>{assert.deepEqual(value,{bot,task});assert.doesNotMatch(JSON.stringify(value),new RegExp(CANARY));};
const digest=(bot,task)=>createHash('sha256').update(`${bot}\0${task}`).digest('hex').slice(0,24);
const tokenFile=(bot,task)=>`/data/omb/hook-tokens/${digest(bot,task)}/token`;
const BOTS=[{id:'bot-one',threadId:'main-1',tasks:[{threadId:'old'},{threadId:'thread_one'}]},{id:'bot-two',tasks:[{threadId:'thread-two'},{threadId:'bad thread'}]},{id:'bot-three'},null];

test('a Claude MCP server resolves its bot and conversation from the name of its hook token file',t=>{
  const write=fixture(t),FYSO_DATA=project(write,BOTS);
  for(const [bot,task] of [['bot-one','thread_one'],['bot-one','main-1'],['bot-two','thread-two']])
    assertOnlyIds(origin({env:{FYSO_DATA,OMB_HOOK_TOKEN_FILE:tokenFile(bot,task)}}),bot,task);
  const windows=`C:\\Users\\Ana P\\Fyso\\.data\\omb\\hook-tokens\\${digest('bot-two','thread-two')}\\token`;
  assertOnlyIds(origin({env:{FYSO_DATA,OMB_HOOK_TOKEN_FILE:windows}}),'bot-two','thread-two');
});

test('a room names the member that is speaking',t=>{
  const write=fixture(t),FYSO_DATA=project(write,BOTS,[{id:'room',threadId:'room-1',memberIds:['bot-one','bot-two'],tasks:[{threadId:'room-1'},{threadId:'room-2'}]}]);
  assertOnlyIds(origin({env:{FYSO_DATA,OMB_HOOK_TOKEN_FILE:tokenFile('bot-two','room-2')}}),'bot-two','room-2');
});

test('a server behind the filtered environment resolves from the digest alone',t=>{
  const FYSO_DATA=project(fixture(t),BOTS),key=turnKey({OMB_HOOK_TOKEN_FILE:tokenFile('bot-one','thread_one')});
  assertOnlyIds(origin({env:{FYSO_DATA,FYSO_TURN_KEY:key}}),'bot-one','thread_one');
});

test('what is unknown, malformed or of another project resolves to null',t=>{
  const write=fixture(t),FYSO_DATA=project(write,BOTS),file=tokenFile('bot-one','thread_one');
  for(const env of [{},{FYSO_DATA},{OMB_HOOK_TOKEN_FILE:file},{FYSO_DATA:'/gone',OMB_HOOK_TOKEN_FILE:file},{FYSO_DATA,OMB_HOOK_TOKEN_FILE:tokenFile('bot-one','deleted')},
    {FYSO_DATA,OMB_HOOK_TOKEN_FILE:tokenFile('bot-two','bad thread')},{FYSO_DATA,OMB_HOOK_TOKEN_FILE:'/data/token'},{FYSO_DATA,FYSO_TURN_KEY:''},{FYSO_DATA,FYSO_TURN_KEY:digest('bot-one','thread_one').slice(0,4)}])
    assert.equal(origin({env}),null,JSON.stringify(env));
  write('omb/bots.json','{broken');
  assert.equal(origin({env:{FYSO_DATA,OMB_HOOK_TOKEN_FILE:file}}),null);
});

test('Pi resolves only from OMB_MCP_CONFIG, also through a gate',t=>{
  const write=fixture(t),env={FYSO_DATA:project(write,BOTS),OMB_HOOK_TOKEN_FILE:tokenFile('bot-two','thread-two')};
  for(const shape of [claudeShape,gatedShape])assertOnlyIds(origin({env:{...env,OMB_MCP_CONFIG:write('pi.json',shape(ids))}}),'bot-one','thread_one');
  const cases={'wrong gate':gatedShape(ids,'not-agents'),'bad id':claudeShape({...ids,OMB_THREAD_ID:'bad thread'}),'missing id':claudeShape({OMB_BOT_ID:'bot-one'}),
    'non-string id':claudeShape({...ids,OMB_BOT_ID:42}),'too long':claudeShape({...ids,OMB_BOT_ID:'a'.repeat(129)}),'no agents mount':{mcpServers:{dagu:{env:ids}}},'broken json':'{broken'};
  for(const [name,content] of Object.entries(cases))assert.equal(origin({env:{...env,OMB_MCP_CONFIG:write(`${name}.json`,content)}}),null,name);
});

test('Codex-style flattened env ids are not trusted',t=>{
  assert.equal(origin({env:{FYSO_DATA:project(fixture(t),BOTS),...ids}}),null);
});
