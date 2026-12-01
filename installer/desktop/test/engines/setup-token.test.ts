import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DARWIN_PIPE, readOutput, setupTokenCommand, spawnSetupToken, stripTerminal, validToken } from "../../src/engines/setup-token.ts";

const TOKEN = `sk-ant-oat01-${"Ab9_-".repeat(20)}`;

test("script(1) runs the CLI in a wide terminal; its path is an environment variable, never inside the line", () => {
  const linux = setupTokenCommand("linux", "/opt/tools/bin/claude", { PATH: "/usr/bin", CLAUDE_CODE_OAUTH_TOKEN: "mine", SHELL: "/usr/bin/fish" });
  assert.equal(linux.command, "script");
  assert.deepEqual(linux.args.slice(0, 3), ["-q", "-e", "-c"]);
  assert.equal(linux.args.at(-1), "/dev/null");
  assert.match(linux.args[3]!, /^stty cols 400 rows 40 2>\/dev\/null; exec "\$FYSO_CLAUDE" setup-token$/);
  assert.equal(linux.env.FYSO_CLAUDE, "/opt/tools/bin/claude");
  assert.equal(linux.env.SHELL, "/bin/sh", "util-linux script runs the line with $SHELL");
  assert.equal(linux.env.CLAUDE_CODE_OAUTH_TOKEN, undefined, "a token in the app's own environment would answer instead of the person");
  const mac = setupTokenCommand("darwin", "/opt/claude", {});
  assert.equal(mac.command, "/bin/sh");
  assert.deepEqual(mac.args, ["-c", DARWIN_PIPE, "sh", linux.args[3]], "BSD script refuses a socket as its input: a plain pipe through cat");
});

test("the output gives the sign-in URL, the paste prompt and the token, through colours and links", () => {
  // As claude 2.1.333 draws it (captured with BROWSER=true), then the token line it prints last.
  const url = "https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz";
  const screen = [
    "\x1b[1mWelcome to Claude Code\x1b[22m\r\n",
    "Browser didn't open? Use the url below to sign in (c to copy)\r\n",
    `\x1b]8;id=n3q8fz;${url}\x07${url}\x1b]8;;\x07\r\n`,
    "\x1b[2mPaste code here if prompted >\x1b[22m",
  ].join("");
  assert.deepEqual(readOutput(screen), { url, token: null, asksCode: true });
  const done = `${screen}\x1b[2J\x1b[H\x1b[32m✓\x1b[39m Long-lived authentication token created successfully!\r\n\r\nYour OAuth token (valid for 1 year):\r\n\r\n\x1b[33m${TOKEN}\x1b[39m\r\n\r\nStore this token securely.`;
  assert.equal(readOutput(done).token, TOKEN);
  assert.equal(stripTerminal("\x1b[31ma\x1b[0m\rb"), "a\nb");
});

test("a pasted token must look like a Claude OAuth token", () => {
  assert.equal(validToken(TOKEN), true);
  assert.equal(validToken(`${TOKEN} extra`), false);
  assert.equal(validToken("sk-ant-api03-short"), false);
  assert.equal(validToken("hello"), false);
});

// The real script(1) of this system (util-linux here, BSD on the macOS runner) with a stub CLI that
// reads a code from its terminal like setup-token does: the pty and the wide terminal are real.
test("through the system's script(1), the stub CLI gets a terminal, reads a code and prints its token on one line", { skip: process.platform === "win32" && "no script(1): not offered on Windows" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "setup-token-"));
  try {
    const claude = join(dir, "claude");
    await writeFile(
      claude,
      `#!/bin/sh
[ "$1" = setup-token ] || exit 2
[ -t 0 ] && [ -t 1 ] || { echo "no terminal"; exit 3; }
printf 'Paste code here if prompted > '
read code
[ "$code" = "the-code" ] || { echo "wrong code"; exit 4; }
printf '\\n\\033[33m%s\\033[39m\\n' "sk-ant-oat01-$(printf 'x%.0s' $(seq 1 $(($(tput cols) - 20))))"
`,
    );
    await chmod(claude, 0o755);
    const { command, args, env } = setupTokenCommand(process.platform, claude, { PATH: process.env.PATH });
    let out = "";
    const run = spawnSetupToken(command, args, { env, onOutput: (chunk) => (out += chunk) });
    try {
      for (let i = 0; i < 100 && !readOutput(out).asksCode; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(readOutput(out).asksCode, true, `no prompt: ${JSON.stringify(out)}`);
      run.write("the-code\r");
      const code = await Promise.race([run.exited, new Promise<string>((r) => setTimeout(() => r("still running 10 s after the code"), 10_000))]);
      const token = readOutput(out).token;
      assert.equal(code, 0, JSON.stringify(out));
      assert.ok(token && token.length >= 380, `the token was wrapped or cut: ${token?.length}`);
    } finally {
      run.kill(); // never left running when an assertion fails
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
