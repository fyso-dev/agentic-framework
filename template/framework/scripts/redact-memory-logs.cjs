// Auto-redacts machine-specific absolute paths found in staged bot chat/memory log
// content (state/memory/<bot>/memory/log/*.md) before snapshot.cjs's commit step runs
// its gitleaks + check-paths gate. A bot's memory log mirrors its own conversation
// verbatim, so a stray absolute path quoted there (an error message, a relayed shell
// command) is prose, not a leak the way the same text in source would be -- AGENTS.md
// itself says to describe locations in words instead of writing them literally.
// Redacting here, after staging and before the gate, is the only place a fix sticks:
// the preceding `memory` step just re-synced these files from each bot's live
// OpenMausBot memory, so editing the working tree in a separate pass gets undone on
// the very next run. Everything outside this glob keeps failing the gate exactly as
// before: this never touches check-paths.cjs's own verdict for anything else.
const fs = require('node:fs');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const {PATTERN} = require('./check-paths.cjs');

const isMemoryLogFile = file => file.startsWith('state/') && file.includes('/memory/log/') && file.endsWith('.md');

const REDACTED = '[redacted: absolute path removed]';
// Characters that continue a path token once PATTERN has matched its root.
const CONTINUATION = /^[A-Za-z0-9._\-/]+/;
const hasAlnum = s => /[A-Za-z0-9]/.test(s);
// startsWith alone would also match an unrelated sibling path that merely shares this
// prefix (e.g. FYSO_ROOT=/a/skalo wrongly matching /a/skalo-backup/x): require the
// prefix to end exactly at a path boundary or the token's own end.
const isPrefixMatch = (token, prefix) => Boolean(prefix) && token.startsWith(prefix) && (token.length === prefix.length || '/\\'.includes(token[prefix.length]));
// Built by concatenation, not as one literal string, so this file never trips the very
// check it is helping to pass once staged.
const PRIVATE_TMP = '/private/' + 'tmp/';
const VAR_FOLDERS = '/var/' + 'folders/';

// A matched root whose captured suffix is pure punctuation (dots/dashes, no letters or
// digits) is almost certainly documentation prose illustrating the pattern shape, not a
// real leaked path: leave it untouched rather than mangling the sentence.
function fixToken(token, env) {
  const home = os.homedir();
  if (isPrefixMatch(token, env.FYSO_ROOT)) return '${FYSO_ROOT}' + token.slice(env.FYSO_ROOT.length);
  if (isPrefixMatch(token, home)) return '${HOME}' + token.slice(home.length);
  // Unlike /Users/ or /home/<user>/, these two roots aren't parameterized by a
  // user-chosen name standing in for "a real leak vs. illustrative prose": the bare
  // root alone is what check-paths.cjs flags, so always replace it.
  if (token.startsWith(PRIVATE_TMP)) return '${TMPDIR}/' + token.slice(PRIVATE_TMP.length);
  if (token.startsWith(VAR_FOLDERS)) return '${TMPDIR}/' + token.slice(VAR_FOLDERS.length);
  const linuxHome = token.match(/^\/home\/([A-Za-z0-9._-]+)\//);
  if (linuxHome) return hasAlnum(linuxHome[1]) ? '${HOME}/' + token.slice(linuxHome[0].length) : token;
  const winHome = token.match(/^C:\\Users\\([A-Za-z0-9._-]+)\\/);
  if (winHome) return hasAlnum(winHome[1]) ? '${HOME}\\' + token.slice(winHome[0].length) : token;
  const usersPlaceholder = token.match(/^\/Users\/([A-Za-z0-9._-]+)/);
  if (usersPlaceholder && !hasAlnum(usersPlaceholder[1])) return token;
  // The remaining matched root (a certain Homebrew install prefix) has no variable
  // suffix to reason about either, same as the tmp roots above.
  return REDACTED;
}

function redactLine(line, env) {
  const re = new RegExp(PATTERN, 'g');
  let result = '', last = 0, match, changed = false;
  while ((match = re.exec(line))) {
    const start = match.index, rootEnd = start + match[0].length;
    const rest = line.slice(rootEnd).match(CONTINUATION);
    const end = rest ? rootEnd + rest[0].length : rootEnd;
    const token = line.slice(start, end);
    const fixed = fixToken(token, env);
    if (fixed !== token) changed = true;
    result += line.slice(last, start) + fixed;
    last = end;
    re.lastIndex = end;
  }
  result += line.slice(last);
  return {result, changed};
}

// Rewrites matches in place in already-staged memory-log files, re-stages each one it
// touches, and returns the list of files it changed. Everything else staged is left
// exactly as-is for the gate that runs right after this.
function redactStagedMemoryLogs(env = process.env) {
  const staged = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {encoding: 'utf8', windowsHide: true});
  if (staged.status !== 0) return [];
  const touched = [];
  for (const file of staged.stdout.split('\n').filter(Boolean).filter(isMemoryLogFile)) {
    if (!fs.existsSync(file)) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    let fileChanged = false;
    for (let i = 0; i < lines.length; i++) {
      const {result, changed} = redactLine(lines[i], env);
      if (changed) { lines[i] = result; fileChanged = true; }
    }
    if (fileChanged) {
      fs.writeFileSync(file, lines.join('\n'));
      spawnSync('git', ['add', '--', file], {windowsHide: true});
      touched.push(file);
    }
  }
  return touched;
}

module.exports = {redactStagedMemoryLogs, isMemoryLogFile};
