// D109: the engine command per engine, its stream formatters and the agent's context file.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CLAUDE_ALLOWED_TOOLS, CLAUDE_DISALLOWED_TOOLS, engineCommand, fixContext, formatLine, shortPrompt, spawnable } from "../../src/create/fix.ts";

const prompt = shortPrompt("/data/fix/1/context.md");

test("the short prompt only points at context.md", () => {
  assert.equal(prompt, "Read the file /data/fix/1/context.md and follow its instructions exactly. Write the report it asks for.");
  assert.ok(prompt.length < 200, "short enough for a Windows .cmd shim");
});

test("claude runs headless in the project, with the run directory added and gh, curl and the web refused", () => {
  const c = engineCommand("claude", "/bin/claude", "/p/proj", "/data/fix/1", prompt);
  assert.equal(c.cwd, "/p/proj");
  assert.deepEqual(c.args, [
    "-p", prompt, "--output-format", "stream-json", "--verbose", "--permission-mode", "acceptEdits",
    "--add-dir", "/data/fix/1", "--allowedTools", CLAUDE_ALLOWED_TOOLS, "--disallowedTools", CLAUDE_DISALLOWED_TOOLS,
  ]);
  assert.equal(CLAUDE_ALLOWED_TOOLS, "Read,Grep,Glob,Edit,Write,Bash(mise:*),Bash(git status:*),Bash(git diff:*),Bash(git log:*),Bash(ls:*),Bash(cat:*)");
  assert.equal(CLAUDE_DISALLOWED_TOOLS, "Bash(gh:*),Bash(curl:*),Bash(wget:*),WebFetch,WebSearch");
  // Nothing created: it works in the run directory itself, nothing to add.
  assert.equal(engineCommand("claude", "claude", "/data/fix/1", "/data/fix/1", prompt).args.includes("--add-dir"), false);
});

test("codex exec in a workspace-write sandbox, pi in JSON mode without a session", () => {
  assert.deepEqual(engineCommand("codex", "codex", "/p/proj", "/data/fix/1", prompt), {
    command: "codex", cwd: "/p/proj",
    args: ["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "-C", "/p/proj", "--add-dir", "/data/fix/1", prompt],
  });
  assert.deepEqual(engineCommand("codex", "codex", "/r", "/r", prompt).args, ["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "-C", "/r", prompt]);
  assert.deepEqual(engineCommand("pi", "/x/pi", "/p/proj", "/data/fix/1", prompt), { command: "/x/pi", cwd: "/p/proj", args: ["-p", "--mode", "json", "--no-session", prompt] });
});

test("a Windows .cmd shim runs through cmd.exe with each argument quoted; an .exe as it is", () => {
  const s = spawnable("C:\\npm\\codex.cmd", ["exec", 'say "hi"'], "win32");
  assert.equal(s.verbatim, true);
  assert.deepEqual(s.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.equal(s.args[3], '""C:\\npm\\codex.cmd" "exec" "say ""hi""""');
  assert.deepEqual(spawnable("C:\\x\\claude.exe", ["-p"], "win32"), { command: "C:\\x\\claude.exe", args: ["-p"], verbatim: false });
  assert.deepEqual(spawnable("/usr/bin/codex.cmd", ["x"], "linux"), { command: "/usr/bin/codex.cmd", args: ["x"], verbatim: false });
});

test("claude's stream: assistant text and tool calls; the rest only in the log", () => {
  assert.deepEqual(formatLine("claude", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Looking  at\nthe log." }, { type: "tool_use", name: "Bash", input: { command: "mise run doctor" } }] } })), ["Looking at the log.", "→ Bash: mise run doctor"]);
  assert.deepEqual(formatLine("claude", JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/p/x.log" } }] } })), ["→ Read: /p/x.log"]);
  assert.equal(formatLine("claude", JSON.stringify({ type: "system", subtype: "init" })), null);
  assert.equal(formatLine("claude", JSON.stringify({ type: "user", message: { content: [{ type: "tool_result" }] } })), null);
  assert.equal(formatLine("claude", "not json"), null);
  const long = formatLine("claude", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(500) }] } }));
  assert.equal(long?.[0]?.length, 200);
});

test("codex's stream: agent messages, commands, file changes and errors", () => {
  assert.deepEqual(formatLine("codex", JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Done." } })), ["Done."]);
  assert.deepEqual(formatLine("codex", JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "bash -lc 'mise install'" } })), ["→ shell: bash -lc 'mise install'"]);
  assert.deepEqual(formatLine("codex", JSON.stringify({ type: "item.completed", item: { type: "file_change", changes: [{ path: "/p/mise.toml", kind: "update" }] } })), ["→ edit (update): /p/mise.toml"]);
  assert.deepEqual(formatLine("codex", JSON.stringify({ type: "turn.failed", error: { message: "quota" } })), ["✗ quota"]);
  assert.equal(formatLine("codex", JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "x", aggregated_output: "..." } })), null);
  assert.equal(formatLine("codex", JSON.stringify({ type: "thread.started" })), null);
});

test("pi's stream: final assistant messages and tool executions", () => {
  assert.deepEqual(formatLine("pi", JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "thinking", thinking: "hm" }, { type: "text", text: "Fixed." }] } })), ["Fixed."]);
  assert.deepEqual(formatLine("pi", JSON.stringify({ type: "tool_execution_start", toolName: "bash", args: { command: "ls" } })), ["→ bash: ls"]);
  assert.equal(formatLine("pi", JSON.stringify({ type: "message_end", message: { role: "user", content: "x" } })), null);
  assert.equal(formatLine("pi", JSON.stringify({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "F" } })), null);
});

test("context.md carries the facts and the rules; without a folder the agent only reports", () => {
  const facts = {
    log: "/d/logs/create.log", failedStep: "tool_node", message: "Installation command failed", checks: ["claude is not signed in"],
    os: "darwin arm64", appVersion: "0.1.20", source: "gh:fyso-dev/agentic-framework", ref: "main", engine: "claude" as const,
    folder: "/p/proj", runDir: "/d/fix/1", report: "/d/fix/1/report.md",
  };
  const text = fixContext(facts);
  for (const part of ["/d/logs/create.log", "tool_node", "Installation command failed", "  - claude is not signed in", "darwin arm64", "0.1.20", "gh:fyso-dev/agentic-framework @ main", "`/p/proj`", "/d/fix/1/report.md", "framework/", ".data/local/credentials.env", "## Log excerpt", "re-run the needed `mise` tasks"]) {
    assert.ok(text.includes(part), part);
  }
  assert.equal(/\{\{\w+\}\}/.test(text), false, "every field filled");
  const resumable = fixContext({ ...facts, resumeFrom: "setup" });
  assert.match(resumable, /resume from setup/);
  assert.match(resumable, /Do not regenerate the project/);
  assert.doesNotMatch(resumable, /re-run the needed/);
  const none = fixContext({ ...facts, folder: null, failedStep: null, message: null, checks: [] });
  assert.ok(none.includes("Only diagnose and report"));
  assert.ok(none.includes("(not reported)") && none.includes("  - (none)"));
});
