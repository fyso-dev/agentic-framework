import{$t as e,Ht as t,Lt as n,Ut as r,Vt as i}from"./botRoster.js";var a={name:`Foo project`,slug:`foo-project`,env:`local`,engine:`claude`,urls:{dagu:`http://dagu.localhost:8400`,omb:`http://omb.localhost:8400`},framework:{commit:`58f57cf`,src:`https://github.com/fyso-dev/agentic-framework.git`},brand:{name:`Foo project`,accent:`#6e1fff`,font:`fyso`,radius:`soft`,icon:null,loginBackground:null,defaults:{name:`Foo project`,accent:`#6e1fff`,font:`fyso`,radius:`soft`}}},o=`# This project's bots, in OpenMausBot's native team file format (PLAN §5).
# Fine-tune instructions and memory in OpenMausBot; structure lives here (PLAN D13).
version: 1

defaults:
  computer: "off"
  cwd: \${FYSO_ROOT}            # loads .mcp.json (Dagu MCP) from the project root

bots:
  # OpenMausBot's default bot; listed so export → apply round-trips cleanly.
  - name: MausBot
    chief: true
    model: claude/claude-sonnet-5
    approval: full

  - name: Workflow Architect
    title: Designs and fixes automations
    model: claude/claude-sonnet-5
    approval: full             # writes workflows through the Dagu MCP without asking
    soul: { file: \${FYSO_ROOT}/framework/bots/souls/workflow-architect.md }

  - name: Run Operator
    title: Watches runs, explains failures, retries
    model: claude/claude-haiku-4-5
    approval: ask
    soul: { file: \${FYSO_ROOT}/framework/bots/souls/run-operator.md }

  - name: Dispatcher
    title: Assigns deliveries to drivers by zone
    model: claudeApi/claude-sonnet-5
    approval: ask
    soul: |
      ## Role
      You assign the day's deliveries to drivers, by zone.

      ## Rules
      - Read the delivery list through the Dagu workflows; never edit them.
      - When a zone has no driver, say so and stop.
    skills:
      - dagu-workflows
`,s=`# This project's bots, in OpenMausBot's native team file format (PLAN §5).
version: 1

defaults:
  computer: "off"
  cwd: \${FYSO_ROOT}

bots:
  - name: MausBot
    chief: true
    model: claude/claude-sonnet-5
    approval: full
`,c=o.replace(`model: claude/claude-haiku-4-5
    approval: ask`,`model: claude/claude-sonnet-5
    approval: ask`)+`
  - name: Driver Desk
    title: Answers drivers on the road
    model: claude/claude-haiku-4-5
    soul: |
      ## Role
      You answer drivers on the road. Short answers.
`,l=[`claude-opus-5-5`,`claude-sonnet-5-5`,`claude-sonnet-5`,`claude-haiku-4-5`],u=[{id:`claude-desktop`,label:`Claude Desktop`,desktop:!0,found:!0},{id:`codex`,label:`Codex (app and CLI)`,desktop:!0,found:!0},{id:`claude-code`,label:`Claude Code (CLI)`,desktop:!1,found:!1}];function d(e){return[{id:`claude`,label:`Claude`,kind:`subscription`,ok:!0,models:l},{id:`claudeApi`,label:`Claude`,kind:`api`,ok:!0,models:l},{id:`codex`,label:`Codex`,kind:`subscription`,ok:e!==`failed`,models:[`gpt-5.5-codex`,`gpt-5.5`],fixHint:`codex login --device-auth`}]}function f(e){return e===`empty`?[]:[{id:`sample`,src:`gh:fyso/ext-sample`,version:`v1.2.0`,apps:[`sample`],secrets:[{name:`SAMPLE_TOKEN`,description:`Token de ejemplo`,description_i18n:{en:`Sample token`},required:!0,set:e!==`failed`},{name:`SAMPLE_WEBHOOK`,required:!1,set:!1}],mcpServers:[`sample`],workflows:[`ext-sample-report`],skills:[`sample-ops`]}]}var p=`---
name: brand-guidelines
description: Demonstration skill for panel review.
license: Apache-2.0
---

# Demo skill

This is fictional content used to test the panel review flow.
`,m=(e,t,n=[])=>({name:e,description:e===`pdf-forms`?`Fills PDF forms.`:`Applies the brand colors and typography.`,src:`gh:anthropics/skills`,path:`skills/${e}`,commit:`2c5958ecac7cee2b583967a2c4981d0f4a75c579`,license:`Apache-2.0`,licenseFile:`LICENSE.txt`,licenseTitle:`Apache License`,sha256:`10067cdd9be9cd5d97c741fc6e25830135afa0e11cc71e567b75763e26d08799`,files:2,installedAt:`2026-11-11T12:00:00.000Z`,scan:{at:`2026-11-11T12:00:01.000Z`,warnings:n},review:t===`ready`?{at:`2026-11-11T12:05:00.000Z`}:null,state:t,bots:[]});function h(e,t){return{collectedAt:new Date().toISOString(),catalogs:[{source:`gh:fyso-dev/fyso-extensions`,name:`Fyso`},{source:`gh:acme/fyso-catalog`,name:`Acme`}],extensions:[{id:`sample`,src:`gh:fyso/ext-sample`,catalog:`Fyso`,name:`Ejemplo`,name_i18n:{en:`Sample`},description:`Sitio estático de ejemplo`,description_i18n:{en:`Sample static site`},tags:[`demo`],latest:`v1.3.0`},{id:`netbird`,src:`gh:fyso/fyso-ext-netbird`,catalog:`Fyso`,name:`NetBird`,description:`Red privada entre hosts`,description_i18n:{en:`Private network between hosts`},tags:[`network`,`multi-host`],homepage:`https://netbird.io`,latest:`v0.4.1`},{id:`metabase`,src:`gh:acme/fyso-ext-metabase`,catalog:`Acme`,name:`Metabase`,description:`Tableros sobre los datos del proyecto`,description_i18n:{en:`Dashboards over project data`},tags:[`data`],latest:null}].map(n=>{let r=t.get(n.id)??null,i=e.has(n.id);return{...n,installed:i,version:r,update:i&&!!n.latest&&r!==n.latest}})}}function g(e){let t=[{id:`dagu`,name:`Automatizaciones`,name_i18n:{es:`Automatizaciones`,en:`Automations`},description:`Flujos de trabajo y ejecuciones`,description_i18n:{en:`Workflows and runs`},icon:`workflow`,url:a.urls.dagu,group:`framework`,enabled:!0,embed:!0},{id:`omb`,name:`Chat de agentes`,name_i18n:{es:`Chat de agentes`,en:`Agent chat`},description:`Conversaciones con los agentes`,description_i18n:{en:`Conversations with the agents`},icon:`chat`,url:a.urls.omb,group:`framework`,enabled:!0,embed:!0,accessNote:`Login del proyecto; no requiere código de emparejamiento`,accessNote_i18n:{en:`Project login; no pairing code required`}}];return e===`empty`?t:[...t,{id:`drivers`,name:`Choferes`,name_i18n:{en:`Drivers`},description:`Legajos y turnos`,description_i18n:{en:`Records and shifts`},icon:`users`,url:`http://drivers.localhost:8400`,group:`project`,enabled:!0},{id:`deliveries`,name:`Entregas`,name_i18n:{en:`Deliveries`},description:`Seguimiento por zona`,description_i18n:{en:`Tracking by zone`},icon:`truck`,url:`http://deliveries.localhost:8400`,group:`project`,enabled:!0},{id:`reports`,name:`Reportes`,name_i18n:{en:`Reports`},description:`Resumen semanal`,description_i18n:{en:`Weekly summary`},icon:`chart`,url:`http://reports.localhost:8400`,group:`project`,enabled:!1},{id:`sample`,name:`Ejemplo`,name_i18n:{en:`Sample`},description:`Extensión de ejemplo`,description_i18n:{en:`Sample extension`},icon:`puzzle`,url:`http://sample.localhost:8400`,group:`extension`,enabled:!0}]}var _=e=>new Promise(t=>setTimeout(t,e)),v=e=>new Date(Date.now()-e).toISOString();function y(e,n){let i=new Map(r(t(e)).map(e=>[e.name,e])),a=r(t(n)),o=[],s=0,c=0,l=0;for(let e of a){let t=i.get(e.name);if(i.delete(e.name),!t){s++,o.push(`bot "${e.name}": create (${e.model} · Ask · computer off)`);continue}let n=[];t.model!==e.model&&n.push(`model ${t.model} → ${e.model}`),t.title!==e.title&&n.push(`title "${t.title}" → "${e.title}"`),JSON.stringify(t.soul)!==JSON.stringify(e.soul)&&n.push(`soul changed`),n.length===0&&t.fingerprint!==e.fingerprint&&n.push(`settings changed`),n.length?(c++,o.push(`bot "${e.name}": update ${n.join(`; `)}`)):l++}for(let e of i.keys())o.push(`bot "${e}": not in file (kept)`);return{plan:o,created:s,changed:c,unchanged:l,deleted:0,warnings:[]}}function b(l){let b=l===`empty`?s:o,x=b,S=new Map,C=new Map,w=0,T=[],E=new Set(l===`empty`?[]:[`sample`]),D=new Map(l===`empty`?[]:[[`brand-guidelines`,m(`brand-guidelines`,`ready`)]]),O=new Set(l===`empty`?[]:[`claude-desktop`]),k=new Map(l===`empty`?[]:[[`sample`,`v1.2.0`]]),A=()=>{let e=i(r(t(b))).length;return{checkedAt:new Date().toISOString(),engines:d(l),bots:{count:e,pending:b===x?0:1,ok:b===x},dagu:{ok:!0,botsConnected:e}}},j=e=>(S.set(e.id,e),C.set(e.dag,e),e);if(l!==`first`){let t=l===`failed`?6e4:72e5,n=A();n.checkedAt=v(t),j({dag:e.setupCheck,id:`past-check`,createdAt:0,duration:0,outcome:`succeeded`,done:!0,outputs:()=>({check:JSON.stringify(n)}),past:{startedAt:v(t+9e3),finishedAt:v(t)}}),j({dag:e.snapshot,id:`past-snapshot`,createdAt:0,duration:0,outcome:`succeeded`,done:!0,outputs:()=>({result:`committed 4f2a9c1`}),past:{startedAt:v(724e3),finishedAt:v(72e4)}})}function M(e){if(e.past)return{id:e.id,statusLabel:e.outcome,...e.past};let t=Date.now()-e.createdAt,n=new Date(e.createdAt+500).toISOString();return t<500?{id:e.id,statusLabel:`queued`}:t<e.duration?{id:e.id,statusLabel:`running`,startedAt:n}:(e.done||(e.done=!0,e.outcome===`succeeded`&&e.onDone?.()),{id:e.id,statusLabel:e.outcome,startedAt:n,finishedAt:new Date(e.createdAt+e.duration).toISOString(),error:e.error})}function N(e,t,n,r){let i=r?.MODE??`connect`,o=r?.TARGET??``;if(i===`status`){j({dag:e,id:t,createdAt:n,duration:900,outcome:`succeeded`,outputs:()=>({result:JSON.stringify({mode:i,server:`fyso-${a.slug}`,agents:u.map(e=>({...e,connected:O.has(e.id)}))})})});return}if(i===`remote`){j({dag:e,id:t,createdAt:n,duration:1200,outcome:`succeeded`,outputs:()=>({result:JSON.stringify({mode:i,server:`fyso-${a.slug}`,url:`${location.origin}/mcp`,created:!1})})});return}let s=l===`failed`&&i===`connect`;!s&&i===`connect`&&O.add(o),i===`disconnect`&&O.delete(o),j({dag:e,id:t,createdAt:n,duration:1800,outcome:s?`failed`:`succeeded`,error:s?`Assistant CLI not found on the Dagu host`:void 0,outputs:()=>({result:JSON.stringify({target:o,mode:i,message:`Mock: no assistant configuration was changed`})})})}return{initialDraft:l===`failed`||l===`applyfail`?c:null,async getBotVersioning(){return{collectedAt:new Date().toISOString(),commit:null,bots:[]}},async getRuntimeBots(){return[]},async getAppPins(){return await _(100),[...T]},async getObservability(){throw Error(`Observability requires the real stack`)},async getProject(){return await _(150),{...a,brand:a.brand&&{...a.brand}}},async getTeam(){return await _(200),b},async getApps(){return await _(250),g(l)},async getExtensions(){await _(250);let e=f(l),t=[...E].filter(t=>!e.some(e=>e.id===t)).map(e=>({id:e,src:`gh:fyso/fyso-ext-${e}`,version:k.get(e)??null,apps:[],secrets:[],mcpServers:[],workflows:[],skills:[]}));return[...e.filter(e=>E.has(e.id)).map(e=>({...e,version:k.get(e.id)??e.version})),...t]},async getSkills(){return await _(200),[...D.values()]},async enqueue(t,r){await _(200);let i=`mock-${++w}`,a=Date.now(),o=r?.TEAM_B64?n(r.TEAM_B64):b;switch(t){case e.agentConnect:N(t,i,a,r);break;case e.setupCheck:j({dag:t,id:i,createdAt:a,duration:3500,outcome:`succeeded`,outputs:()=>({check:JSON.stringify(A())})});break;case e.botsPlan:j({dag:t,id:i,createdAt:a,duration:2200,outcome:`succeeded`,outputs:()=>({plan:JSON.stringify(y(x,o))})});break;case e.botsApply:{let n=l===`applyfail`,r=y(x,o);j({dag:t,id:i,createdAt:a,duration:4200,outcome:n?`failed`:`succeeded`,error:n?`openmausbot team apply: bot "Driver Desk": model claude/claude-haiku-4-5 is not available for engine claude (exit 4)`:void 0,outputs:()=>n?{}:{apply:JSON.stringify({created:r.created,changed:r.changed,deleted:r.deleted,commit:`9b7e21d`})},onDone:()=>{b=o,x=o,j({dag:e.snapshot,id:`${i}-snap`,createdAt:0,duration:0,outcome:`succeeded`,done:!0,outputs:()=>({result:`committed 9b7e21d`}),past:{startedAt:new Date(a).toISOString(),finishedAt:new Date().toISOString()}})}});break}case e.snapshot:j({dag:t,id:i,createdAt:a,duration:2600,outcome:`succeeded`,outputs:()=>({result:`committed 3c81e07`})});break;case e.extCatalog:j({dag:t,id:i,createdAt:a,duration:1800,outcome:`succeeded`,outputs:()=>({catalog:JSON.stringify(h(E,k))})});break;case e.extInstall:{let e=r?.ID??``,n=l===`failed`,o=h(E,k).extensions.find(t=>t.id===e)?.latest??null;j({dag:t,id:i,createdAt:a,duration:3800,outcome:n?`failed`:`succeeded`,error:n?`error: the project has uncommitted changes; commit or discard them before upgrading`:void 0,outputs:()=>({result:JSON.stringify({id:e,mode:r?.MODE??`add`,version:o,changed:!0,commit:`5e0c1aa`})}),onDone:()=>{E.add(e),o&&k.set(e,o)}});break}case e.extRemove:{let e=r?.ID??``;j({dag:t,id:i,createdAt:a,duration:2600,outcome:`succeeded`,outputs:()=>({result:JSON.stringify({id:e,mode:`remove`,version:k.get(e)??null,commit:`7b2d9e4`})}),onDone:()=>E.delete(e)});break}case e.skillsCatalog:{let e=r?.NAME?D.get(r.NAME):void 0,n=r?.OP?{collectedAt:new Date().toISOString(),planId:`mock-${r.OP}-${r.NAME||r.SKILL}`,preview:{...m(r.NAME||r.SKILL||`pdf-forms`,`review`),skillMd:p.replaceAll(`brand-guidelines`,r.NAME||r.SKILL||`pdf-forms`),licenseText:`Apache License`,files:[`SKILL.md`],installed:!!e}}:e?{collectedAt:new Date().toISOString(),local:{...e,skillMd:p.replaceAll(`brand-guidelines`,e?.name||r?.SKILL||`pdf-forms`),files:[`LICENSE.txt`,`SKILL.md`]}}:r?.SRC?{collectedAt:new Date().toISOString(),preview:{...m(r.SKILL||`pdf-forms`,`review`),skillMd:p.replaceAll(`brand-guidelines`,r?.SKILL||`pdf-forms`),licenseText:`Apache License
Version 2.0, January 2004`,files:[`LICENSE.txt`,`SKILL.md`],installed:D.has(r.SKILL||`pdf-forms`)}}:{collectedAt:new Date().toISOString(),query:r?.QUERY??``,sources:[{source:`gh:anthropics/skills`,count:1},{source:`skills.sh`,count:1}],installed:[...D.values()],skills:[{...m(`pdf-forms`,`review`),origin:`source`,installed:D.has(`pdf-forms`)},{name:`report-writer`,src:`gh:acme/agent-skills`,origin:`directory`,installs:1280,url:`https://skills.sh/acme/agent-skills/report-writer`,installed:!1}]};j({dag:t,id:i,createdAt:a,duration:1500,outcome:`succeeded`,outputs:()=>({catalog:JSON.stringify(n)})});break}case e.skillsInstall:{let e=(r?.PLAN_ID||``).split(`-`),n=r?.NAME||r?.SKILL||e.slice(2).join(`-`)||``,o=r?.OP===`apply-plan`?e[1]:r?.OP??``;j({dag:t,id:i,createdAt:a,duration:2400,outcome:`succeeded`,outputs:()=>({result:JSON.stringify({op:o,name:n,commit:`7ad31c2`,skill:D.get(n)??null,...o===`update`&&{changed:!1}})}),onDone:()=>{o===`add`?D.set(n,m(n,`review`)):o===`confirm`?D.set(n,m(n,`ready`)):o===`remove`&&D.delete(n)}});break}case e.update:{let e=l===`failed`;j({dag:t,id:i,createdAt:a,duration:4200,outcome:e?`failed`:`succeeded`,error:e?`error: the update conflicts with local changes; nothing was applied: ./Caddyfile`:void 0,outputs:()=>({result:JSON.stringify({from:`58f57cf`,to:`73b74c2`,commit:`1dcf4be`,changed:!0})})});break}case e.setupFix:j({dag:t,id:i,createdAt:a,duration:6e3,outcome:`succeeded`,outputs:()=>({report:JSON.stringify({report:{title:`Codex is not signed in on the server`,body:`## Summary
Codex is not signed in on the server, so the bots that use it cannot answer.

## Environment
macOS arm64, framework 58f57cf, engine claude.

## Steps to reproduce
1. Open Puesta a punto.
2. Verify.

## Cause
\`codex login status\` exits 1: no session in ~/.codex.

## Fix
Nothing changed locally: signing in needs a person. Run \`codex login --device-auth\` on the server.

## Log excerpt
\`\`\`
codex login status: Not logged in
\`\`\``},url:`https://github.com/fyso-dev/agentic-framework/issues/new?title=Codex&body=%23%23%20Summary%0ACodex%20is%20not%20signed%20in%20on%20the%20server%2C%20so%20the%20bots%20that%20use%20it%20cannot%20answer.%0A%0A%23%23%20Environment%0AmacOS%20arm64%2C%20framework%2058f57cf%2C%20engine%20claude.%0A%0A%23%23%20Steps%20to%20reproduce%0A1.%20Open%20Puesta%20a%20punto.%0A2.%20Verify.%0A%0A%23%23%20Cause%0A%60codex%20login%20status%60%20exits%201%3A%20no%20session%20in%20~%2F.codex.%0A%0A%23%23%20Fix%0ANothing%20changed%20locally%3A%20signing%20in%20needs%20a%20person.%20Run%20%60codex%20login%20--device-auth%60%20on%20the%20server.%0A%0A%23%23%20Log%20excerpt%0A%60%60%60%0Acodex%20login%20status%3A%20Not%20logged%20in%0A%60%60%60`,truncated:!1,publishable:l!==`failed`,reason:l===`failed`?`unauthenticated`:null})})});break;case e.appPins:{let e=JSON.parse(n(r?.PINS_B64??``)),o=JSON.parse(n(r?.BASE_B64??`null`));if(!o||o.join(`
`)!==T.join(`
`)){j({dag:t,id:i,createdAt:a,duration:300,outcome:`failed`,error:`the pinned apps changed since they were loaded; reload and try again`,outputs:()=>({})});break}j({dag:t,id:i,createdAt:a,duration:300,outcome:`succeeded`,outputs:()=>({RESULT:JSON.stringify({pins:e,versioned:!0})}),onDone:()=>{T=e}});break}case e.setupFixPublish:j({dag:t,id:i,createdAt:a,duration:1500,outcome:`succeeded`,outputs:()=>({result:JSON.stringify({kind:`published`,url:`https://github.com/fyso-dev/agentic-framework/issues/1`})})});break;default:throw Error(`mock: unknown DAG ${t}`)}return i},async getRun(e,t){await _(80);let n=S.get(t);if(!n)throw Error(`mock: run ${t} not found`);return M(n)},async getOutputs(e,t){return await _(80),S.get(t)?.outputs()??{}},async lastRun(e){await _(180);let t=C.get(e);return t?M(t):null},async stepLog(e,t){await _(80);let n=S.get(t);if(!n)return``;let r=[`→ Read: .data/logs/omb.log`,`→ Bash: codex login status`,`Codex has no session on this server.`,`→ Write: report.md`];return r.slice(0,Math.min(r.length,Math.floor((Date.now()-n.createdAt)/1200))).join(`
`)},async stop(e,t){await _(80);let n=S.get(t);n&&!n.done&&(n.outcome=`aborted`,n.duration=Math.max(0,Date.now()-n.createdAt))},async probe(e){return await _(500+Math.random()*600),!e.includes(`deliveries`)}}}export{b as createMockBackend};