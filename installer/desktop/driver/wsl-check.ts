// The app's WSL layer (src/environments/wsl.ts) and its Windows preflight against a real wsl.exe
// and distribution (.github/workflows/desktop.yml, Windows). Prints what it found as JSON.
//   FYSO_WSL_CHECK_DISTRIBUTION   the distribution to use (default: Ubuntu)
//   FYSO_WSL_CHECK_SCRIPT         the staged windows.ps1, to run the preflight too
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { missingPrerequisites, windowsHostFacts } from "../src/create/preflight.ts";
import { askSocketsInWsl, runningDistributions, runWsl, wslArgs } from "../src/environments/wsl.ts";

const distribution = process.env.FYSO_WSL_CHECK_DISTRIBUTION || "Ubuntu";
const kernel = await runWsl(wslArgs(distribution, null, ["uname", "-r"]), { timeoutMs: 120_000 });
const running = [...(await runningDistributions())];
const python = await runWsl(wslArgs(distribution, "/tmp", ["python3", "-c", "import sys, os; print(os.getcwd(), sys.stdin.read())"]), { input: "from stdin", timeoutMs: 60_000 });
const sockets = await askSocketsInWsl(distribution, ["/tmp/fyso-none-12000.sock"], "/processes", 2000);
const script = process.env.FYSO_WSL_CHECK_SCRIPT;
const facts = script ? await windowsHostFacts(script, distribution, "en")() : null;
// What windows.ps1 itself said, to tell its verdict apart from how it was run.
const ps1 = script
  ? await new Promise<Record<string, unknown>>((resolve) =>
      execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Mode", "Check", "-Distribution", distribution, "-Language", "en"], { timeout: 60_000 }, (error, stdout, stderr) =>
        resolve({ code: error ? (error as { code?: unknown }).code ?? "error" : 0, stdout: String(stdout).trim(), stderr: String(stderr).trim().slice(0, 600) }),
      ),
    )
  : null;
const whoami = await runWsl(wslArgs(distribution, null, ["id", "-un"]), { timeoutMs: 30_000 });
const result = {
  user: whoami.stdout.toString("utf8").trim(),
  windowsPs1: ps1,
  preflight: facts && { wsl: facts.wsl, tools: [...facts.tools], userNamespaces: facts.userNamespaces, missing: missingPrerequisites("win32", facts) },
  kernel: kernel.stdout.toString("utf8").trim(),
  wsl2: /wsl2/i.test(kernel.stdout.toString("utf8")),
  running,
  python: { code: python.code, out: python.stdout.toString("utf8").trim() },
  sockets,
};
console.log(JSON.stringify(result, null, 2));
assert.equal(kernel.code, 0, "the distribution ran uname");
assert.ok(running.includes(distribution.toLowerCase()), "the running list names the distribution");
assert.deepEqual(sockets, [{ kind: "absent" }]);
