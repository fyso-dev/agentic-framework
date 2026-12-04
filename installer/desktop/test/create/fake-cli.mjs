// Stands in for an engine CLI (claude, codex, pi) or gh in the D109 tests and the workbench.
// Usage: node fake-cli.mjs <role> <the real command's arguments...>
// FAKE_CLI_RECORD: a folder where each call appends {role, args, cwd} to calls.jsonl.
// FAKE_CLI_REPORT: "none" writes no report; anything else (or unset) writes one.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const [role, ...args] = process.argv.slice(2);
const record = process.env.FAKE_CLI_RECORD;
if (record) {
  mkdirSync(record, { recursive: true });
  appendFileSync(join(record, "calls.jsonl"), JSON.stringify({ role, args, cwd: process.cwd() }) + "\n");
}
/** @param {unknown} value */
const out = (value) => process.stdout.write(JSON.stringify(value) + "\n");

if (args[0] === "auth" && args[1] === "status") process.exit(Number(process.env.FAKE_CLI_AUTH_EXIT ?? 0));

if (role === "gh") {
  if (args[0] === "issue" && args[1] === "create") {
    if (process.env.FAKE_GH_NO_LABEL === "1" && args.includes("--label")) {
      process.stderr.write("could not add label: 'installer' not found\n");
      process.exit(1);
    }
    process.stdout.write("https://github.com/fyso-dev/agentic-framework/issues/4242\n");
    process.exit(0);
  }
  process.exit(1);
}

// The engine: find context.md in the short prompt, stream a few records, write report.md beside it.
const prompt = args.find((a) => a.startsWith("Read the file ")) ?? "";
const context = /^Read the file (.+?) and follow/.exec(prompt)?.[1];
if (!context) {
  process.stderr.write("no context in the prompt\n");
  process.exit(2);
}
const report = join(dirname(context), "report.md");
const token = `sk-ant-oat01-${"Z".repeat(40)}`;
if (role === "claude") {
  out({ type: "system", subtype: "init", cwd: process.cwd() });
  out({ type: "assistant", message: { content: [{ type: "text", text: "Reading the install log." }] } });
  out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: context } }] } });
  out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "mise run doctor" } }] } });
  out({ type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } });
} else if (role === "codex") {
  out({ type: "thread.started", thread_id: "t" });
  out({ type: "item.completed", item: { id: "1", type: "agent_message", text: "Reading the install log." } });
  out({ type: "item.started", item: { id: "2", type: "command_execution", command: "mise run doctor" } });
} else {
  out({ type: "session", version: 3, id: "s", cwd: process.cwd() });
  out({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Reading the install log." }] } });
  out({ type: "tool_execution_start", toolCallId: "c", toolName: "bash", args: { command: "mise run doctor" } });
}
process.stderr.write("some diagnostics on stderr\n");
if (process.env.FAKE_CLI_REPORT !== "none") {
  writeFileSync(report, [
    "# mise could not install node on a fresh machine",
    "",
    "## Summary",
    `The install stopped at tool_node. Log in ${join(homedir(), "fyso", "create.log")}.`,
    `Token seen: ${token}`,
    "## Environment",
    "## Steps to reproduce",
    "## Cause",
    "## Fix",
    "## Log excerpt",
    "",
  ].join("\n"));
}
if (role === "claude") out({ type: "result", subtype: "success", result: "Report written." });
