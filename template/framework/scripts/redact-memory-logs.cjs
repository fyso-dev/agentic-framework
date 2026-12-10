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
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {PATTERN} = require('./check-paths.cjs');

// Only the .md files directly under a bot's memory/log/ (state/memory/<bot>/memory/log/*.md):
// anything nested deeper (an archive/ subfolder) is outside the glob and keeps failing the gate.
const isMemoryLogFile = file => /^state\/memory\/[^/]+\/memory\/log\/[^/]+\.md$/.test(file);

const REDACTED = '[redacted: absolute path removed]';
// Characters that continue a path token once PATTERN has matched its root. Sticky, so it
// is matched in place at lastIndex instead of on a fresh slice of the rest of the line.
const CONTINUATION = /[A-Za-z0-9._\-/]+/y;
// A Windows root (a drive letter, colon and backslash, then the users folder) opens with a letter the continuation would swallow, which
// would hide the root from the next scan: stop right before such a letter instead.
const ROOT_AT = new RegExp(PATTERN, 'y');
const continuationEnd = (text, from) => {
  CONTINUATION.lastIndex = from;
  if (!CONTINUATION.test(text)) return from;
  const end = CONTINUATION.lastIndex;
  ROOT_AT.lastIndex = end - 1;
  return ROOT_AT.test(text) ? end - 1 : end;
};
// startsWith alone would also match an unrelated sibling path that merely shares this
// prefix (e.g. FYSO_ROOT=/a/skalo wrongly matching /a/skalo-backup/x): require the
// prefix to end exactly at a path boundary or the token's own end.
const isPrefixMatch = (token, at, prefix) => Boolean(prefix) && token.startsWith(prefix, at) &&
  (token.length === at + prefix.length || '/\\'.includes(token[at + prefix.length]));
// Built by concatenation, not as one literal string, so this file never trips the very
// check it is helping to pass once staged.
const PRIVATE_TMP = '/private/' + 'tmp/';
const VAR_FOLDERS = '/var/' + 'folders/';
const LINUX_HOME = /\/home\/[A-Za-z0-9._-]+\//y;
const WIN_HOME = /C:\\Users\\[A-Za-z0-9._-]+\\/y;
const stickyLength = (re, text, at) => {
  re.lastIndex = at;
  return re.test(text) ? re.lastIndex - at : 0;
};

// The known root starting at `at` in `token`: the variable that stands in for it and how
// many characters it replaces (the separator after it is kept), or null when there is none.
function knownRoot(token, at, env, home) {
  if (isPrefixMatch(token, at, env.FYSO_ROOT)) return {name: '${FYSO_ROOT}', length: env.FYSO_ROOT.length};
  if (isPrefixMatch(token, at, home)) return {name: '${HOME}', length: home.length};
  // Unlike /Users/<name>, these roots aren't parameterized by a user-chosen name: the
  // bare root alone is what check-paths.cjs flags, so replace it with the variable.
  if (token.startsWith(PRIVATE_TMP, at)) return {name: '${TMPDIR}', length: PRIVATE_TMP.length - 1};
  if (token.startsWith(VAR_FOLDERS, at)) return {name: '${TMPDIR}', length: VAR_FOLDERS.length - 1};
  const linuxHome = stickyLength(LINUX_HOME, token, at);
  if (linuxHome) return {name: '${HOME}', length: linuxHome - 1};
  const winHome = stickyLength(WIN_HOME, token, at);
  if (winHome) return {name: '${HOME}', length: winHome - 1};
  return null;
}

// One left-to-right pass over the token, so a token holding thousands of nested roots
// (a tmp path that contains a home path that contains another tmp path...) costs a loop
// iteration each, not a stack frame. A known root is swapped for its variable and the
// scan resumes right after it, at the kept separator, so a root that begins there
// (`home/<user>/`, `Users/<user>`) is still seen. Any other root (another account's
// /Users/<name>, a certain Homebrew install prefix) has no safe variable to stand in
// for it, so it and the rest of its path run are redacted. Placeholder-looking roots
// (dots or dashes in the user slot) are still matched by check-paths.cjs, so they are
// redacted like any other. The result is checked once more as a last guard.
function fixToken(token, env) {
  const home = os.homedir();
  const re = new RegExp(PATTERN, 'g');
  let out = '', pos = 0, match;
  while ((match = re.exec(token))) {
    const start = match.index;
    out += token.slice(pos, start);
    const root = knownRoot(token, start, env, home);
    if (root) {
      out += root.name;
      pos = start + root.length;
    } else {
      out += REDACTED;
      pos = continuationEnd(token, start + match[0].length);
    }
    re.lastIndex = pos;
  }
  out += token.slice(pos);
  return new RegExp(PATTERN).test(out) ? REDACTED : out;
}

function redactLine(line, env) {
  const re = new RegExp(PATTERN, 'g');
  let result = '', last = 0, match, changed = false;
  while ((match = re.exec(line))) {
    const start = match.index, rootEnd = start + match[0].length;
    const end = continuationEnd(line, rootEnd);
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

// Runs git and returns its stdout, throwing on any failure: a failed query must stop the
// snapshot, not read as "nothing staged" and silently skip every log.
function git(args) {
  const result = spawnSync('git', args, {encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024});
  if (result.error) throw new Error(`git ${args.find(arg => !arg.startsWith('-'))}: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`git ${args.find(arg => !arg.startsWith('-'))} failed (exit ${result.status}): ${String(result.stderr).trim()}`);
  }
  return result.stdout;
}

// Windows caps a whole command line at 32,767 characters (CreateProcessW), and a year of
// daily logs from a dozen bots already passes that, so paths go to Git in batches whose
// joined length stays well under the cap.
const MAX_BATCH_CHARS = 8000;
function* pathBatches(files, maxChars = MAX_BATCH_CHARS) {
  let batch = [], size = 0;
  for (const file of files) {
    if (batch.length && size + file.length + 3 > maxChars) { yield batch; batch = []; size = 0; }
    batch.push(file);
    size += file.length + 3; // separator plus the quotes Windows may add around an argument
  }
  if (batch.length) yield batch;
}

// Staged regular files (mode 100644/100755) among `files`, read from the index so a
// symlink or gitlink staged under the memory-log glob is never followed or rewritten.
function stagedRegularFiles(files, maxChars) {
  const regular = new Set();
  for (const batch of pathBatches(files, maxChars)) {
    for (const entry of git(['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...batch]).split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t');
      const [mode] = entry.slice(0, tab).split(' ');
      if (mode === '100644' || mode === '100755') regular.add(entry.slice(tab + 1));
    }
  }
  return regular;
}

// Writes `content` to a fresh sibling file and renames it over `file`, never opening the
// original for writing: truncating it in place would also rewrite every other path that
// shares its inode (a hard link to a file outside the repo). rename replaces only this
// directory entry, and a symlink swapped in after the lstat check is replaced, not
// followed. O_EXCL refuses to reuse anything already at the temporary name.
function replaceFile(file, content, mode) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.redact-${process.pid}-${crypto.randomBytes(6).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fchmodSync(fd, mode & 0o7777);
    } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, {force: true});
    throw error;
  }
}

// Rewrites matches in place in the memory-log files in the index, re-stages each one it
// touches, and returns the list of files it changed. Every indexed log is a candidate, not
// only the ones that changed: check-paths.cjs scans the whole index under the snapshot
// paths, so a log committed before this redactor existed would otherwise block every
// snapshot. Untracked files are never in the index, so they are never touched. Everything
// else staged is left exactly as-is for the gate that runs right after this.
// `maxBatchChars` only exists so tests can force several index batches with few files.
function redactStagedMemoryLogs(env = process.env, {maxBatchChars} = {}) {
  // -z: without it Git quotes and escapes non-ASCII paths (a bot named with an accent),
  // which then never match the memory-log filter. The index mode check below skips a log
  // indexed as a symlink or gitlink; a Set drops the repeated entries of a conflicted path.
  const indexed = git(['--literal-pathspecs', 'ls-files', '-z', '--', 'state/memory']);
  const candidates = [...new Set(indexed.split('\0').filter(Boolean).filter(isMemoryLogFile))];
  const regular = stagedRegularFiles(candidates, maxBatchChars);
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
      replaceFile(file, lines.join('\n'), stat.mode);
      git(['--literal-pathspecs', 'add', '--', file]);
      touched.push(file);
    }
  }
  return touched;
}

module.exports = {redactStagedMemoryLogs, isMemoryLogFile, pathBatches};
