const {test}=require('node:test'),assert=require('node:assert/strict');
const here='https://panel.skalo.example.test/#/setup';
test('switcher items keep named http(s) links and mark the current project',async()=>{
  const {switcherItems}=await import('../template/framework/panel/src/lib/instanceSwitcher.ts');
  assert.deepEqual(switcherItems({items:[
    {name:' Skalo ',url:'https://panel.skalo.example.test/'},
    {name:'EMOS',url:'https://panel.emos.example.test/'},
    {name:'Local',url:'/other'},
  ]},here),[
    {name:'Skalo',url:'https://panel.skalo.example.test/',current:true},
    {name:'EMOS',url:'https://panel.emos.example.test/',current:false},
    {name:'Local',url:'https://panel.skalo.example.test/other',current:true},
  ]);
});
test('switcher items drop script links, credentials and malformed answers',async()=>{
  const {switcherItems,MAX_SWITCHER_ITEMS}=await import('../template/framework/panel/src/lib/instanceSwitcher.ts');
  assert.deepEqual(switcherItems({items:[
    {name:'x',url:'javascript:alert(1)'},{name:'x',url:'data:text/html,hi'},{name:'x',url:'https://u:p@a.test/'},
    {name:'',url:'https://a.test/'},{name:'x'},{url:'https://a.test/'},null,'https://a.test/',
  ]},here),[]);
  for (const bad of [null,[],'x',{},{items:'x'}]) assert.deepEqual(switcherItems(bad,here),[]);
  const many={items:Array.from({length:MAX_SWITCHER_ITEMS+5},(_,i)=>({name:`p${i}`,url:`https://p${i}.test/`}))};
  assert.equal(switcherItems(many,here).length,MAX_SWITCHER_ITEMS);
});
test('the session cookie is sent cross-origin only to the declared list',async()=>{
  const {switcherRequest}=await import('../template/framework/panel/src/lib/instanceSwitcher.ts');
  assert.deepEqual(switcherRequest('/hub/environments.json',here),{url:'https://panel.skalo.example.test/hub/environments.json',credentials:'same-origin'});
  assert.deepEqual(switcherRequest('https://portal.example.test/environments.json',here),{url:'https://portal.example.test/environments.json',credentials:'include'});
});
test('inside the desktop app the switcher lists the app environments, validated (D102)',async()=>{
  const {desktopHost,hostList,canOpen,MAX_HOST_ITEMS}=await import('../template/framework/panel/src/lib/desktopHost.ts');
  const fn=async()=>null;
  assert.equal(desktopHost({}),null);
  assert.equal(desktopHost({fysoDesktop:{environments:fn,open:fn}}),null);
  assert.ok(desktopHost({fysoDesktop:{environments:fn,open:fn,create:fn}}));
  // D104: going back to the app's list is optional, so an app before it still gets the switcher.
  assert.equal(desktopHost({fysoDesktop:{environments:fn,open:fn,create:fn}}).home,undefined);
  assert.equal(typeof desktopHost({fysoDesktop:{environments:fn,open:fn,create:fn,home:fn}}).home,'function');
  assert.equal(desktopHost({fysoDesktop:{environments:fn,open:fn,create:fn,home:'x'}}).home,undefined);
  assert.deepEqual(hostList({canCreate:true,items:[
    {id:'a-1',name:' Test1201 ',state:'running',current:true},
    {id:'b-2',name:'Otro',state:'stopped'},
    {id:'c 3',name:'bad id',state:'running'},{id:'d',name:'',state:'running'},{id:'e',name:'Weird',state:'exploded'},null,
  ]}),{canCreate:true,items:[
    {id:'a-1',name:'Test1201',state:'running',current:true},
    {id:'b-2',name:'Otro',state:'stopped',current:false},
    {id:'e',name:'Weird',state:'missing',current:false},
  ]});
  for (const bad of [null,[],'x',{},{items:'x',canCreate:'yes'}]) assert.deepEqual(hostList(bad),{items:[],canCreate:false});
  assert.equal(hostList({items:Array.from({length:MAX_HOST_ITEMS+3},(_,i)=>({id:`e${i}`,name:`e${i}`,state:'running'}))}).items.length,MAX_HOST_ITEMS);
  const item=(state,current=false)=>({id:'x',name:'x',state,current});
  assert.deepEqual(['running','stopped','failed','starting','stopping','missing'].map(s=>canOpen(item(s))),[true,true,true,false,false,false]);
  assert.equal(canOpen(item('running',true)),false);
});
