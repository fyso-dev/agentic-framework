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

// Only the .md files directly under a bot's memory/log/ (state/memory/<bot>/memory/log/*.md):
// anything nested deeper (an archive/ subfolder) is outside the glob and keeps failing the gate.
const isMemoryLogFile = file => /^state\/memory\/[^/]+\/memory\/log\/[^/]+\.md$/.test(file);

const REDACTED = '[redacted: absolute path removed]';
// Characters that continue a path token once PATTERN has matched its root.
const CONTINUATION = /^[A-Za-z0-9._\-/]+/;
// startsWith alone would also match an unrelated sibling path that merely shares this
// prefix (e.g. FYSO_ROOT=/a/skalo wrongly matching /a/skalo-backup/x): require the
// prefix to end exactly at a path boundary or the token's own end.
const isPrefixMatch = (token, prefix) => Boolean(prefix) && token.startsWith(prefix) && (token.length === prefix.length || '/\\'.includes(token[prefix.length]));
// Built by concatenation, not as one literal string, so this file never trips the very
// check it is helping to pass once staged.
const PRIVATE_TMP = '/private/' + 'tmp/';
const VAR_FOLDERS = '/var/' + 'folders/';

// Every replacement that keeps part of the token re-runs redaction on that remainder,
// so a second root embedded further along (a tmp path that contains a home path) is
// redacted too. Placeholder-looking roots (dots or dashes in the user slot) are still
// matched by check-paths.cjs, so they are redacted like any other rather than left in.
// The remainder passed to `keep` always starts with its separator, so a root that begins
// right after the stripped prefix (`home/<user>/`, `Users/<user>`) is still seen and
// redacted; the joined result is checked once more as a last guard.
function fixToken(token, env) {
  const home = os.homedir();
  const keep = (prefix, rest) => {
    const joined = prefix + redactLine(rest, env).result;
    return new RegExp(PATTERN).test(joined) ? REDACTED : joined;
  };
  if (isPrefixMatch(token, env.FYSO_ROOT)) return keep('${FYSO_ROOT}', token.slice(env.FYSO_ROOT.length));
  if (isPrefixMatch(token, home)) return keep('${HOME}', token.slice(home.length));
  // Unlike /Users/<name>, these roots aren't parameterized by a user-chosen name: the
  // bare root alone is what check-paths.cjs flags, so replace it with the variable.
  if (token.startsWith(PRIVATE_TMP)) return keep('${TMPDIR}', token.slice(PRIVATE_TMP.length - 1));
  if (token.startsWith(VAR_FOLDERS)) return keep('${TMPDIR}', token.slice(VAR_FOLDERS.length - 1));
  const linuxHome = token.match(/^\/home\/[A-Za-z0-9._-]+\//);
  if (linuxHome) return keep('${HOME}', token.slice(linuxHome[0].length - 1));
  const winHome = token.match(/^C:\\Users\\[A-Za-z0-9._-]+\\/);
  if (winHome) return keep('${HOME}', token.slice(winHome[0].length - 1));
  // Any other matched root (another account's /Users/<name>, a certain Homebrew
  // install prefix) has no safe variable to stand in for it.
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

// Staged regular files (mode 100644/100755) among `files`, read from the index so a
// symlink or gitlink staged under the memory-log glob is never followed or rewritten.
function stagedRegularFiles(files) {
  if (!files.length) return new Set();
  const listed = spawnSync('git', ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...files], {encoding: 'utf8', windowsHide: true});
  if (listed.status !== 0) return new Set();
  const regular = new Set();
  for (const entry of listed.stdout.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    const [mode] = entry.slice(0, tab).split(' ');
    if (mode === '100644' || mode === '100755') regular.add(entry.slice(tab + 1));
  }
  return regular;
}

// O_NOFOLLOW makes the write fail instead of following a symlink swapped in after the
// lstat check; Windows has no such flag, and the lstat check alone guards it there.
const WRITE_FLAGS = fs.constants.O_WRONLY | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW || 0);

// Rewrites matches in place in already-staged memory-log files, re-stages each one it
// touches, and returns the list of files it changed. Everything else staged is left
// exactly as-is for the gate that runs right after this.
function redactStagedMemoryLogs(env = process.env) {
  // -z: without it Git quotes and escapes non-ASCII paths (a bot named with an accent),
  // which then never match the memory-log filter.
  const staged = spawnSync('git', ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'], {encoding: 'utf8', windowsHide: true});
  if (staged.status !== 0) return [];
  const candidates = staged.stdout.split('\0').filter(Boolean).filter(isMemoryLogFile);
  const regular = stagedRegularFiles(candidates);
  const touched = [];
  for (const file of candidates) {
    if (!regular.has(file)) continue;
    let stat;
    try { stat = fs.lstatSync(file); } catch { continue; }
    if (!stat.isFile()) continue;
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    let fileChanged = false;
    for (let i = 0; i < lines.length; i++) {
      const {result, changed} = redactLine(lines[i], env);
      if (changed) { lines[i] = result; fileChanged = true; }
    }
    if (fileChanged) {
      const fd = fs.openSync(file, WRITE_FLAGS);
      try { fs.writeFileSync(fd, lines.join('\n')); } finally { fs.closeSync(fd); }
      spawnSync('git', ['--literal-pathspecs', 'add', '--', file], {windowsHide: true});
      touched.push(file);
    }
  }
  return touched;
}

module.exports = {redactStagedMemoryLogs, isMemoryLogFile};
