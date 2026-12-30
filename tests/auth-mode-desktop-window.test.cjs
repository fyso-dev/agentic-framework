// D115 from the Desktop app's panel window against a real gateway (tests/auth-mode-gateway.cjs): the
// real PanelWindows in Electron (tests/auth-mode-desktop-window.electron.mjs) opens a local and a
// managed environment; the page's own /api/session and OpenMausBot with the window's session say
// who it is. Needs FYSO_TEST_CADDY (the pinned caddy) and Electron installed in installer/desktop
// (`npm ci --prefix installer/desktop`); the tests skip without them.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {gateway,available,PASSWORD}=require('./auth-mode-gateway.cjs');
const desktop=path.resolve(__dirname,'../installer/desktop');
const harness=path.join(__dirname,'auth-mode-desktop-window.electron.mjs');
let electron=null;
try {electron=require(path.join(desktop,'node_modules/electron'));} catch {}
const skip=!available||!electron||!fs.existsSync(electron);

/**
 * Runs the panel window against the gateway on `port`; `onStep(step)` checks each reported state
 * (opened, signed-out, reopened) and may change the fakes before the window goes on.
 */
function panelWindow(port,{adminCookie=false,bizCookie=null,form=false}={},onStep) {
  return new Promise((resolve,reject)=>{
    const env={...process.env,ELECTRON_ENABLE_LOGGING:'',FYSO_TEST_DESKTOP:JSON.stringify({panelUrl:`http://panel.t.localhost:${port}`,password:PASSWORD,adminCookie,bizCookie,form})};
    delete env.ELECTRON_RUN_AS_NODE;
    const child=spawn(electron,[harness],{env,stdio:['pipe','pipe',process.env.FYSO_TEST_DEBUG?'inherit':'ignore']});
    const steps=[];let failure=null;
    createInterface({input:child.stdout}).on('line',async(line)=>{
      let step;try{step=JSON.parse(line);}catch{return;}
      if (step.step==='error') {failure=Error(step.message);return;}
      steps.push(step.step);
      try {await onStep(step);} catch (error) {failure??=error;child.kill();return;}
      child.stdin.write('\n');
    });
    const timer=setTimeout(()=>{failure??=Error('the panel window did not finish');child.kill();},90_000);
    child.on('close',()=>{clearTimeout(timer);failure?reject(failure):resolve(steps);});
  });
}
const json=(text)=>{try{return JSON.parse(text);}catch{return null;}};

test('Desktop window, local environment (no Biz): opens with the project password and /api/session is Admin',{skip},()=>gateway({mode:null,extension:false},async({port})=>{
  const steps=await panelWindow(port,{},async(step)=>{
    if (step.step==='signed-out') return;
    assert.equal(step.result,'signed-in',JSON.stringify(step));
    assert.equal(new URL(step.url).hostname,'panel.t.localhost','the window shows the panel');
    assert.equal(step.session.status,200);assert.equal(json(step.session.body).auth.username,'admin');
    assert.equal(step.opened.length,0,'no Biz sign-in for a local environment');
  });
  assert.deepEqual(steps,['opened','signed-out','reopened']);
}));

test('Desktop window, managed environment: the Admin cookie is rejected, Biz signs in, /api/session and OpenMausBot share the subject, and a new sign-in switches account',{skip},()=>gateway({mode:'managed',extension:true,browser:'ana'},async({port,seen,state})=>{
  const steps=await panelWindow(port,{adminCookie:true},async(step)=>{
    if (step.step==='signed-out') {
      assert.equal(step.logout,204);
      assert.equal(step.omb.status,401,'nothing of the first person remains');
      state.browser='bruno';
      return;
    }
    const person=step.step==='opened'?'ana':'bruno';
    assert.equal(step.result,'managed',JSON.stringify(step));
    assert.equal(step.passwordReads,0,'a managed environment never reads the local password');
    assert.equal(step.opened.length,step.step==='opened'?1:2,'one browser sign-in each time');
    assert.match(step.opened.at(-1),/^https:\/\/biz\.test\/oauth\/authorize\?/);
    assert.equal(new URL(step.url).hostname,'panel.t.localhost');
    assert.equal(step.session.status,200,JSON.stringify(step.session));
    const who=json(step.session.body).auth;
    assert.equal(who.username,`biz|sub-${person}`);
    assert.equal(json(step.omb.body).headers['remote-user'],who.username,'OpenMausBot runs as the /api/session subject');
  });
  assert.deepEqual(steps,['opened','signed-out','reopened']);
  assert.deepEqual(seen.login,[],'the web login is never asked');
}));

test('Desktop window, managed environment: the sign-in page never goes on to Biz inside the window, and its form signs in through the browser and returns (#283)',{skip},()=>gateway({mode:'managed',extension:true},async({port,state})=>{
  state.autoRedirect=true;
  const steps=await panelWindow(port,{form:true},async(step)=>{
    const url=new URL(step.url);
    assert.equal(url.hostname,'panel.t.localhost','Biz never loads inside the window');
    if (step.step==='opened') {
      assert.equal(url.pathname,'/extensions/biz/sign-in');
      assert.equal(url.searchParams.get('error'),'desktop_sign_in');
      assert.equal(step.session.status,401);
      state.browser='ana';
      return;
    }
    assert.equal(url.pathname,'/work','back to where the form says');
    assert.equal(step.session.status,200,JSON.stringify(step.session));
    const opened=new URL(step.opened.at(-1));
    assert.equal(opened.origin,'https://biz.test');
    assert.equal(opened.searchParams.get('prompt'),'consent','the renewal keeps its meaning');
    assert.match(opened.searchParams.get('redirect_uri'),/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  });
  assert.deepEqual(steps,['opened','returned']);
}));

// Twice: the app learns there is no hand-off while opening, or only once a form is submitted.
for (const [when,bizCookie] of [['known since the opening',null],['found out on submit','ana']]) {
  test(`Desktop window, managed environment whose extension has no browser hand-off (${when}): its form still submits`,{skip},()=>gateway({mode:'managed',extension:true,browser:'ana'},async({port,seen,state})=>{
    state.noHandoff=true;
    const steps=await panelWindow(port,{bizCookie,form:true},async(step)=>{
      if (step.step==='opened') return;
      assert.equal(new URL(step.url).pathname,'/work','back to where the form says');
      assert.equal(step.session.status,200,JSON.stringify(step.session));
      assert.equal(step.opened.length,0,'no browser without a hand-off');
    });
    assert.deepEqual(steps,['opened','returned']);
    assert.ok(seen.ext.includes('POST /profile/login?consent=1&return_to=%2Fwork'),'the form keeps its method and query');
  }));
}

test('Desktop window, managed environment without a Biz session: the Admin cookie opens nothing and the window shows the Biz sign-in, not the local login',{skip},()=>gateway({mode:'managed',extension:true},async({port,seen})=>{
  // No browser sign-in completes (the fake Biz has no person for the callback).
  await panelWindow(port,{adminCookie:true},async(step)=>{
    if (step.step!=='opened') return;
    assert.equal(step.result,'managed');assert.equal(step.passwordReads,0);
    assert.equal(new URL(step.url).pathname,'/extensions/biz/sign-in','the Biz sign-in, never the local login');
    assert.equal(step.session.status,401,'the Admin cookie is not a session');
    assert.equal(step.omb.status,401);
  });
  assert.deepEqual(seen.login,[]);
}));
