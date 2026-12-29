#!/usr/bin/env bash
# Update this project to a newer framework revision (fyso-update). Prints JSON.
# REF: a tag, branch or commit of the template (default: Copier's latest tag,
# or HEAD when the template has none). SRC: another Copier source for this run
# only, such as a local clone when the host cannot read the template repo; the
# answers file keeps its own _src_path.
# A running project always has uncommitted state (bot memory), and Copier
# refuses to update a dirty tree: the update runs in a clean worktree of HEAD,
# is committed there as one commit and fast-forwarded into the project.
set -euo pipefail
source "$(dirname "$0")/lib.sh"
# Absolute: both scripts run Copier from a clean worktree of an older commit,
# which may not contain the GitHub credential helper yet.
auth="$(cd "$(dirname "$0")" && pwd)/github-auth.cjs"
which_js="$(cd "$(dirname "$0")" && pwd)/which.cjs"
(( $# <= 1 )) || fail "usage: mise run update [ref]"
ref=${1:-${REF:-}}; src=${SRC:-}
[[ -z $ref || $ref =~ ^[A-Za-z0-9._/-]{1,100}$ ]] || fail "REF must be a tag, branch or commit"
# Inside the sandbox (a Dagu step, D93) Copier cannot run: git init and clone write
# .git/config and older templates hold .mcp.json, both forbidden to confined processes.
# The project's unconfined connector service runs this same script instead.
if [[ -n ${FYSO_CONFINED:-} ]]; then
  [[ -z $src ]] || fail "SRC needs a terminal: the update service only uses the project's own template source"
  exec node - "$(connector_setup_socket)" "$ref" <<'JS'
const http = require('node:http');
const [socketPath, ref] = process.argv.slice(2);
const auth = 'Basic ' + Buffer.from(`${process.env.FYSO_ADMIN_USER}:${process.env.FYSO_ADMIN_PASSWORD}`).toString('base64');
const request = http.request({socketPath, path:'/internal/framework-update', method:'POST',
  headers:{'Content-Type':'application/json', Authorization:auth}}, response => {
  let body = ''; response.setEncoding('utf8');
  response.on('data', chunk => { body += chunk; });
  response.on('end', () => {
    let data = {}; try { data = JSON.parse(body); } catch {}
    if (response.statusCode === 200) { process.stdout.write(`${JSON.stringify(data)}\n`); return; }
    // A connector service started before this endpoint existed answers every unknown path with 404.
    if (response.statusCode === 404 && data.error === 'notFound') {
      process.stderr.write("error: the connector service is running an older version of the framework; restart connector-setup (mise exec -- framework/scripts/pc.sh process restart connector-setup) or run 'mise run down && mise run up'\n");
      process.exit(1);
    }
    if (data.error === 'conflict') process.stdout.write(`${JSON.stringify(data)}\n`);
    process.stderr.write(`error: update failed (${data.error || response.statusCode})\n${data.detail || ''}\n`);
    process.exit(1);
  });
});
request.on('error', error => { process.stderr.write(`error: the update service is unavailable (${error.code || error.message}); run the update from a terminal\n`); process.exit(1); });
request.end(JSON.stringify({ref}));
JS
fi
answers=.copier-answers.yml
answer() {
  FYSO_WHICH_JS="$which_js" node - "$@" <<'JS'
const fs = require('node:fs');
const yaml = require(process.env.FYSO_WHICH_JS).yaml();
const [key, file, value] = process.argv.slice(2);
const answers = yaml.parseDocument(fs.readFileSync(file, 'utf8'));
if (answers.errors.length) throw answers.errors[0];
if (value === undefined) process.stdout.write(String(answers.get(key) ?? ''));
else {
  answers.set(key, value);
  fs.writeFileSync(file, answers.toString());
}
JS
}
# A commit is shown by its first 12 digits.
short() { [[ $1 =~ ^[0-9a-f]{40}$ ]] && printf '%s' "${1:0:12}" || printf '%s' "$1"; }
from=$(short "$(answer _commit "$answers")"); origin=$(answer _src_path "$answers")
# Resolve both saved and override local sources from the project, before cd.
src=${src:-$origin}
if [[ -d $src ]]; then src=$(cd "$src" && pwd); fi
base=$(git rev-parse HEAD)

wt=$(mktemp -d "${TMPDIR:-/tmp}/fyso-update.XXXXXXXX")
git worktree add -q --detach "$wt" HEAD >&2
trap 'git worktree remove --force "$wt" >/dev/null 2>&1 || true' EXIT
cd "$wt"
if [[ $src != "$origin" ]]; then
  # Copier reads the source from the answers file and needs a clean tree.
  answer _src_path "$answers" "$src"
  git commit -q -m "tmp: template source for this update" -- "$answers" >&2
fi
# This script replaces framework/ itself below: the template's migration (framework-replace.py)
# is for update scripts that predate that rule.
FYSO_UPDATE_REPLACES_FRAMEWORK=1 node "$auth" -- uvx --python 3.12.7 --from copier==9.19.1 copier update --trust --defaults --skip-answered ${ref:+--vcs-ref "$ref"} >&2
if [[ -f framework-pin.json ]]; then
  [[ $(answer framework_dist "$answers") == archive && ! -e framework ]] \
    || fail "the target template does not preserve archive mode"
fi
recorded=$(answer _commit "$answers"); to=$(short "$recorded")
# framework/ belongs to the template: local edits there are replaced by the target revision,
# never merged. Copier has already removed the files the target dropped; every file the
# target renders under framework/ is now written as rendered, from the same answers alone.
# An archive install keeps framework/ out of git and is replaced by framework:update instead.
owned=
if [[ ! -f framework-pin.json ]]; then
  render=$(mktemp -d "${TMPDIR:-/tmp}/fyso-render.XXXXXXXX")
  trap 'git worktree remove --force "$wt" >/dev/null 2>&1 || true; rm -rf "$render"' EXIT
  cp "$answers" "$render/$answers"
  answer _src_path "$render/$answers" "$src"
  node "$auth" -- uvx --python 3.12.7 --from copier==9.19.1 copier recopy --trust --defaults \
    --skip-answered --skip-tasks --quiet ${ref:+--vcs-ref "$ref"} "$render" >&2
  [[ $(answer _commit "$render/$answers") == "$recorded" ]] \
    || fail "the template moved during the update; run it again"
  [[ ! -d framework ]] || find framework -name '*.rej' -type f -delete
  if [[ -d $render/framework ]]; then
    owned=$(cd "$render" && find framework ! -type d)
    while IFS= read -r path; do rm -rf -- "$path"; done <<<"$owned"
    mkdir -p framework
    cp -R "$render/framework/." framework/
  fi
  # A committed file under framework/ that the target does not render (a chunk an older
  # build left behind) goes too: framework/ is the target's, file for file.
  while IFS= read -r -d '' path; do
    [[ -e $render/$path || -L $render/$path ]] && continue
    git rm -q --cached -- "$path" >/dev/null
    rm -f -- "$path"
  done < <(git ls-files -z -- framework)
fi
if [[ $src != "$origin" ]]; then
  answer _src_path "$answers" "$origin"
fi
# Copier writes conflict markers only into files it changed: scan those, never project
# content that merely quotes such a line (an email reply, a diff in a document).
conflicts=$( { find . -name '*.rej' -not -path './.git/*'; \
  git ls-files -z --modified --others --exclude-standard \
    | xargs -0 grep -IlE '^(<<<<<<<|>>>>>>>) ' /dev/null 2>/dev/null || true; } | sort -u)
if [[ -n $conflicts ]]; then
  # Record only the Copier worktree. The current checkout and its local edits stay intact.
  branch="fyso-update/conflict-${wt##*.}"
  git reset -q --mixed "$base"
  git add -A
  git commit -q -m "framework: record update conflict" >&2
  git branch "$branch" HEAD
  node -e 'console.log(JSON.stringify({error:"conflict",from:process.argv[1],to:process.argv[2],branch:process.argv[3],files:process.argv[4].split("\n")}))' \
    "$from" "$to" "$branch" "$conflicts"
  fail "the update conflicts with local changes; nothing was applied: inspect $branch ($conflicts)"
fi
# Mixed: a conflict Copier left in framework/ and replaced above leaves the index unmerged.
git reset -q --mixed "$base"
git add -A
commit=
if ! git diff --cached --quiet; then
  git commit -q -m "framework: update ${from} -> ${to}" >&2
  commit=$(git rev-parse HEAD)
fi
cd - >/dev/null
if [[ -n $commit ]]; then
  # Copier runs for minutes and the branch may move meanwhile (a memory snapshot, a bot
  # commit): replay the update commit onto the new tip in the worktree, never in the checkout.
  for _ in 1 2 3; do
    head=$(git rev-parse HEAD)
    [[ $head != "$base" ]] || break
    if ! git -C "$wt" rebase -q --onto "$head" "$base" >&2; then
      git -C "$wt" rebase --abort >/dev/null 2>&1 || true
      fail "the branch gained commits during the update that touch the same files; nothing was applied: run the update again"
    fi
    base=$head commit=$(git -C "$wt" rev-parse HEAD)
  done
  # Local edits outside framework/ are kept: one the update would overwrite stops it here,
  # before anything changes. Local edits to the template's framework/ files are replaced.
  touched=$(git -c core.quotePath=false diff --name-only "$base" "$commit" -- . ':(exclude)framework')
  blocked=$(git status --porcelain -z --no-renames --untracked-files=all \
    | while IFS= read -r -d '' entry; do
      ! grep -qxF -- "${entry:3}" <<<"$touched" || printf '%s ' "${entry:3}"
    done)
  [[ -z $blocked ]] \
    || fail "uncommitted changes block the update; commit or discard them: $blocked"
  owned+=$'\n'$(git -c core.quotePath=false diff --name-only --diff-filter=D "$base" "$commit" -- framework)
  git status --porcelain -z --no-renames --untracked-files=all -- framework \
    | while IFS= read -r -d '' entry; do
      path=${entry:3}
      grep -qxF -- "$path" <<<"$owned" || continue
      if git cat-file -e "HEAD:$path" 2>/dev/null; then
        GIT_LITERAL_PATHSPECS=1 git checkout -q HEAD -- "$path"
      else
        GIT_LITERAL_PATHSPECS=1 git rm -q --cached --ignore-unmatch -- "$path" >/dev/null
        rm -f -- "$path"
      fi
    done
  git merge -q --ff-only "$commit" >&2 \
    || fail "uncommitted changes block the update; commit or discard them"
  commit=$(git rev-parse --short HEAD)
fi

# Tools, generated config and the new process and route fragments.
# Always activate, including no-change retries after an earlier activation failure.
install_tools
node framework/scripts/mcp-config.cjs >&2
node framework/scripts/panel-data.cjs config >&2
# Running processes keep the code they started with. Each run script records what it loads
# (service-state.cjs), so a process is stale until it restarts: a retry after a failed
# activation or restart finds the same ones, and an archive installed by framework:update
# counts as well. Dagu runs this workflow and OMB the bots that may start it: they are left
# for the panel's restart action. So is the connector service when it runs this update
# (FYSO_UPDATE_SELF): it restarts itself once the panel has the response.
restarted=() pending=()
if stack_running; then
  pc project update >&2
  restart=() stale=$(node framework/scripts/service-state.cjs stale)
  for name in $stale; do
    case $name in
      dagu|omb|"${FYSO_UPDATE_SELF:-dagu}") pending+=("$name") ;;
      *) restart+=("$name") ;;
    esac
  done
  node framework/scripts/service-state.cjs pending ${pending[@]+"${pending[@]}"}
  for name in ${restart[@]+"${restart[@]}"}; do
    pc process restart "$name" >&2
    restarted+=("$name")
  done
  pc process restart caddy >&2
  restarted+=(caddy)
fi
node -e '
const [from, to, commit, restarted, pending] = process.argv.slice(1);
const list = text => text.split(" ").filter(Boolean);
console.log(JSON.stringify({from, to, commit: commit || null, changed: !!commit, restarted: list(restarted), pending: list(pending)}));
' "$from" "$to" "$commit" "${restarted[*]:-}" "${pending[*]:-}"
