// "Que lo arregle <engine>" (D109): after a create failed, the AI engine the person chose for
// that environment runs headless on the failure. It reads context.md (written here, never on the
// command line: Windows .cmd shims cap its length), diagnoses from the install log, fixes what it
// can inside the project folder and writes report.md. Publishing that report is the app's job
// (report.ts), never the agent's. This file builds the engine's command, turns its JSON stream
// into short lines for the window and runs it the way runInstall runs install.py.
// KEEP IN SYNC: template/framework/scripts/setup-fix.cjs ports these rules for the panel (D109).
import { spawn as nodeSpawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";
import type { Engine } from "./request.ts";
import { readLines, type InstallRun, type Spawn } from "./installer.ts";

export const REPORT_FILE = "report.md";
export const CONTEXT_FILE = "context.md";

/** Everything the agent is told, in English; `{{name}}` fields are filled by fixContext. */
export const FIX_CONTEXT_TEMPLATE = `# Fix a failed Fyso environment install

You are running headless, started by the Fyso desktop app after creating an environment failed.
Nobody answers questions: decide, act, and write the report.

## What failed

- Install log: \`{{log}}\`
- Failed step: {{failedStep}}
- Installer message: {{message}}
- Doctor checks that failed:
{{checks}}

## Environment

- OS / arch: {{os}}
- Fyso desktop app version: {{appVersion}}
- Framework source: {{source}} @ {{ref}}
- AI engine: {{engine}}
- Project folder: {{folder}}
- Run directory (write the report here): \`{{runDir}}\`

## What to do

1. Read the install log and find the root cause. Quote the lines that prove it.
2. {{fixScope}}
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

export type FixFacts = {
  readonly log: string;
  readonly failedStep: string | null;
  readonly resumeFrom?: string;
  readonly message: string | null;
  readonly checks: readonly string[];
  readonly os: string;
  readonly appVersion: string;
  readonly source: string;
  readonly ref: string;
  readonly engine: Engine;
  /** Null: the install created nothing; the agent only diagnoses and reports. */
  readonly folder: string | null;
  readonly runDir: string;
  readonly report: string;
};

/** context.md for one run. */
export function fixContext(f: FixFacts): string {
  const fields: Record<string, string> = {
    log: f.log,
    failedStep: f.failedStep ?? "(not reported)",
    message: f.message ?? "(none)",
    checks: f.checks.length ? f.checks.map((c) => `  - ${c}`).join("\n") : "  - (none)",
    os: f.os,
    appVersion: f.appVersion,
    source: f.source,
    ref: f.ref,
    engine: f.engine,
    folder: f.folder ? `\`${f.folder}\`` : "(none: the install stopped before creating it)",
    runDir: f.runDir,
    report: f.report,
    fixScope: f.folder && f.resumeFrom
      ? `The installer owns the saved work and will resume from ${f.resumeFrom} after the user retries. Fix only the cause of this failure in the project folder. Do not regenerate the project, change the project identity, run setup, start services, edit workflow records or replay the installation. Report what still needs to be retried.`
      : f.folder
      ? "Fix what you can inside the project folder only (your working directory): re-run the needed `mise` tasks there (for example `mise install`, `mise run up`, `mise run doctor`). Change nothing outside it except the report."
      : "There is no project folder: do not create one and change nothing on this computer. Only diagnose and report.",
  };
  return FIX_CONTEXT_TEMPLATE.replace(/\{\{(\w+)\}\}/g, (_, name: string) => fields[name] ?? "");
}

/** The prompt on the command line: short on purpose, the rest is in context.md. */
export function shortPrompt(context: string): string {
  return `Read the file ${context} and follow its instructions exactly. Write the report it asks for.`;
}

export const CLAUDE_ALLOWED_TOOLS = "Read,Grep,Glob,Edit,Write,Bash(mise:*),Bash(git status:*),Bash(git diff:*),Bash(git log:*),Bash(ls:*),Bash(cat:*)";
export const CLAUDE_DISALLOWED_TOOLS = "Bash(gh:*),Bash(curl:*),Bash(wget:*),WebFetch,WebSearch";

export type EngineCommand = { readonly command: string; readonly args: string[]; readonly cwd: string };

/**
 * The headless command per engine. `cwd` is the project folder, or the run directory when the
 * install created none; the run directory is added as writable when it is not the cwd.
 */
export function engineCommand(engine: Engine, executable: string, cwd: string, runDir: string, prompt: string): EngineCommand {
  const extra = cwd === runDir ? [] : ["--add-dir", runDir];
  switch (engine) {
    case "claude":
      return {
        command: executable,
        cwd,
        args: ["-p", prompt, "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits", ...extra, "--allowedTools", CLAUDE_ALLOWED_TOOLS, "--disallowedTools", CLAUDE_DISALLOWED_TOOLS],
      };
    case "codex":
      return { command: executable, cwd, args: ["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "-C", cwd, ...extra, prompt] };
    case "pi":
      return { command: executable, cwd, args: ["-p", "--mode", "json", "--no-session", prompt] };
  }
}

const MAX_LINE = 200;

function short(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > MAX_LINE ? `${one.slice(0, MAX_LINE - 1)}…` : one;
}

/** One argument worth showing for a tool call: its command, path or pattern. */
function toolSummary(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const i = input as Record<string, unknown>;
  for (const key of ["command", "file_path", "path", "pattern", "query", "url", "description"]) {
    if (typeof i[key] === "string") return i[key] as string;
  }
  return "";
}

const tool = (name: string, input: unknown) => short(`→ ${name}: ${toolSummary(input)}`.replace(/: $/, ""));

function texts(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  return content.filter((c) => c?.type === "text" && typeof c.text === "string" && c.text.trim()).map((c) => short(c.text));
}

/**
 * The lines one JSON record of an engine's stream shows: assistant text, and "→ tool: summary"
 * for tool calls. Null for a record that is not shown (it stays in the run's log file).
 */
export function formatLine(engine: Engine, line: string): string[] | null {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof record !== "object" || record === null) return null;
  const shown = (lines: string[]) => (lines.length ? lines : null);
  switch (engine) {
    case "claude": {
      if (record.type !== "assistant") return null;
      const content = (record.message as { content?: unknown } | undefined)?.content;
      if (!Array.isArray(content)) return null;
      return shown(content.flatMap((c) => (c?.type === "text" && typeof c.text === "string" && c.text.trim() ? [short(c.text)] : c?.type === "tool_use" ? [tool(String(c.name), c.input)] : [])));
    }
    case "codex": {
      const item = record.item as Record<string, unknown> | undefined;
      if (record.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") return shown(item.text.trim() ? [short(item.text)] : []);
      if (record.type === "item.started" && item?.type === "command_execution") return [tool("shell", { command: item.command })];
      if (record.type === "item.completed" && item?.type === "file_change" && Array.isArray(item.changes)) {
        return shown(item.changes.map((c: { path?: unknown; kind?: unknown }) => tool(`edit (${String(c.kind ?? "update")})`, { path: c.path })));
      }
      if (record.type === "item.started" && item?.type === "mcp_tool_call") return [tool(String(item.tool ?? "mcp"), item.arguments)];
      if ((record.type === "turn.failed" || record.type === "error") && (record.message || (record.error as { message?: unknown } | undefined)?.message)) {
        return [short(`✗ ${String(record.message ?? (record.error as { message: unknown }).message)}`)];
      }
      return null;
    }
    case "pi": {
      if (record.type === "tool_execution_start") return [tool(String(record.toolName), record.args)];
      const message = record.message as { role?: unknown; content?: unknown } | undefined;
      if (record.type === "message_end" && message?.role === "assistant") return shown(texts(message.content));
      return null;
    }
  }
}

/** Windows .cmd/.bat shims (npm's codex) run through cmd.exe, each argument quoted. */
export function spawnable(command: string, args: readonly string[], platform: NodeJS.Platform = process.platform): { command: string; args: string[]; verbatim: boolean } {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) return { command, args: [...args], verbatim: false };
  const quote = (a: string) => `"${a.replace(/"/g, '""')}"`;
  return { command: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${[command, ...args].map(quote).join(" ")}"`], verbatim: true };
}

export type FixRunOptions = {
  readonly engine: Engine;
  readonly command: EngineCommand;
  readonly env: NodeJS.ProcessEnv;
  /** Every line the engine prints goes here (0600), shown or not. */
  readonly log: string;
  readonly onLine: (line: string) => void;
  readonly spawn?: Spawn;
  readonly platform?: NodeJS.Platform;
};

/** Start the engine; its stream goes to the log, the readable part to onLine. Cancel kills it. */
export async function runFix(options: FixRunOptions): Promise<InstallRun> {
  await mkdir(dirname(options.log), { recursive: true, mode: 0o700 });
  const log = await open(options.log, "a", 0o600);
  const platform = options.platform ?? process.platform;
  const spawn = options.spawn ?? nodeSpawn;
  const s = spawnable(options.command.command, options.command.args, platform);
  let child: ChildProcess;
  try {
    child = spawn(s.command, s.args, {
      cwd: options.command.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      windowsVerbatimArguments: s.verbatim,
      // Its own process group, so cancel also stops the tools it started.
      detached: platform !== "win32",
    });
  } catch (error) {
    await log.close();
    throw error;
  }
  let written: Promise<unknown> = Promise.resolve();
  const line = (text: string) => {
    written = written.then(() => log.write(text + "\n"));
    // stderr and plain text are diagnostics: kept in the log, not shown.
    for (const shown of formatLine(options.engine, text) ?? []) options.onLine(shown);
  };
  readLines(child.stdout, line);
  readLines(child.stderr, (text) => (written = written.then(() => log.write(text + "\n"))));
  let finished = false;
  const exited = new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("close", (code) => resolve(code));
  }).then(async (code) => {
    finished = true;
    await written;
    await log.close();
    return code;
  });
  return {
    cancel: () => {
      if (finished || !child.pid) return;
      try {
        if (platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        else process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill();
      }
    },
    exited,
  };
}
