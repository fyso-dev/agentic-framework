import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  askSocketsInWsl,
  decodeWslOutput,
  linuxPathOf,
  localFolder,
  miseArgv,
  parseDistributionList,
  parseSocketAnswers,
  runWsl,
  runningDistributions,
  wslArgs,
  wslWindowsPath,
  type WslExe,
} from "../../src/environments/wsl.ts";

const fake: WslExe = [process.execPath, join(import.meta.dirname, "fake-wsl.ts")];

async function recorded<T>(env: Record<string, string>, body: () => Promise<T>): Promise<{ result: T; calls: { argv: string[]; stdin: string }[] }> {
  const record = join(await mkdtemp(join(tmpdir(), "fyso-wsl-test-")), "calls.jsonl");
  const saved = { ...process.env };
  Object.assign(process.env, env, { FAKE_WSL_RECORD: record });
  try {
    const result = await body();
    const calls = (await readFile(record, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return { result, calls };
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  }
}

test("a Linux folder of the distribution and its Windows path map both ways", () => {
  const win = wslWindowsPath("Ubuntu", "/work/ana/Fyso/mi-equipo/");
  assert.equal(win, "\\\\wsl.localhost\\Ubuntu\\work\\ana\\Fyso\\mi-equipo");
  assert.equal(linuxPathOf("Ubuntu", win), "/work/ana/Fyso/mi-equipo");
  assert.equal(linuxPathOf("ubuntu", "\\\\wsl$\\Ubuntu\\work\\ana"), "/work/ana");
  assert.equal(linuxPathOf("Ubuntu", "\\\\wsl.localhost\\Ubuntu"), "/");
  // Another distribution, a Windows drive or a network share is not a folder of this one.
  assert.equal(linuxPathOf("Ubuntu", "\\\\wsl.localhost\\Debian\\home"), null);
  assert.equal(linuxPathOf("Ubuntu", "C:\\Users\\ana\\Fyso"), null);
  assert.equal(linuxPathOf("Ubuntu", "\\\\server\\Ubuntu\\x"), null);
  assert.throws(() => wslWindowsPath("bad name", "/x"));
  assert.equal(localFolder({ folder: "/work/ana/Fyso/x" }), "/work/ana/Fyso/x");
  assert.equal(localFolder({ folder: "/work/ana/Fyso/x", distribution: "Ubuntu" }), "\\\\wsl.localhost\\Ubuntu\\work\\ana\\Fyso\\x");
});

test("commands run with --exec (no shell between), in the folder, and mise with the login PATH", () => {
  assert.deepEqual(wslArgs("Ubuntu", "/work/ana/Fyso/x", ["mise", "run", "up"]), ["--distribution", "Ubuntu", "--cd", "/work/ana/Fyso/x", "--exec", "mise", "run", "up"]);
  assert.deepEqual(wslArgs("Ubuntu", null, ["python3", "/mnt/c/x/install.py"]).slice(0, 3), ["--distribution", "Ubuntu", "--exec"]);
  assert.throws(() => wslArgs("-d x", null, ["true"]));
  assert.deepEqual(miseArgv(["run", "up"]).slice(-3), ["mise", "run", "up"]);
});

test("wsl.exe's list reads in UTF-16LE (its default) and in UTF-8 (WSL_UTF8=1)", () => {
  const listed = "Ubuntu\r\nDebian\r\n";
  assert.deepEqual(parseDistributionList(Buffer.from(listed, "utf16le")), ["Ubuntu", "Debian"]);
  assert.deepEqual(parseDistributionList(Buffer.from(listed, "utf8")), ["Ubuntu", "Debian"]);
  assert.equal(decodeWslOutput(Buffer.from("\uFEFFhola", "utf16le")), "hola");
  assert.deepEqual(parseDistributionList(Buffer.from("")), []);
});

test("socket answers: one line per socket, a body in base64, anything else no answer", () => {
  const body = Buffer.from(JSON.stringify({ data: [] })).toString("base64");
  assert.deepEqual(parseSocketAnswers(`absent\nrefused\njson ${body}\nno-answer\njson !!\n`, 6), [
    { kind: "absent" },
    { kind: "refused" },
    { kind: "json", body: { data: [] } },
    { kind: "no-answer" },
    { kind: "no-answer" },
    { kind: "no-answer" },
  ]);
});

test("the running distributions come from wsl.exe --list --running; a failing wsl.exe means none", async () => {
  const { result, calls } = await recorded({ FAKE_WSL_LIST: "Ubuntu\r\n" }, () => runningDistributions(fake));
  assert.deepEqual([...result], ["ubuntu"]);
  assert.deepEqual(calls[0]!.argv, ["--list", "--running", "--quiet"]);
  const stopped = await recorded({ FAKE_WSL_CODE: "1" }, () => runningDistributions(fake));
  assert.deepEqual([...stopped.result], []);
  assert.deepEqual([...(await runningDistributions(["fyso-no-such-wsl-exe"]))], []);
});

test("a distribution's sockets are asked in one call; a failed call means nothing runs there", async () => {
  const body = Buffer.from(JSON.stringify({ data: [{ name: "caddy", status: "Running" }] })).toString("base64");
  const sockets = ["/tmp/fyso-a-8400.sock", "/tmp/fyso-b-8420.sock"];
  const { result, calls } = await recorded({ FAKE_WSL_STDOUT: `json ${body}\nabsent\n` }, () => askSocketsInWsl("Ubuntu", sockets, "/processes", 2000, fake));
  assert.equal(calls.length, 1);
  const argv = calls[0]!.argv;
  assert.deepEqual(argv.slice(0, 6), ["--distribution", "Ubuntu", "--exec", "bash", "-c", argv[5]!]);
  assert.deepEqual(argv.slice(6), ["ask-sockets", "/processes", "2", ...sockets]);
  assert.deepEqual(result, [{ kind: "json", body: { data: [{ name: "caddy", status: "Running" }] } }, { kind: "absent" }]);
  const down = await recorded({ FAKE_WSL_CODE: "1" }, () => askSocketsInWsl("Ubuntu", sockets, "/processes", 2000, fake));
  assert.deepEqual(down.result, [{ kind: "absent" }, { kind: "absent" }]);
});

test("arguments survive the Windows command line and a secret travels only on stdin", async () => {
  const odd = ['/work/ana/Mis "proyectos"', "C:\\fin\\", "ñandú été", "a b\tc", ""];
  const secret = JSON.stringify({ password: 'p"a ss\\wörd 12' }) + "\n";
  const { result, calls } = await recorded({}, () => runWsl(wslArgs("Ubuntu", null, ["printf", ...odd]), { input: secret, timeoutMs: 20_000, exe: fake }));
  assert.equal(result.code, 0);
  assert.deepEqual(calls[0]!.argv.slice(4), odd);
  assert.equal(calls[0]!.stdin, secret);
  assert.ok(!calls[0]!.argv.join(" ").includes("wörd"));
});
