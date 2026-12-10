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
  // A profile name may contain spaces, but only where the boundary is explicit. Quotes and code
  // spans delimit a whole path: the name runs to the next separator, and the quote must close it.
  [/(["'`])C:\\Users\\[^\\/\r\n"'`<>|:*?]+(?=(?:[\\/][^\r\n"'`]*)?\1)/g,'$1${HOME}'],
  // Brackets often wrap prose, so a spaced name counts only when the profile is the whole content:
  // `(C:\Users\Sam and edited docs/PLAN.md)` falls through to the first-space rule below.
  [/(?<=[(\[<])C:\\Users\\[^\\/\r\n"'`<>|:*?()[\]]+(?=[)\]>])/g,'${HOME}'],
  // In free text the name ends at the first whitespace, so prose after a drive-C profile with no
  // separator (a later relative path such as docs/PLAN.md) is never swallowed into the name.
  [/C:\\Users\\[^\\/\s"'<>|`()[\]]*/g,'${HOME}'],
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
  // Own walk over real directories only: never follow a symlink out of the copy (it may point back
  // into live OMB data) and never write through one. Dotfiles and dot-dirs are included on purpose.
  const walk=dir=>{
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      const name=path.join(dir,entry.name);
      if(entry.isDirectory())walk(name);
      else if(entry.isFile()&&/\.(md|ya?ml|json)$/.test(entry.name))
        fs.writeFileSync(name,portable(fs.readFileSync(name,'utf8'),process.env.FYSO_ROOT,process.env.HOME,{residual}));
    }
  };
  walk(base);
}
module.exports={portable};
