// The app's WSL layer (src/environments/wsl.ts) against a real wsl.exe and distribution, as far
// as a CI runner allows (.github/workflows/desktop.yml, Windows). Prints what it found as JSON.
//   FYSO_WSL_CHECK_DISTRIBUTION   the distribution to use (default: Ubuntu)
import assert from "node:assert/strict";
import { askSocketsInWsl, runningDistributions, runWsl, wslArgs } from "../src/environments/wsl.ts";

const distribution = process.env.FYSO_WSL_CHECK_DISTRIBUTION || "Ubuntu";
const kernel = await runWsl(wslArgs(distribution, null, ["uname", "-r"]), { timeoutMs: 120_000 });
const running = [...(await runningDistributions())];
const python = await runWsl(wslArgs(distribution, "/tmp", ["python3", "-c", "import sys, os; print(os.getcwd(), sys.stdin.read())"]), { input: "from stdin", timeoutMs: 60_000 });
const sockets = await askSocketsInWsl(distribution, ["/tmp/fyso-none-12000.sock"], "/processes", 2000);
const result = {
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
