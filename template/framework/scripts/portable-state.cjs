// Normalize known host paths only in the VERSIONED copy, never in live OMB data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
// Host paths that are neither FYSO_ROOT nor a known home (another account, temp dirs, Homebrew)
// still get a stable marker, so nothing check-paths.cjs PATTERN rejects reaches the snapshot.
const RESIDUAL=[
  [/(?:\/private)?\/var\/folders\/[^/\s]+\/[^/\s]+\/[A-Z]\//g,'${TMPDIR}/'],
  [/(?:\/private)?\/var\/folders\//g,'${TMPDIR}/'],
  [/\/private\/tmp\//g,'${TMPDIR}/'],
  [/\/Users\/[A-Za-z0-9._-]+/g,'${HOME}'],
  [/\/home\/[A-Za-z0-9._-]+\//g,'${HOME}/'],
  [/\/opt\/homebrew\//g,'${HOMEBREW_PREFIX}/'],
  [/C:\\Users\\[^\\\s"'<>|]*/g,'${HOME}'],
];
// Confined processes run with HOME inside the project, so also normalize the account's real home.
function portable(text,root,home) {
  if(root)text=text.replaceAll(root,'${FYSO_ROOT}');
  const homes=[...new Set([home,os.userInfo().homedir].filter(h=>h&&h!=='/'))].sort((a,b)=>b.length-a.length);
  for(const h of homes)text=text.replaceAll(h,'${HOME}');
  for(const [pattern,marker] of RESIDUAL)text=text.replace(pattern,marker);
  return text;
}
if(require.main===module) {
  const base=process.argv[2];
  for(const file of fs.globSync('**/*',{cwd:base})) {
    if(!/\.(md|ya?ml|json)$/.test(file))continue;
    const name=path.join(base,file);
    if(fs.lstatSync(name).isFile())fs.writeFileSync(name,portable(fs.readFileSync(name,'utf8'),process.env.FYSO_ROOT,process.env.HOME));
  }
}
module.exports={portable};
