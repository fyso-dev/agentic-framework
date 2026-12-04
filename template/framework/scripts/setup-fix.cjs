// "Que lo arregle <engine>" on a failed Setup step (D109): the project's AI engine runs headless
// on the failure inside this project, the panel shows its stream and can stop it, and the agent
// writes report.md. This script redacts the report before the panel shows it, and publishes it as
// a GitHub issue only when the person clicks (a separate workflow run).
//
// KEEP IN SYNC: the prompt rules, engine arguments, stream formatting and redaction below are a
// port of installer/desktop/src/create/fix.ts and report.ts (the desktop app's copy, which the
// template cannot import). A change to the rules in one copy must be made in the other.
//
//   node framework/scripts/setup-fix.cjs run       STEP, ENGINE, CONTEXT_B64, DAG_RUN_ID (fyso-setup-fix)
//   node framework/scripts/setup-fix.cjs report    DAG_RUN_ID: prints the redacted report as JSON
//   node framework/scripts/setup-fix.cjs publish   RUN: gh issue create; prints the result as JSON
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');

const REPORT_FILE = 'report.md';
const CONTEXT_FILE = 'context.md';
const ENGINES = ['claude', 'codex', 'pi'];
const STEP = /^(engines|bots|dagu|git|ext:[a-z][a-z0-9-]{1,30})$/;
const RUN_ID = /^[A-Za-z0-9_-]{1,80}$/;
/** Logs each step's agent should read first (paths under the project). */
const STEP_LOGS = {
  engines: ['.data/logs/omb.log'],
  bots: ['.data/logs/omb.log'],
  dagu: ['.data/logs/dagu.log', '.data/logs/omb.log'],
  git: ['.data/logs/dagu.log'],
  ext: ['.data/logs/dagu.log', '.data/logs/omb.log'],
};
const LOG_TAIL = 40;

/** Everything the agent is told, in English; `{{name}}` fields are filled by fixContext. */
const FIX_CONTEXT_TEMPLATE = `# Fix a failed Fyso setup step

You are running headless, started from the project's panel (Puesta a punto) after a setup step
failed. Nobody answers questions: decide, act, and write the report.

## What failed

- Step: {{step}} — {{title}}
- What the panel shows: {{detail}}
- Check output (the panel's last verification):

\`\`\`json
{{check}}
\`\`\`

## Logs

Read these first; Dagu keeps each workflow run's logs under \`.data/dagu/\`.

{{logs}}

## Environment

- OS / arch: {{os}}
- Framework source: {{source}} @ {{ref}}
- AI engine: {{engine}}
- Project folder (your working directory): \`{{folder}}\`
- Run directory (write the report here): \`{{runDir}}\`

## What to do

1. Read the logs and find the root cause. Quote the lines that prove it.
2. Fix what you can inside the project folder only: re-run the needed \`mise\` tasks there (for
   example \`mise install\`, \`mise run doctor\`, \`mise run bots:apply\`). Change nothing outside it
   except the report. Do not stop or restart the stack (\`mise run down\`, \`up\`, \`restart\`): this
   run lives inside it. If a restart is needed, say so in the report.
3. \`framework/\` is template-owned (Copier replaces it on update): never edit it. A bug in the
   framework goes in the report as a proposed patch (a unified diff), not applied.
4. Never read, print or copy \`.data/local/credentials.env\`, decrypted secrets
   (\`secrets.enc.yaml\` through sops), age keys or tokens. Do not run \`sops -d\`.
5. Never publish, push or call the network for GitHub: no \`gh\`, no \`git push\`, no \`curl\` or
   \`wget\` to github.com. The person decides whether to publish the report.
6. At the end, write \`{{report}}\` in English with exactly this structure:

\`\`\`markdown
# <one-line title of the bug>

## Summary
## Environment
## Steps to reproduce
## Cause
## Fix
(what you changed locally, and/or the proposed framework patch as a diff)
## Log excerpt
(at most 60 lines, the relevant ones)
\`\`\`

The report is the result: write it even when you could not fix anything.
`;

/** context.md for one run. */
function fixContext(f) {
  const fields = {
    step: f.step,
    title: f.title || '(none)',
    detail: f.detail || '(none)',
    check: f.check || '{}',
    logs: f.logs.length ? f.logs.map(l => `### \`${l.path}\`\n\n${l.tail ? `Last lines:\n\n\`\`\`\n${l.tail}\n\`\`\`` : '(missing or empty)'}`).join('\n\n') : '(none)',
    os: f.os,
    source: f.source,
    ref: f.ref,
    engine: f.engine,
    folder: f.folder,
    runDir: f.runDir,
    report: f.report,
  };
  return FIX_CONTEXT_TEMPLATE.replace(/\{\{(\w+)\}\}/g, (_, name) => fields[name] ?? '');
}

/** The prompt on the command line: short on purpose, the rest is in context.md. */
function shortPrompt(context) {
  return `Read the file ${context} and follow its instructions exactly. Write the report it asks for.`;
}

const CLAUDE_ALLOWED_TOOLS = 'Read,Grep,Glob,Edit,Write,Bash(mise:*),Bash(git status:*),Bash(git diff:*),Bash(git log:*),Bash(ls:*),Bash(cat:*)';
const CLAUDE_DISALLOWED_TOOLS = 'Bash(gh:*),Bash(curl:*),Bash(wget:*),WebFetch,WebSearch';

/** The headless command per engine; the run directory is added as writable when it is not the cwd. */
function engineCommand(engine, executable, cwd, runDir, prompt) {
  const extra = cwd === runDir ? [] : ['--add-dir', runDir];
  switch (engine) {
    case 'claude':
      return {command: executable, cwd, args: ['-p', prompt, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', ...extra, '--allowedTools', CLAUDE_ALLOWED_TOOLS, '--disallowedTools', CLAUDE_DISALLOWED_TOOLS]};
    case 'codex':
      return {command: executable, cwd, args: ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check', '-C', cwd, ...extra, prompt]};
    case 'pi':
      return {command: executable, cwd, args: ['-p', '--mode', 'json', '--no-session', prompt]};
    default:
      throw new Error(`unknown engine: ${engine}`);
  }
}

const MAX_LINE = 200;
function short(text) {
  const one = text.replace(/\s+/g, ' ').trim();
  return one.length > MAX_LINE ? `${one.slice(0, MAX_LINE - 1)}…` : one;
}
function toolSummary(input) {
  if (typeof input !== 'object' || input === null) return '';
  for (const key of ['command', 'file_path', 'path', 'pattern', 'query', 'url', 'description']) if (typeof input[key] === 'string') return input[key];
  return '';
}
const tool = (name, input) => short(`→ ${name}: ${toolSummary(input)}`.replace(/: $/, ''));
function texts(content) {
  if (!Array.isArray(content)) return [];
  return content.filter(c => c?.type === 'text' && typeof c.text === 'string' && c.text.trim()).map(c => short(c.text));
}

/** The lines one JSON record of an engine's stream shows; null for a record that is not shown. */
function formatLine(engine, line) {
  let record;
  try { record = JSON.parse(line); } catch { return null; }
  if (typeof record !== 'object' || record === null) return null;
  const shown = lines => (lines.length ? lines : null);
  switch (engine) {
    case 'claude': {
      if (record.type !== 'assistant') return null;
      const content = record.message?.content;
      if (!Array.isArray(content)) return null;
      return shown(content.flatMap(c => (c?.type === 'text' && typeof c.text === 'string' && c.text.trim() ? [short(c.text)] : c?.type === 'tool_use' ? [tool(String(c.name), c.input)] : [])));
    }
    case 'codex': {
      const item = record.item;
      if (record.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') return shown(item.text.trim() ? [short(item.text)] : []);
      if (record.type === 'item.started' && item?.type === 'command_execution') return [tool('shell', {command: item.command})];
      if (record.type === 'item.completed' && item?.type === 'file_change' && Array.isArray(item.changes)) return shown(item.changes.map(c => tool(`edit (${String(c.kind ?? 'update')})`, {path: c.path})));
      if (record.type === 'item.started' && item?.type === 'mcp_tool_call') return [tool(String(item.tool ?? 'mcp'), item.arguments)];
      if ((record.type === 'turn.failed' || record.type === 'error') && (record.message || record.error?.message)) return [short(`✗ ${String(record.message ?? record.error.message)}`)];
      return null;
    }
    case 'pi': {
      if (record.type === 'tool_execution_start') return [tool(String(record.toolName), record.args)];
      if (record.type === 'message_end' && record.message?.role === 'assistant') return shown(texts(record.message.content));
      return null;
    }
    default:
      return null;
  }
}

/** Windows .cmd/.bat shims (npm's codex) run through cmd.exe, each argument quoted. */
function spawnable(command, args, platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(command)) return {command, args: [...args], verbatim: false};
  const quote = a => `"${a.replace(/"/g, '""')}"`;
  return {command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[command, ...args].map(quote).join(' ')}"`], verbatim: true};
}

// ---- Redaction and publishing (report.ts) ----

const ISSUE_REPO = 'fyso-dev/agentic-framework';
// The desktop copy labels its issues `installer`; these come from a running project.
const ISSUE_LABEL = 'setup';
const MAX_ISSUE_URL = 6000;
const TRUNCATED_NOTE = '\n\n---\n_Truncated to fit a URL. The full report was copied by the reporter and can be pasted here._\n';
const REDACTED = '[redacted]';
const TOKEN_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];
const ASSIGNED = /([=:][ \t]*["']?)(?!\/)([A-Za-z0-9+/_-]{32,}={0,2})/g;
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text with secrets, tokens, the home folder and the user name taken out. */
function redact(text, facts) {
  let out = text;
  for (const secret of [...facts.secrets].filter(s => s.length >= 6).sort((a, b) => b.length - a.length)) out = out.split(secret).join(REDACTED);
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, REDACTED);
  out = out.replace(/\bBearer[ \t]+[A-Za-z0-9._~+/=-]{8,}/g, `Bearer ${REDACTED}`);
  out = out.replace(ASSIGNED, (all, prefix, value) => (/[0-9]/.test(value) && /[A-Za-z]/.test(value) ? `${prefix}${REDACTED}` : all));
  const homes = [facts.home, facts.home.replace(/\\/g, '/')].filter((h, i, all) => h.length > 1 && all.indexOf(h) === i);
  for (const home of homes.sort((a, b) => b.length - a.length)) out = out.split(home).join('~');
  if (facts.user.length >= 3) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(facts.user)}(?![A-Za-z0-9])`, 'gi'), '[user]');
  return out;
}

/** Environment values that are secrets: by name, the tokens and keys an engine or gh may hold. */
function secretValues(env) {
  return Object.entries(env)
    .filter(([name, value]) => value && /TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|AUTH|CREDENTIAL/i.test(name))
    .map(([, value]) => value)
    .filter(value => value.length >= 8);
}

/** The report's title (its first `# ` line) and its body (the rest). Null when empty. */
function splitReport(report) {
  const text = report.replace(/^﻿/, '').trim();
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex(l => l.trim() !== '');
  const heading = /^#\s+(.+?)\s*#*\s*$/.exec(lines[first] ?? '');
  if (!heading) return {title: 'Setup step failed', body: text};
  return {title: heading[1].slice(0, 200), body: lines.slice(first + 1).join('\n').trim()};
}

/** GitHub's "new issue" page with the report filled in, the body trimmed to fit a safe URL. */
function newIssueUrl(title, body, max = MAX_ISSUE_URL) {
  const base = `https://github.com/${ISSUE_REPO}/issues/new?title=${encodeURIComponent(title)}&body=`;
  let url = base + encodeURIComponent(body);
  if (url.length <= max) return {url, truncated: false};
  const room = max - base.length - encodeURIComponent(TRUNCATED_NOTE).length;
  let keep = Math.min(body.length, room);
  while (keep > 0 && encodeURIComponent(body.slice(0, keep)).length > room) keep = Math.floor(keep * 0.9);
  url = base + encodeURIComponent(body.slice(0, keep) + TRUNCATED_NOTE);
  return {url, truncated: true};
}

/** Whether gh can publish: found and signed in to github.com. */
function ghStatus(exec, gh) {
  if (!gh) return {publishable: false, reason: 'no-gh'};
  return exec(gh, ['auth', 'status', '--hostname', 'github.com']).code === 0 ? {publishable: true, reason: null} : {publishable: false, reason: 'unauthenticated'};
}

/** `gh issue create` with the label, and again without it when the label is refused. */
function publishIssue(exec, gh, title, bodyFile) {
  const args = ['issue', 'create', '--repo', ISSUE_REPO, '--title', title, '--body-file', bodyFile];
  let result = exec(gh, [...args, '--label', ISSUE_LABEL]);
  if (result.code !== 0 && /label/i.test(result.stderr + result.stdout)) result = exec(gh, args);
  const url = /https:\/\/github\.com\/[^\s]+\/issues\/\d+/.exec(result.stdout)?.[0];
  if (result.code === 0 && url) return {kind: 'published', url};
  return {kind: 'failed', message: (result.stderr || result.stdout).trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 300)};
}

// ---- Glue for the workflows ----

function fail(message) {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

function runDirOf(env, id) {
  if (!RUN_ID.test(id || '')) fail('invalid run id');
  return path.join(env.FYSO_DATA, 'setup-fix', id);
}

function redactFacts(env) {
  let user = '';
  try { user = os.userInfo().username; } catch {}
  return {home: os.homedir(), user, secrets: secretValues(env)};
}

function tail(file, lines = LOG_TAIL) {
  try {
    const stat = fs.statSync(file);
    const fd = fs.openSync(file, 'r');
    try {
      const size = Math.min(stat.size, 64 * 1024);
      const buffer = Buffer.alloc(size);
      fs.readSync(fd, buffer, 0, size, stat.size - size);
      return buffer.toString('utf8').split(/\r?\n/).filter(Boolean).slice(-lines).join('\n');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

function frameworkSource(root) {
  try {
    const answers = fs.readFileSync(path.join(root, '.copier-answers.yml'), 'utf8');
    const field = name => new RegExp(`^${name}:\\s*['"]?([^'"\\n]+)`, 'm').exec(answers)?.[1]?.trim() || '(unknown)';
    return {source: field('_src_path'), ref: field('_commit')};
  } catch { return {source: '(unknown)', ref: '(unknown)'}; }
}

/** Write context.md, run the engine, stream its readable lines to stdout. Stop (SIGTERM) stops the engine too. */
function run(env) {
  const step = env.STEP || '', engine = env.ENGINE || '';
  if (!STEP.test(step)) fail(`invalid STEP: ${step}`);
  if (!ENGINES.includes(engine)) fail(`ENGINE must be one of ${ENGINES.join(', ')}`);
  let facts;
  try { facts = JSON.parse(Buffer.from(env.CONTEXT_B64 || '', 'base64').toString('utf8') || '{}'); } catch { fail('CONTEXT_B64 is not base64 JSON'); }
  const root = env.FYSO_ROOT;
  const runDir = runDirOf(env, env.DAG_RUN_ID);
  fs.mkdirSync(runDir, {recursive: true, mode: 0o700});
  const report = path.join(runDir, REPORT_FILE);
  const contextFile = path.join(runDir, CONTEXT_FILE);
  const logs = (STEP_LOGS[step.split(':')[0]] || []).map(rel => ({path: rel, tail: tail(path.join(root, rel))}));
  const {source, ref} = frameworkSource(root);
  fs.writeFileSync(contextFile, fixContext({
    step, title: String(facts.title || ''), detail: String(facts.detail || ''), check: String(facts.check || ''),
    logs, os: `${process.platform} ${process.arch}`, source, ref, engine, folder: root, runDir, report,
  }), {mode: 0o600});
  let executable;
  try { executable = require('./which.cjs').which(engine, env); } catch {
    // Windows' npm shims are .cmd files, which which.cjs does not look for.
    const found = process.platform === 'win32' ? spawnSync('where.exe', [`${engine}.cmd`], {encoding: 'utf8', windowsHide: true}).stdout?.split(/\r?\n/)[0]?.trim() : '';
    if (!found) fail(`${engine} was not found on PATH`);
    executable = found;
  }
  const command = engineCommand(engine, executable, root, runDir, shortPrompt(contextFile));
  const s = spawnable(command.command, command.args);
  const log = fs.openSync(path.join(runDir, 'agent.log'), 'a', 0o600);
  const child = spawn(s.command, s.args, {
    cwd: command.cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: s.verbatim,
    // Its own process group, so a stop also ends the tools it started.
    detached: process.platform !== 'win32',
  });
  const lines = (stream, show) => {
    let rest = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      const parts = (rest + chunk).split(/\r?\n/);
      rest = parts.pop();
      for (const line of parts) {
        fs.writeSync(log, line + '\n');
        if (show) for (const shown of formatLine(engine, line) ?? []) process.stdout.write(shown + '\n');
      }
    });
    stream.on('end', () => { if (rest) fs.writeSync(log, rest + '\n'); });
  };
  lines(child.stdout, true);
  lines(child.stderr, false);
  const stop = () => {
    try {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {windowsHide: true});
      else process.kill(-child.pid, 'SIGTERM');
    } catch { child.kill(); }
    process.exit(143);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  child.on('error', error => fail(`${engine} could not be run: ${error.message}`));
  child.on('close', code => {
    fs.closeSync(log);
    process.exit(code ?? 1);
  });
}

const exec = (command, args) => {
  const r = spawnSync(command, args, {encoding: 'utf8', windowsHide: true, timeout: 120_000, env: require('./github-auth.cjs').gitEnv(process.env)});
  return {code: r.error ? -1 : r.status ?? -1, stdout: r.stdout || '', stderr: r.error ? r.error.message : r.stderr || ''};
};
const findGh = env => { try { return require('./which.cjs').which('gh', env); } catch { return null; } };

/** The redacted report, whether gh can publish it, and GitHub's new-issue page as the fallback. */
function reportOf(env, id) {
  const file = path.join(runDirOf(env, id), REPORT_FILE);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const parts = splitReport(redact(text, redactFacts(env)));
  if (!parts) return {report: null};
  return {report: parts, ...newIssueUrl(parts.title, parts.body), ...ghStatus(exec, findGh(env))};
}

function publish(env) {
  const id = env.RUN || '';
  const dir = runDirOf(env, id);
  const found = reportOf(env, id);
  if (!found.report) fail('this run has no report');
  const gh = findGh(env);
  if (!gh) return {kind: 'failed', message: 'gh was not found', url: found.url};
  const bodyFile = path.join(dir, 'issue-body.md');
  fs.writeFileSync(bodyFile, found.report.body, {mode: 0o600});
  const result = publishIssue(exec, gh, found.report.title, bodyFile);
  return result.kind === 'published' ? result : {...result, url: found.url};
}

module.exports = {
  FIX_CONTEXT_TEMPLATE, CLAUDE_ALLOWED_TOOLS, CLAUDE_DISALLOWED_TOOLS, ISSUE_REPO, ISSUE_LABEL, MAX_ISSUE_URL, STEP,
  fixContext, shortPrompt, engineCommand, formatLine, spawnable, redact, secretValues, splitReport, newIssueUrl, ghStatus, publishIssue,
};

if (require.main === module) {
  const env = process.env;
  for (const name of ['FYSO_ROOT', 'FYSO_DATA']) if (!env[name]) fail(`${name} is not set. Run this through mise or Dagu.`);
  const op = process.argv[2];
  if (op === 'run') run(env);
  else if (op === 'report') console.log(JSON.stringify(reportOf(env, env.DAG_RUN_ID)));
  else if (op === 'publish') console.log(JSON.stringify(publish(env)));
  else fail('usage: setup-fix.cjs run|report|publish');
}
