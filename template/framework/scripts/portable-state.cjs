// Normalize known host paths only in the VERSIONED copy, never in live OMB data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
// Memory logs only (`residual`): host paths that are neither FYSO_ROOT nor a known home (another
// account, temp dirs, Homebrew) still get a stable marker, so nothing check-paths.cjs PATTERN rejects
// reaches the snapshot. Never for team.yaml/skills: those values are applied back on restore.
const RESIDUAL=[
  [/(?:\/private)?\/var\/folders\/[^/\s]+\/[^/\s]+\/[A-Z]\//g,'${TMPDIR}/'],
  [/(?:\/private)?\/var\/folders\//g,'${TMPDIR}/'],
  [/\/private\/tmp\//g,'${TMPDIR}/'],
  [/\/Users\/[A-Za-z0-9._-]+/g,'${HOME}'],
  [/\/home\/[A-Za-z0-9._-]+\//g,'${HOME}/'],
  [/\/opt\/homebrew\//g,'${HOMEBREW_PREFIX}/'],
  // Only the profile segment: Windows paths may mix `\` and `/`, and the suffix must survive.
  // A profile name may contain spaces, so take it whole up to the next separator; without one,
  // stop at whitespace so surrounding log text is not swallowed. Markdown delimiters (code spans,
  // link brackets) also end the name, so a later path in the same line is never joined to it.
  // Windows drops trailing spaces from names, so a spaced name must end in a non-space right at the
  // separator: `C:\Users\Sam and opened /api/status` keeps its prose and only `Sam` is replaced.
  [/C:\\Users\\(?:[^\\/\r\n"'<>|:*?`()[\]]*[^\\/\s"'<>|:*?`()[\]](?=[\\/])|[^\\/\s"'<>|`()[\]]*)/g,'${HOME}'],
];
// Confined processes run with HOME inside the project, so also normalize the account's real home.
function portable(text,root,home,{residual=false}={}) {
  if(root)text=text.replaceAll(root,'${FYSO_ROOT}');
  const homes=[...new Set([home,os.userInfo().homedir].filter(h=>h&&h!=='/'))].sort((a,b)=>b.length-a.length);
  for(const h of homes)text=text.replaceAll(h,'${HOME}');
  // Repeat until stable: replacing an outer home can leave a nested one (a home under a home) behind.
  for(let before=null;residual&&before!==text;) {
    before=text;
    for(const [pattern,marker] of RESIDUAL)text=text.replace(pattern,marker);
  }
  return text;
}
if(require.main===module) {
  const [base,flag]=process.argv.slice(2),residual=flag==='--residual';
  // readdirSync, not globSync: glob skips dotfiles and dot-dirs, which the snapshot copies and git tracks.
  for(const file of fs.readdirSync(base,{recursive:true})) {
    if(!/\.(md|ya?ml|json)$/.test(file))continue;
    const name=path.join(base,file);
    if(fs.lstatSync(name).isFile())fs.writeFileSync(name,portable(fs.readFileSync(name,'utf8'),process.env.FYSO_ROOT,process.env.HOME,{residual}));
  }
}
module.exports={portable};
