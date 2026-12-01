// Wait for the owning extension's native process-compose readiness probes.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function pending(names,states) {
  return names.filter(name=>{
    const state=states.find(item=>item.name===name);
    if(!state)return true;
    if(state.has_ready_probe)return state.is_ready!=='Ready';
    return !state.is_running && !(state.status==='Completed' && state.exit_code===0);
  });
}
async function waitFor(names,{states,timeoutMs=120000,pollMs=500,now=Date.now,pause=sleep}) {
  const end=now()+timeoutMs;
  async function poll() {
    const waiting=pending(names,await states());
    if(!waiting.length)return;
    if(now()>=end)throw new Error(`Extension processes not ready: ${waiting.join(', ')}`);
    await pause(pollMs);
    return poll();
  }
  return poll();
}
/** The first `name` on PATH (with Windows' executable extensions there), resolved; null when absent. */
function executable(name,env=process.env) {
  const windows=process.platform==='win32';
  const dirs=(env.PATH||env.Path||'').split(path.delimiter).filter(Boolean);
  for(const dir of dirs)for(const suffix of windows?['.exe','']:['']) {
    const file=path.join(dir,name+suffix);
    try {if(fs.statSync(file).isFile())return fs.realpathSync(file);} catch {/* next */}
  }
  return null;
}
/**
 * What must be ready before an extension's hook runs, and how to ask: the project's own
 * processes plus the extension's, from the running supervisor. Linux and macOS: its Unix socket
 * (lib.sh's PC_SOCKET) and the core of process-compose.yaml. Native Windows: its authenticated
 * loopback (.data/windows-supervisor, pc-windows.ps1) and the stack it rendered (windows-stack.cjs).
 */
function supervisor(id,{env=process.env,root=process.cwd(),read=require('./extensions.cjs').read,binary}={}) {
  const own=fs.existsSync(path.join(root,`extensions/${id}/process.yaml`))?Object.keys(read(path.join(root,`extensions/${id}/process.yaml`)).processes||{}):[];
  if(process.platform==='win32') {
    const state=path.join(env.FYSO_DATA||path.join(root,'.data'),'windows-supervisor');
    const stack=path.join(state,'stack.yaml');
    const core=fs.existsSync(stack)?Object.keys(read(stack).processes||{}).filter(name=>!own.includes(name)&&!/^ext-/.test(name)):[];
    const exe=binary||executable('process-compose',env);
    if(!exe)throw new Error('process-compose is not on PATH');
    const client=()=>['--address','127.0.0.1','--port',fs.readFileSync(path.join(state,'port'),'utf8').trim(),'--token-file',path.join(state,'token')];
    return {names:[...core,...own],states:async()=>JSON.parse(execFileSync(exe,[...client(),'process','list','-o','json'],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe'],windowsHide:true}))};
  }
  const socket=`/tmp/fyso-${env.FYSO_PROJECT||'unknown'}-${env.FYSO_HTTP_PORT||0}.sock`;
  const exe=binary||executable('process-compose',env);
  if(!exe)throw new Error('process-compose is not on PATH');
  const core=fs.existsSync(path.join(root,'process-compose.yaml'))?Object.keys(read(path.join(root,'process-compose.yaml')).processes||{}):[];
  return {names:[...core,...own],states:async()=>JSON.parse(execFileSync(exe,['process','list','-o','json','--unix-socket',socket],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}))};
}
module.exports={pending,waitFor,executable,supervisor};
if(require.main===module)(async()=>{
  const {read,validId}=require('./extensions.cjs');
  const [id,socket,exe]=process.argv.slice(2);
  if(!validId(id)||!socket)throw new Error('Extension id and project socket required');
  if(!exe||!path.isAbsolute(exe))throw new Error('Absolute process-compose executable required');
  const binary=fs.realpathSync(exe);
  const file=`extensions/${id}/process.yaml`;
  const core=fs.existsSync('process-compose.yaml') ? Object.keys(read('process-compose.yaml').processes||{}) : [];
  const own=fs.existsSync(file) ? Object.keys(read(file).processes||{}) : [];
  const names=[...core,...own];
  await waitFor(names,{states:async()=>JSON.parse(execFileSync(binary,['process','list','-o','json','--unix-socket',socket],{encoding:'utf8',timeout:10000,stdio:['ignore','pipe','pipe']}))});
})().catch(error=>{console.error(error.message);process.exitCode=1;});
