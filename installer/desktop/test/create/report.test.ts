// D109: what the app takes out of the agent's report, and how it is published.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ISSUE_LABEL, ISSUE_REPO, MAX_ISSUE_URL, ghStatus, newIssueUrl, publishIssue, redact, secretValues, splitReport, type Exec } from "../../src/create/report.ts";

const facts = { home: "/srv/ana", user: "ana", secrets: ["s3cret-token-value"] };

test("the home folder becomes ~ and the user name is removed", () => {
  assert.equal(redact("log at /srv/ana/.local/state/fyso/create.log", facts), "log at ~/.local/state/fyso/create.log");
  assert.equal(redact("owner ana, host ana-mac, banana stays", facts), "owner [user], host [user]-mac, banana stays");
  assert.equal(redact("D:\\people\\ana\\Fyso and D:/people/ana/Fyso", { home: "D:\\people\\ana", user: "ana", secrets: [] }), "~\\Fyso and ~/Fyso");
  assert.equal(redact("ab is short", { home: "/h", user: "ab", secrets: [] }), "ab is short", "a too short user name is left");
});

test("tokens and keys become [redacted]", () => {
  const cases: [string, string][] = [
    [`CLAUDE_CODE_OAUTH_TOKEN is sk-ant-oat01-${"a".repeat(60)}`, "CLAUDE_CODE_OAUTH_TOKEN is [redacted]"],
    [`gh token ghp_${"A1".repeat(18)} here`, "gh token [redacted] here"],
    [`github_pat_${"1aB_".repeat(10)}`, "[redacted]"],
    ["Authorization: Bearer abc.DEF-123_456", "Authorization: Bearer [redacted]"],
    [`AGE-SECRET-KEY-1${"QWERTY1234".repeat(6)}`, "[redacted]"],
    [`KEY=${"0123456789abcdef".repeat(3)}`, "KEY=[redacted]"],
    [`"secret": "${"Zm9vYmFy".repeat(5)}=="`, `"secret": "[redacted]"`],
    ["the value s3cret-token-value leaked", "the value [redacted] leaked"],
  ];
  for (const [input, expected] of cases) assert.equal(redact(input, facts), expected, input);
});

test("paths, words and short values after : or = are left alone", () => {
  for (const text of ["log: /srv/tmp/abcdefghijklmnopqrstuvwxyz0123456789/x.log", "phase: workflow", "port=8600", "step: tool_node_installation_of_everything_and_more", "version: 2026.12.2"]) {
    assert.equal(redact(text, { home: "/nowhere", user: "nobody-here", secrets: [] }), text, text);
  }
});

test("secret values come from the environment by name", () => {
  const values = secretValues({ PATH: "/usr/bin", CLAUDE_CODE_OAUTH_TOKEN: "tok-123456789", GH_TOKEN: "ghtok-12345", OPENAI_API_KEY: "key-12345678", SHORT_TOKEN: "x", HOME: "/srv/ana" });
  assert.deepEqual(values.sort(), ["ghtok-12345", "key-12345678", "tok-123456789"]);
});

test("the report's first heading is the title; an empty report is none", () => {
  assert.deepEqual(splitReport("\n# Node did not install  \n\n## Summary\nx\n"), { title: "Node did not install", body: "## Summary\nx" });
  assert.deepEqual(splitReport("## Summary only"), { title: "Environment creation failed", body: "## Summary only" });
  assert.equal(splitReport("  \n\n"), null);
});

test("the new-issue URL keeps a long body under the safe length, with a note", () => {
  const short = newIssueUrl("T", "body");
  assert.equal(short.truncated, false);
  assert.equal(short.url, `https://github.com/${ISSUE_REPO}/issues/new?title=T&body=body`);
  const long = newIssueUrl("Long one", "línea ñ\n".repeat(2000));
  assert.equal(long.truncated, true);
  assert.ok(long.url.length <= MAX_ISSUE_URL, String(long.url.length));
  assert.ok(decodeURIComponent(long.url).includes("Truncated to fit a URL"));
});

function recorder(answers: Record<string, { code: number; stdout?: string; stderr?: string }>): { exec: Exec; calls: string[][] } {
  const calls: string[][] = [];
  const exec: Exec = async (command, args) => {
    calls.push([command, ...args]);
    const key = Object.keys(answers).find((k) => args.join(" ").startsWith(k));
    const a = key ? answers[key]! : { code: 1 };
    return { code: a.code, stdout: a.stdout ?? "", stderr: a.stderr ?? "" };
  };
  return { exec, calls };
}

test("publish choice: gh signed in publishes; no gh or signed out falls back to the browser", async () => {
  const ok = recorder({ "auth status": { code: 0 } });
  assert.deepEqual(await ghStatus(ok.exec, "/bin/gh"), { publishable: true, reason: null });
  assert.deepEqual(ok.calls, [["/bin/gh", "auth", "status", "--hostname", "github.com"]]);
  const none = recorder({});
  assert.deepEqual(await ghStatus(none.exec, null), { publishable: false, reason: "no-gh" });
  assert.deepEqual(none.calls, [], "no gh, nothing run");
  const out = recorder({ "auth status": { code: 1, stderr: "You are not logged into any GitHub hosts." } });
  assert.deepEqual(await ghStatus(out.exec, "/bin/gh"), { publishable: false, reason: "unauthenticated" });
});

test("gh issue create with the installer label, again without it when the label does not exist", async () => {
  const url = `https://github.com/${ISSUE_REPO}/issues/12`;
  const labelled = recorder({ "issue create": { code: 0, stdout: `\nCreating issue in ${ISSUE_REPO}\n\n${url}\n` } });
  assert.deepEqual(await publishIssue(labelled.exec, "gh", "Title", "/r/body.md"), { kind: "published", url });
  assert.deepEqual(labelled.calls, [["gh", "issue", "create", "--repo", ISSUE_REPO, "--title", "Title", "--body-file", "/r/body.md", "--label", ISSUE_LABEL]]);

  const calls: string[][] = [];
  const noLabel: Exec = async (command, args) => {
    calls.push([command, ...args]);
    return args.includes("--label") ? { code: 1, stdout: "", stderr: "could not add label: 'installer' not found" } : { code: 0, stdout: url, stderr: "" };
  };
  assert.deepEqual(await publishIssue(noLabel, "gh", "Title", "/r/body.md"), { kind: "published", url });
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.includes("--label"), false);

  const refused = recorder({ "issue create": { code: 1, stderr: "HTTP 403: forbidden" } });
  assert.deepEqual(await publishIssue(refused.exec, "gh", "Title", "/r/body.md"), { kind: "failed", message: "HTTP 403: forbidden" });
  assert.equal(refused.calls.length, 1, "no retry for another error");
});
