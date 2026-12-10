// Panel UX regression on the built-in mock backend: an extension skill that needs the
// project's tools names the control that grants them and can grant them in place (#229).
const {chromium}=require('playwright'),http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const dist=path.resolve(__dirname,'../template/framework/panel/dist');
 const server=http.createServer((req,res)=>{
  const file=path.resolve(dist,'.'+new URL(req.url,'http://fixture').pathname);
  if(file!==dist&&!file.startsWith(dist+path.sep)){res.writeHead(404);return res.end();}
  const target=file===dist?path.join(dist,'index.html'):file;
  if(!fs.existsSync(target)){res.writeHead(404);return res.end();}
  res.setHeader('content-type',target.endsWith('.js')?'text/javascript':target.endsWith('.css')?'text/css':target.endsWith('.html')?'text/html':'application/octet-stream');
  res.end(fs.readFileSync(target));
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
 try {
  browser=await chromium.launch({headless:true});
  const page=await browser.newPage({viewport:{width:1360,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  const base=`http://127.0.0.1:${server.address().port}`;
  for(const [lang,t] of [['en',{tab:/^Connectors/,profile:/^Profile/,remove:'Remove access: Project',hint:/Connectors → Project/,grant:'Give access to the project',old:/Uses workflows/}],
                         ['es',{tab:/^Conectores/,profile:/^Perfil/,remove:'Quitar acceso: Proyecto',hint:/Conectores → Proyecto/,grant:'Dar acceso al proyecto',old:/Usa flujos/}]]){
   await page.goto(`${base}/?mock=ready&lang=${lang}#/bots/new`);
   // A new bot starts with the project's tools: take them away in Connectors.
   await page.getByRole('tab',{name:t.tab}).click();
   await page.getByRole('button',{name:t.remove,exact:true}).click();
   await page.getByRole('tab',{name:t.profile}).click();
   const skill=page.getByRole('switch',{name:'sample-ops',exact:true});
   await skill.waitFor();
   assert.equal(await skill.isDisabled(),true,'the skill needs the project tools');
   const hint=page.locator('.hint').filter({hasText:t.hint});
   await hint.waitFor();
   assert.doesNotMatch(await hint.innerText(),t.old,'the hint must not name a control the form no longer shows');
   await page.getByRole('button',{name:t.grant,exact:true}).click();
   assert.equal(await skill.isDisabled(),false,'granting project access enables the skill');
   assert.equal(await page.getByRole('button',{name:t.grant,exact:true}).count(),0);
   await skill.click();assert.equal(await skill.getAttribute('aria-checked'),'true');
   // The grant is the same one the Connectors tab shows.
   await page.getByRole('tab',{name:t.tab}).click();
   await page.getByRole('button',{name:t.remove,exact:true}).waitFor();
  }
  assert.deepEqual(errors,[]);console.log('PASS mock panel: skill needing project tools names Connectors → Project and grants it in place; en + es; no page errors');
 } finally {
  if (browser) await browser.close();
  await new Promise(r=>server.close(r));
 }
})().catch(e=>{console.error(e);process.exitCode=1;});
