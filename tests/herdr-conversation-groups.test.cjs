const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const dir = path.resolve(__dirname, '../installer/herdr/mods/fyso');
const load = () => import(pathToFileURL(path.join(dir, 'conversation-groups.js')).href);
const task = (id, parent, phase, extra = {}) => ({ threadId: id, title: `workflow/canary-task/${parent}/${phase}`, createdAt: 100, updatedAt: 200, busy: false, ...extra });

test('four parallel tasks group across bots, with distinct retries and exact persisted thread IDs', async () => {
  const { workflowConversationGroups, conversationSummaries } = await load();
  const bots = [
    { id: 'plan', name: 'Plan', tasks: [task('p1','biz-62','plan'), task('p2','biz-63','plan'), task('p3','framework-184','plan'), task('p4','framework-185','plan')] },
    { id: 'dev', name: 'Builder', busy: true, tasks: [task('d1','biz-62','dev',{createdAt:110}), task('d2','biz-63','dev',{busy:true}), task('retry','biz-62','dev',{createdAt:120}), task('unrelated','other','dev',{title:'normal conversation'})] },
  ];
  const groups = workflowConversationGroups('project-a', bots);
  assert.equal(groups.length, 4);
  const group = groups.find(g => g.taskId === 'biz-62');
  assert.deepEqual(group.members.map(t => t.threadId), ['p1','d1','retry']);
  assert.deepEqual(group.members.map(t => t.phase), ['plan','dev','dev']);
  assert.equal(group.members.find(t => t.threadId === 'd1').status, 'idle');
  assert.equal(groups.find(g=>g.taskId==='biz-63').members.find(t=>t.threadId==='d2').status,'working');
  assert.notEqual(workflowConversationGroups('project-b',bots)[0].key, groups[0].key);
  assert.deepEqual(conversationSummaries([{...task('p','a','plan'),messages:['private'],token:'secret'}])[0], conversationSummaries([task('p','a','plan')])[0]);
});

test('strict explicit titles, archived tasks and unavailable per-thread state are handled without guesses', async () => {
  const { workflowConversationTitle, workflowConversationGroups } = await load();
  assert.equal(workflowConversationTitle('canary biz-62 · dev'),null);
  assert.equal(workflowConversationTitle('workflow/canary-task/../dev'),null);
  assert.equal(workflowConversationTitle('workflow/canary-task/biz-62/dev\n'),null);
  assert.deepEqual(workflowConversationTitle('workflow/canary-task/biz-62/dev'),{workflow:'canary-task',taskId:'biz-62',phase:'dev'});
  const groups=workflowConversationGroups('a',[{id:'b',name:'Builder',state:'unavailable',tasks:[task('t','biz-62','dev',{busy:true}),task('old','biz-62','plan',{archivedAt:100})]}]);
  assert.equal(groups[0].members.length,1);
  assert.equal(groups[0].members[0].status,'unknown');
});

test('roster retains task identity and native thread link opens the exact conversation with an isolated pane key', async () => {
  const { botRoster, botWebPane } = await import(pathToFileURL(path.join(dir,'lib.js')).href);
  const raw={id:'bot',name:'Builder',tasks:[task('thread-1','biz-62','dev') ]};
  const roster=botRoster({bots:[raw]});
  assert.equal(roster[0].tasks[0].threadId,'thread-1');
  const project={id:'a',panelUrl:'https://panel.example.test'};
  const pane=botWebPane(project,'bot','thread-1');
  const links=[],window={};
  const document={documentElement:{appendChild(){}},createElement(){return {};}};
  vm.runInNewContext(pane.script,{window,document});
  window.ogb.onChatLink(link=>links.push(link));
  assert.deepEqual(links,['openmausbot://thread/thread-1?bot=bot']);
  assert.notEqual(pane.key,botWebPane(project,'bot','thread-2').key);
  assert.equal(botWebPane(project,'bot','bad/thread'),null);
});

test('Espacios renders a logical parent with phase children and clicking a phase passes its own thread, not the bot current task',async()=>{
  const {workflowConversationGroups}=await load();
  const source=fs.readFileSync(path.join(dir,'main.js'),'utf8');
  const method=source.slice(source.indexOf('  workflowSpaces(t,'),source.indexOf('\n  sidebar(t, root)'));
  const texts=[],clicks=[],headers=[],opened=[];
  const el=()=>{let proxy;proxy=new Proxy({}, {get:(_,key)=>key==='child'?v=>{if(typeof v==='string')texts.push(v);return proxy;}:key==='on_click'?f=>{clicks.push(f);return proxy;}:()=>proxy});return proxy;};
  const view=new Function('workflowConversationGroups','v_flex','h_flex','div','dot',`return {${method}}`)(workflowConversationGroups,el,el,el,el);
  view.sidebarFolded=new Set();view.sidebarSection=(_t,key,label)=>{headers.push([key,label]);return el();};view.t=key=>key;
  view.openBotChat=(_cx,_project,bot,threadId)=>opened.push([bot.id,threadId]);
  const bots=[{id:'p',name:'Plan',tasks:[task('p1','biz-62','plan')]},{id:'d',name:'Builder',tasks:[task('d1','biz-62','dev',{createdAt:110})]}];
  view.workflowSpaces({}, {id:'project'},bots);
  assert.equal(headers.length,1);assert.equal(headers[0][1],'biz-62 · canary-task');
  assert.ok(texts.includes('plan · Plan'));assert.ok(texts.includes('dev · Builder'));
  clicks[1](null,{});assert.deepEqual(opened,[['d','d1']]);
  texts.length=0;clicks.length=0;view.sidebarFolded.add(headers[0][0]);view.workflowSpaces({}, {id:'project'},bots);
  assert.equal(clicks.length,0);assert.equal(texts.length,0);
});

test('opening a child in the native web pane targets its thread and keeps other bot conversations separate', async()=>{
  const {botWebPane}=await import(pathToFileURL(path.join(dir,'lib.js')).href);
  const source=fs.readFileSync(path.join(dir,'main.js'),'utf8');
  const method=source.slice(source.indexOf('  openBotChat(cx,'),source.indexOf('\n  /** A terminal or coding agent',source.indexOf('  openBotChat(cx,')));
  const calls=[],jobs=[];
  const view=new Function('commands','botWebPane','run','sessionJar','notify','closeOverlay','randomUUID','botWebChatsOpening',`return {${method}}`)(()=>[{name:'web.open'}],botWebPane,(name,args)=>calls.push([name,args]),()=>'/fixture/session.cookies',()=>{},()=>{},(()=>{let id=0;return ()=>String(++id);})(),new Set());
  view.platform='macos';view.allows=()=>true;view.markAgentUsed=()=>{};view.paneSpace=async()=>({id:'space'});view.t=key=>key;
  const cx={spawn:f=>jobs.push(f(cx))};
  const project={id:'project',panelUrl:'https://panel.example.test'};
  view.openBotChat(cx,project,{id:'bot',name:'Builder'},'thread-1');
  await Promise.all(jobs);
  assert.equal(calls[0][0],'web.open');assert.equal(calls[0][1].space,'space');
  view.openBotChat(cx,project,{id:'bot',name:'Builder'},'thread-1');
  await Promise.all(jobs);
  assert.equal(calls.length,2);
  assert.notEqual(calls[0][1].key,calls[1][1].key,'reopening a thread must replay selection instead of focusing a stale OMB view');
  const links=[],window={},document={documentElement:{appendChild(){}},createElement:()=>({})};
  vm.runInNewContext(calls[0][1].script,{window,document});window.ogb.onChatLink(link=>links.push(link));
  assert.deepEqual(links,['openmausbot://thread/thread-1?bot=bot']);
});


test('the board permits an explicit link to unmarked existing conversations without inventing a workflow parent', async () => {
  const {boardConversationGroups}=await load();
  const groups=boardConversationGroups('env',[{id:'b',name:'Builder',tasks:[task('old','unused','dev',{title:'Existing conversation'}),task('new','biz-62','dev')]}]);
  assert.equal(groups.length,2);
  const old=groups.find(g=>g.members[0].threadId==='old');
  assert.equal(old.workflow,'OMB');assert.equal(old.members[0].phase,'');
  assert.equal(old.taskId,'Existing conversation');
});

test('bot conversations start collapsed, count only unarchived threads and open the exact child', async () => {
  const {todayConversations}=await load();
  const source=fs.readFileSync(path.join(dir,'main.js'),'utf8');
  const method=source.slice(source.indexOf('  botConversations(t,'),source.indexOf('  /** Logical task parents'));
  let clicks=[],texts=[];
  const el=()=>{let proxy;proxy=new Proxy({}, {get:(_,key)=>key==='child'?v=>{if(typeof v==='string')texts.push(v);return proxy;}:key==='on_click'?f=>{clicks.push(f);return proxy;}:()=>proxy});return proxy;};
  const view=new Function('todayConversations','h_flex','div','mono','icon','dot','elapsed',`return {${method}}`)(todayConversations,el,el,x=>x,el,el,()=>({key:'ago.minutes',count:2}));
  view.expandedBotConversations=new Set();view.n=String;view.t=x=>x;
  const opened=[];view.openBotChat=(_cx,p,b,id)=>opened.push([p.id,b.id,id]);
  const bot={id:'b',tasks:[{threadId:'live',title:'Current',busy:true,updatedAt:Date.now()},{threadId:'old',archivedAt:1}]};
  const cx={stop_propagation(){},notify(){}};
  assert.equal(view.botConversations({}, {id:'env'},bot).rows.length,0);
  assert.ok(texts.includes('1'));
  clicks[0](null,cx);clicks=[];
  assert.equal(view.botConversations({}, {id:'env'},bot).rows.length,1);
  assert.ok(texts.includes('ago.minutes'));
  clicks[1](null,cx);assert.deepEqual(opened,[['env','b','live']]);
  assert.equal(view.botConversations({}, {id:'other'},bot).rows.length,0);
  clicks[0](null,cx);
  assert.equal(view.botConversations({}, {id:'env'},bot).rows.length,0);
});

test('sidebar conversations include only activity today and count the same filtered list', async () => {
  const {todayConversations}=await load();
  const now=new Date(2026,11,8,19,57);
  const start=new Date(2026,11,8).getTime();
  const tasks=[
    {threadId:'yesterday',updatedAt:start-1},
    {threadId:'midnight',updatedAt:start},
    {threadId:'recent',createdAt:start-86400000,updatedAt:now.getTime()},
    {threadId:'new',createdAt:start+1000},
    {threadId:'archived',updatedAt:start+2000,archivedAt:1},
    {threadId:'unknown'},
    {threadId:'tomorrow',updatedAt:new Date(2026,11,9).getTime()},
  ];
  assert.deepEqual(todayConversations(tasks,now).map(t=>t.threadId),['recent','new','midnight']);
  const source=fs.readFileSync(path.join(dir,'main.js'),'utf8');
  const sidebar=source.slice(source.indexOf('  sidebar(t, root)'),source.indexOf('  /** A footer action'));
  assert.equal(sidebar.includes('this.workflowSpaces('),false);
});
