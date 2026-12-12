// Keep native team file references relative to their source, not the temporary render.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const yaml=require('./which.cjs').yaml();
const source=process.argv[2],base=path.resolve(process.argv[3]||path.dirname(source));
const marker='__FYSO_PATH_ROOT__',homeMarker='__FYSO_PATH_HOME__';
// portable-state.cjs writes the account's real home as ${HOME} (never a confined HOME), so
// paths OpenMausBot needs absolute (file, cwd) get that same home back.
const home=os.userInfo().homedir||process.env.HOME;
const team=yaml.parse(fs.readFileSync(source,'utf8').replaceAll('${FYSO_ROOT}',marker).replaceAll('${HOME}',homeMarker));
function resolveFiles(value) {
  if(!value||typeof value!=='object')return;
  for(const [key,child] of Object.entries(value)) {
    if(typeof child==='string') {
      const isPath=key==='file'||key==='cwd';
      const text=child.replaceAll(marker,isPath?process.env.FYSO_ROOT:'${FYSO_ROOT}').replaceAll(homeMarker,isPath?home:'${HOME}');
      value[key]=key==='file'&&!path.isAbsolute(text)?path.resolve(base,text):text;
    } else resolveFiles(child);
  }
}
resolveFiles(team);
// Skills from outside the project reach OpenMausBot only with the content a person
// confirmed (D64); entries that are off and whose file is gone are left out as well.
const {gate}=require('./skills.cjs');
for(const bot of [team.defaults,...(Array.isArray(team.bots)?team.bots:[])]) {
  if(bot?.appearance!==undefined) {
    require('./bot-appearance.cjs').validateAppearance(bot.appearance);
    delete bot.appearance;
  }
  if(!Array.isArray(bot?.skills))continue;
  bot.skills=bot.skills.filter(entry=>entry?.enabled !== false || !entry.file || fs.existsSync(entry.file)).map(entry=>gate(entry,bot.name) ? entry : {...entry,enabled:false});
}
process.stdout.write(JSON.stringify(team));
