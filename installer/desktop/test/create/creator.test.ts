// The create flow against a stand-in install.py (fake-install.py: same arguments, stdin and
// events) and a recorded `mise`: what gets registered, what is left pending, what runs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, realpath, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Creator, type CreatorDeps } from "../../src/create/creator.ts";
import { readPending } from "../../src/create/pending.ts";
import type { CreateForm } from "../../src/create/request.ts";
import type { Bring } from "../../src/biz/flow.ts";
import { findOnPath, type EngineState } from "../../src/engines/engines.ts";
import { legacySources, reconcile } from "../../src/registry/legacy.ts";
import { readRegistry, updateRegistry } from "../../src/registry/store.ts";
import type { EnvironmentId } from "../../src/registry/model.ts";
import type { CreateView } from "../../src/shared/api.ts";
import { localEnvironment, scratch } from "../registry/helpers.ts";

const PASSWORD = "correct horse ñ battery";
const form: CreateForm = { name: "Mi proyecto", engine: "claude", port: "8600" };

type Harness = {
  creator: Creator;
  root: string;
  data: string;
  projects: string;
  record: string;
  views: CreateView[];
  mise: string[];
  trashed: string[];
  waitFor: (kind: CreateView["kind"]) => Promise<CreateView>;
};

async function harness(mode: string, overrides: Partial<CreatorDeps> = {}): Promise<Harness> {
  const root = await realpath(await scratch());
  const data = join(root, "home");
  const projects = join(root, "projects");
  const resources = join(root, "resources");
  await mkdir(resources, { recursive: true });
  await writeFile(join(resources, "install.py"), await readFile(join(import.meta.dirname, "fake-install.py")));
  const record = join(root, "record.json");
  process.env.FAKE_MODE = mode;
  process.env.FAKE_RECORD = record;
  process.env.XDG_STATE_HOME = join(root, "state");
  const views: CreateView[] = [];
  const mise: string[] = [];
  const trashed: string[] = [];
  const waiters: (() => void)[] = [];
  const creator = new Creator({
    dataDir: data,
    resources,
    lang: "es",
    source: { source: "gh:fyso-dev/agentic-framework", ref: "main", dev: false },
    platform: "linux",
    path: async () => process.env.PATH ?? "",
    hostFacts: null,
    spawn: (command, args, options) => spawn(process.platform === "win32" && command === "python3" ? "python" : command, args, {
      ...options,
      env: { ...options.env, PYTHONUTF8: "1" },
    }),
    chooseFolder: async () => projects,
    confirmRemove: async () => true,
    trash: async (folder) => void trashed.push(folder),
    mise: async (place, task) => (mise.push(`${task} ${place.folder}`), 0),
    password: () => PASSWORD,
    onRegistered: async () => {},
    onChange: (view) => {
      views.push(view);
      for (const w of waiters.splice(0)) w();
    },
    ...overrides,
  });
  await creator.command({ kind: "choose-folder" });
  const waitFor = async (kind: CreateView["kind"]) => {
    const deadline = Date.now() + 15_000;
    for (;;) {
      const view = creator.view();
      if (view.kind === kind && !(view.kind === "partial" && view.busy)) return view;
      if (Date.now() > deadline) throw new Error(`no ${kind} view; last ${JSON.stringify(view)}`);
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, 100);
      });
    }
  };
  return { creator, root, data, projects, record, views, mise, trashed, waitFor };
}

async function logText(data: string): Promise<string> {
  const dir = join(data, "logs");
  const files = await readdir(dir);
  return (await Promise.all(files.map((f) => readFile(join(dir, f), "utf8")))).join("\n");
}

test("a finished install is registered last, current left as it was; the password only went through stdin", { skip: process.platform === "win32" && "install.py on this machine; Windows installs through WSL (installer-wsl.test.ts)" }, async () => {
  const h = await harness("done");
  // An environment the macOS app made current: the new one is added after it and does not take its place.
  await updateRegistry(h.data, (r) => ({ ...r, current: "old" as EnvironmentId, environments: [localEnvironment("old", join(h.root, "old"), 8400)] }));
  await h.creator.command({ kind: "start", origin: "local", form });
  const done = await h.waitFor("done");
  const registry = await readRegistry(h.data);
  assert.deepEqual(registry.environments.map((e) => e.id).slice(0, 1), ["old"]);
  assert.equal(registry.environments.length, 2);
  const environment = registry.environments[1]!;
  assert.deepEqual(
    { name: environment.name, folder: environment.folder, port: environment.port, origin: environment.origin },
    { name: "Mi proyecto", folder: join(h.projects, "fake-project"), port: 8600, origin: { kind: "local" } },
  );
  assert.equal(registry.current, "old");
  assert.equal(done.kind === "done" && done.id, environment.id);
  assert.equal(await readPending(h.data), null);

  const given = JSON.parse(await readFile(h.record, "utf8"));
  assert.equal(given.password_length, PASSWORD.length, "install.py received the generated password on stdin");
  assert.equal(given.request.admin, "admin");
  assert.deepEqual(given.argv.slice(1), ["--watch-stdin"]);
  assert.equal(given.request.events, true);
  assert.equal(given.request.folder, h.projects);
  const everything = [JSON.stringify(given.argv), JSON.stringify(given.env), await logText(h.data), JSON.stringify(h.views), await readFile(join(h.data, "environments.json"), "utf8")];
  for (const text of everything) assert.equal(text.includes(PASSWORD), false, "the password leaked outside stdin");
  assert.deepEqual(h.mise, [], "nothing to clean up");
});

test("a local environment can take the password its person chose, through the same stdin; a Biz one never", { skip: process.platform === "win32" && "install.py on this machine; Windows installs through WSL (installer-wsl.test.ts)" }, async () => {
  const chosen = "mi clave elegida, con ñ y espacios";
  const h = await harness("done");
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, chosenPassword: "corta" } });
  assert.deepEqual(h.creator.view(), { kind: "form", folder: h.projects, devSource: null, error: { kind: "invalid", fields: ["chosenPassword"] } });
  await assert.rejects(readFile(h.record), "install.py was never started");
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, chosenPassword: chosen } });
  await h.waitFor("done");
  const given = JSON.parse(await readFile(h.record, "utf8"));
  assert.equal(given.password_length, chosen.length, "install.py received the chosen password, not a generated one");
  assert.equal("chosenPassword" in given.request, false);
  const everything = [JSON.stringify(given.argv), JSON.stringify(given.env), await logText(h.data), JSON.stringify(h.views), await readFile(join(h.data, "environments.json"), "utf8")];
  for (const text of everything) assert.equal(text.includes(chosen), false, "the chosen password leaked outside stdin");

  const b = bring(0);
  const biz = await harness("done", { takeBring: () => b.value });
  await biz.creator.command({ kind: "start", origin: "biz", form: { ...form, chosenPassword: chosen } });
  await biz.waitFor("done");
  assert.equal(JSON.parse(await readFile(biz.record, "utf8")).password_length, PASSWORD.length, "a Fyso Business environment gets a generated one");
});

test("a doctor failure leaves a stopped, unregistered project to resume or remove; reconcile skips it", { skip: process.platform === "win32" && "install.py on this machine; Windows installs through WSL (installer-wsl.test.ts)" }, async () => {
  const h = await harness("fail-doctor");
  await h.creator.command({ kind: "start", origin: "local", form });
  const view = await h.waitFor("partial");
  assert.ok(view.kind === "partial");
  assert.deepEqual([view.reason, view.phase, view.canResume], ["failed", "doctor", true]);
  // Why it stopped, in doctor's words, without opening the log.
  const checks = [
    "claude is not signed in but project/bots/team.yaml uses it: sign in, or move those bots to a signed-in engine",
    "no coding engine is signed in: run 'claude' and /login, 'codex login --device-auth', or 'pi auth login openai-codex'",
  ];
  assert.deepEqual(view.checks, checks);
  const folder = join(h.projects, "fake-project");
  assert.deepEqual(h.mise, [`down ${folder}`], "what the install started is stopped");
  assert.equal((await readRegistry(h.data)).environments.length, 0);
  assert.equal((await readPending(h.data))?.outcome, "failed");

  // install.py listed it in projects.txt before doctor; the launch reconcile must not import it.
  const report = await reconcile(h.data, legacySources(h.data), await Creator.unfinishedFolders(h.data));
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.skipped.map((s) => s.reason), ["unfinished"]);

  // The next launch offers the same choice.
  const next = new Creator({ ...({} as CreatorDeps), dataDir: h.data, source: { source: "", ref: "", dev: false } } as CreatorDeps);
  await next.init();
  const relaunched = next.view();
  assert.equal(relaunched.kind, "partial");
  assert.deepEqual(relaunched.kind === "partial" ? relaunched.checks : null, checks, "the reason survives a relaunch");

  await h.creator.command({ kind: "resume" });
  const done = await h.waitFor("done");
  assert.deepEqual(h.mise.slice(1), [`up ${folder}`, `doctor ${folder}`]);
  assert.equal((await readRegistry(h.data)).environments[0]?.id, done.kind === "done" ? done.id : null);
  assert.equal(await readPending(h.data), null);
});

const CLAUDE_TOKEN = `sk-ant-oat01-${"T".repeat(90)}`;
const claudeDeps = (written: string[], shared: number[]) => ({
  claudeToken: async () => CLAUDE_TOKEN,
  writeClaudeToken: async (folder: string, token: string) => (written.push(`${folder} ${token === CLAUDE_TOKEN}`), true),
  claudeShared: () => void shared.push(1),
});

test("D100: the install's doctor sees the Claude token, then it is written to the project and the services restart", { skip: process.platform === "win32" && "install.py on this machine" }, async () => {
  const written: string[] = [];
  const shared: number[] = [];
  const h = await harness("done", claudeDeps(written, shared));
  await h.creator.command({ kind: "start", origin: "local", form });
  await h.waitFor("done");
  const folder = join(h.projects, "fake-project");
  const given = JSON.parse(await readFile(h.record, "utf8"));
  assert.equal(given.env.CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_TOKEN, "install.py and its doctor got it in their environment");
  assert.equal(JSON.stringify(given.request).includes(CLAUDE_TOKEN), false, "never in the request line");
  assert.deepEqual(written, [`${folder} true`]);
  assert.deepEqual(h.mise, [`down ${folder}`, `up ${folder}`], "restarted so the services read it");
  assert.equal(shared.length, 1);
  for (const text of [JSON.stringify(given.argv), await logText(h.data), JSON.stringify(h.views), await readFile(join(h.data, "environments.json"), "utf8")]) {
    assert.equal(text.includes(CLAUDE_TOKEN), false, "the token leaked");
  }
  assert.match(await logText(h.data), /claude: token saved in secrets.enc.yaml/);
});

test("D100: without a token, or when it cannot be written, the environment is created as before", { skip: process.platform === "win32" && "install.py on this machine" }, async () => {
  const none = await harness("done", { claudeToken: async () => null, writeClaudeToken: async () => assert.fail("nothing to write") });
  await none.creator.command({ kind: "start", origin: "local", form });
  await none.waitFor("done");
  assert.equal(JSON.parse(await readFile(none.record, "utf8")).env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
  assert.deepEqual(none.mise, []);
  const refused = await harness("done", { claudeToken: async () => CLAUDE_TOKEN, writeClaudeToken: async () => false });
  await refused.creator.command({ kind: "start", origin: "local", form });
  await refused.waitFor("done");
  assert.deepEqual(refused.mise, [], "no restart for nothing");
  assert.match(await logText(refused.data), /claude: the token could not be saved/);
});

test("D100: resuming writes the token before `up`, so the services start with it", { skip: process.platform === "win32" && "install.py on this machine" }, async () => {
  const written: string[] = [];
  const h: Harness = await harness("fail-doctor", {
    ...claudeDeps(written, []),
    writeClaudeToken: async (folder) => (h.mise.push(`write ${folder}`), written.push(folder), true),
  });
  await h.creator.command({ kind: "start", origin: "local", form });
  await h.waitFor("partial");
  const folder = join(h.projects, "fake-project");
  assert.deepEqual(written, [], "a failed install is not given it then");
  await writeFile(join(folder, "secrets.enc.yaml"), "x: ENC[y]\n");
  const before = h.mise.length;
  await h.creator.command({ kind: "resume" });
  await h.waitFor("done");
  assert.deepEqual(written, [folder]);
  assert.deepEqual(h.mise.slice(before), [`write ${folder}`, `up ${folder}`, `doctor ${folder}`]);
});

test("cancelling mid-workflow stops install.py and leaves only a folder to remove", async () => {
  const h = await harness("hold");
  void h.creator.command({ kind: "start", origin: "local", form });
  const deadline = Date.now() + 10_000;
  while (!(await readPending(h.data)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  await h.creator.command({ kind: "cancel" });
  const view = await h.waitFor("partial");
  assert.ok(view.kind === "partial");
  assert.deepEqual([view.reason, view.phase, view.canResume], ["cancelled", "workflow", false]);
  assert.equal((await readRegistry(h.data)).environments.length, 0);
  assert.match(await logText(h.data), /"outcome": "cancelled"/);

  await h.creator.command({ kind: "remove" });
  assert.equal((await h.waitFor("form")).kind, "form");
  const folder = join(h.projects, "fake-project");
  assert.deepEqual(h.trashed, [folder]);
  assert.deepEqual(h.mise, [`down ${folder}`, `down ${folder}`], "stopped after the cancel and again before removal");
  assert.equal(await readPending(h.data), null);
});

test("cancelling before the workflow created the folder leaves nothing to resume or remove", async () => {
  const h = await harness("hold-early");
  void h.creator.command({ kind: "start", origin: "local", form });
  const deadline = Date.now() + 10_000;
  while (!(await readPending(h.data)) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  await h.creator.command({ kind: "cancel" });
  await h.waitFor("form");
  assert.deepEqual(h.creator.view(), { kind: "form", folder: h.projects, devSource: null, error: null });
  assert.equal(await readPending(h.data), null);
  assert.deepEqual(h.mise, []);
});

test("a remove that cannot reach the trash keeps the record and the choice", async () => {
  const h = await harness("fail-workflow", { trash: async () => Promise.reject(new Error("no trash here")) });
  await h.creator.command({ kind: "start", origin: "local", form });
  await h.waitFor("partial");
  await h.creator.command({ kind: "remove" });
  const view = await h.waitFor("partial");
  assert.ok(view.kind === "partial" && view.busy === null, "the buttons work again");
  assert.equal((await readPending(h.data))?.outcome, "failed");
});

test("an error of the app itself during an install never leaves the window running", async () => {
  const h = await harness("done", {
    spawn: () => {
      throw new Error("spawn broke");
    },
  });
  await h.creator.command({ kind: "start", origin: "local", form });
  const view = h.creator.view();
  assert.ok(view.kind === "form" && view.error?.kind === "failed");
  assert.equal(view.error.cause, undefined, "any other failure keeps the generic message");
  assert.match(await logText(h.data), /create failed during install \(stage preparing, phase prepare\): Error: spawn broke/);
});

const noSpace = (path?: string) => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28, syscall: "write", ...(path ? { path } : {}) });

test("#239: a full disk while preparing the runtime is logged with its stage and Node's facts, and the form says which drive to free", async () => {
  const h = await harness("done", {
    prepareRuntime: async () => {
      throw noSpace();
    },
  });
  await h.creator.command({ kind: "start", origin: "local", form });
  const view = h.creator.view();
  const runtimes = join(h.data, "runtimes");
  assert.ok(view.kind === "form" && view.error?.kind === "failed");
  assert.deepEqual(view.error.cause, { kind: "no-space", folder: runtimes });
  const log = await logText(h.data);
  assert.match(log, /create failed during runtime \(stage preparing, phase prepare\): Error: ENOSPC/);
  assert.match(log, /code=ENOSPC; syscall=write/);
  assert.ok(log.includes(`no space left while writing to ${runtimes}`), log);
  assert.match(log, /free space: (\d+ bytes|unknown)/);
  assert.equal(await readPending(h.data), null, "no pending record");
  assert.deepEqual(await readdir(h.root).then((names) => names.includes("projects")), false, "no project folder");
});

test("#239: a full disk while starting the install names the project folder's parent", async () => {
  const h = await harness("done", {
    spawn: () => {
      throw noSpace("/somewhere/file");
    },
  });
  await h.creator.command({ kind: "start", origin: "local", form });
  const view = h.creator.view();
  assert.ok(view.kind === "form" && view.error?.kind === "failed");
  assert.deepEqual(view.error.cause, { kind: "no-space", folder: h.projects });
  const log = await logText(h.data);
  assert.match(log, /during install .*code=ENOSPC; syscall=write; path=\/somewhere\/file/);
  assert.ok(log.includes(`no space left while writing to ${h.projects}`), log);
});

test("a workflow failure names the failed step and cannot be resumed", { skip: process.platform === "win32" && "install.py on this machine; Windows installs through WSL (installer-wsl.test.ts)" }, async () => {
  const h = await harness("fail-workflow");
  await h.creator.command({ kind: "start", origin: "local", form });
  const view = await h.waitFor("partial");
  assert.ok(view.kind === "partial");
  assert.deepEqual([view.reason, view.phase, view.failedStep, view.canResume], ["failed", "workflow", "tool_node", false]);
  await h.creator.command({ kind: "resume" });
  assert.equal(h.creator.view().kind, "partial", "resume is refused");
});

test("a refusal before any folder exists returns to the form with install.py's message", async () => {
  const h = await harness("refuse");
  await h.creator.command({ kind: "start", origin: "local", form });
  const view = await h.waitFor("form");
  assert.ok(view.kind === "form" && view.error?.kind === "failed");
  assert.match(view.error.kind === "failed" ? (view.error.message ?? "") : "", /already open/);
  assert.equal(await readPending(h.data), null);
});

test("the form refuses bad input and missing prerequisites before spawning anything", async () => {
  // Environments run unconfined by default (D103): only the tools every install needs count.
  const h = await harness("done", { hostFacts: async () => ({ tools: new Set(["python3", "bwrap"]), userNamespaces: false }) });
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, port: "8405" } });
  assert.deepEqual(h.creator.view().kind === "form" && h.creator.view(), { kind: "form", folder: h.projects, devSource: null, error: { kind: "invalid", fields: ["port"] } });
  await h.creator.command({ kind: "start", origin: "local", form });
  const view = h.creator.view();
  assert.ok(view.kind === "form" && view.error?.kind === "prerequisites");
  assert.deepEqual(view.error.kind === "prerequisites" && view.error.missing, ["git"]);
  await assert.rejects(readFile(h.record), "install.py was never started");
});

test("macOS without Apple's Command Line Tools: the app opens Apple's installer, and sending the form again checks again", async () => {
  let installed = false;
  let opened = 0;
  const h = await harness("done", {
    platform: "darwin",
    hostFacts: async () => ({ tools: installed ? new Set(["python3", "git"]) : new Set<string>(), userNamespaces: null, commandLineTools: installed }),
    installCommandLineTools: async () => void opened++,
  });
  await h.creator.command({ kind: "install-clt" });
  assert.equal(opened, 0, "nothing to install before the preflight found it missing");
  await h.creator.command({ kind: "start", origin: "local", form });
  const blocked = h.creator.view();
  assert.ok(blocked.kind === "form");
  assert.deepEqual(blocked.error, { kind: "prerequisites", missing: ["clt", "python3", "git"], fix: "darwin" });
  await h.creator.command({ kind: "install-clt" });
  assert.equal(opened, 1);
  const waiting = h.creator.view();
  assert.ok(waiting.kind === "form" && waiting.error?.kind === "prerequisites" && waiting.error.cltInstallStarted === true);
  // "It finished" before it did: still missing, and the window keeps saying Apple's installer is open.
  await h.creator.command({ kind: "start", origin: "local", form });
  const still = h.creator.view();
  assert.ok(still.kind === "form" && still.error?.kind === "prerequisites" && still.error.cltInstallStarted === true);
  installed = true;
  await h.creator.command({ kind: "start", origin: "local", form });
  assert.equal((await h.waitFor("done")).kind, "done", "the create goes on once the tools are there");
  assert.equal(opened, 1);
});

test("without an installer to open (Linux, Windows) the command does nothing", async () => {
  const h = await harness("done", { hostFacts: async () => ({ tools: new Set(["python3", "git"]), userNamespaces: null }) });
  await h.creator.command({ kind: "start", origin: "local", form });
  const before = h.creator.view();
  await h.creator.command({ kind: "install-clt" });
  assert.deepEqual(h.creator.view(), before);
});

// --- A Fyso Business environment (F4): the extension step after install.py ---

const BIZ_ORIGIN = { kind: "biz", bizUrl: "http://localhost:3000", organization: "acme", organizationName: "Acme SA", account: null, projectId: null, projectName: null } as const;

/** A stand-in for the Biz step: records calls; `exit` decides how the extension install ends. */
function bring(exit: number | "hold") {
  const calls: string[] = [];
  let finish: (code: number) => void = () => {};
  const value: Bring = {
    origin: BIZ_ORIGIN,
    connect: async (folder) => {
      calls.push(`connect ${folder}`);
      const exited = exit === "hold" ? new Promise<number>((r) => (finish = r)) : Promise.resolve(exit);
      return { cancel: () => (calls.push("cancel"), finish(130)), exited };
    },
    release: async () => void calls.push("release"),
  };
  return { value, calls };
}

test("Biz: after install.py the extension step runs, then the environment is registered with its Biz origin", async () => {
  const b = bring(0);
  const h = await harness("done", { takeBring: () => b.value });
  await h.creator.command({ kind: "start", origin: "biz", form });
  const running = h.views.find((v) => v.kind === "running" && v.stage === "connecting");
  assert.ok(running?.kind === "running" && running.stages.at(-1) === "connecting", "the progress shows the Biz stage");
  await h.waitFor("done");
  const folder = join(h.projects, "fake-project");
  assert.deepEqual(b.calls, [`connect ${folder}`, "release"]);
  const environment = (await readRegistry(h.data)).environments[0]!;
  assert.deepEqual(environment.origin, BIZ_ORIGIN);
  assert.equal(JSON.stringify(h.views).includes("accessToken"), false);
});

test("Biz: a local start never shows the Biz stage, and a Biz start without a chosen project creates nothing", async () => {
  const h = await harness("done", { takeBring: () => null });
  await h.creator.command({ kind: "start", origin: "biz", form });
  assert.deepEqual(h.creator.view(), { kind: "form", folder: h.projects, devSource: null, error: { kind: "biz-expired" } });
  await assert.rejects(readFile(h.record), "install.py was never started");
  await h.creator.command({ kind: "start", origin: "local", form });
  await h.waitFor("done");
  assert.ok(h.views.every((v) => v.kind !== "running" || !v.stages.includes("connecting")));
});

test("Biz: an install that fails before the hand-off revokes the grant and keeps nothing resumable", async () => {
  const b = bring(0);
  const h = await harness("fail-doctor", { takeBring: () => b.value });
  await h.creator.command({ kind: "start", origin: "biz", form });
  const view = await h.waitFor("partial");
  assert.ok(view.kind === "partial" && !view.canResume);
  assert.deepEqual(b.calls, ["release"], "never connected, so the grant is given back");
  assert.deepEqual((await readPending(h.data))?.origin, BIZ_ORIGIN);
});

test("Biz: cancelling during the extension step stops it and leaves a folder to remove, never to resume", async () => {
  const b = bring("hold");
  const h = await harness("done", { takeBring: () => b.value, extensionInstalled: async () => true });
  void h.creator.command({ kind: "start", origin: "biz", form });
  const deadline = Date.now() + 10_000;
  while (!b.calls.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  await h.creator.command({ kind: "cancel" });
  const view = await h.waitFor("partial");
  const folder = join(h.projects, "fake-project");
  assert.ok(view.kind === "partial");
  // The answers may already exist, but the extension may be half applied: remove only.
  assert.deepEqual([view.reason, view.phase, view.canResume], ["cancelled", "extension", false]);
  assert.deepEqual(b.calls, [`connect ${folder}`, "cancel", "release"]);
  assert.deepEqual(h.mise, [`down ${folder}`]);
  assert.equal((await readRegistry(h.data)).environments.length, 0);
  await h.creator.command({ kind: "resume" });
  assert.deepEqual(h.mise, [`down ${folder}`], "resume is refused");
});

test("Biz: an extension step that failed with the extension installed resumes with up, the hooks and doctor", async () => {
  const b = bring(1);
  let installed = false;
  const h = await harness("done", { takeBring: () => b.value, extensionInstalled: async () => installed });
  await h.creator.command({ kind: "start", origin: "biz", form });
  const failed = await h.waitFor("partial");
  assert.ok(failed.kind === "partial" && failed.reason === "failed" && !failed.canResume, "not without the extension");
  installed = true;
  await h.creator.init(); // as the next launch
  const view = h.creator.view();
  assert.ok(view.kind === "partial" && view.canResume);
  await h.creator.command({ kind: "resume" });
  await h.waitFor("done");
  const folder = join(h.projects, "fake-project");
  assert.deepEqual(h.mise.slice(1), [`up ${folder}`, `connect ${folder}`, `doctor ${folder}`]);
  assert.deepEqual((await readRegistry(h.data)).environments[0]?.origin, BIZ_ORIGIN);
});

test("Biz: a failed extension step with an incomplete install resumes it in the same base environment", async () => {
  const b = bring(3); // ext.cjs: incomplete install (Git's index was locked)
  let installed = false;
  const reinstalls: string[] = [];
  let reinstallExit = 3;
  const h = await harness("done", {
    takeBring: () => b.value,
    extensionInstalled: async () => installed,
    installExtension: async (place, origin) => {
      reinstalls.push(`${place.folder} ${origin.organization}`);
      if (reinstallExit === 0) installed = true;
      return reinstallExit;
    },
  });
  await h.creator.command({ kind: "start", origin: "biz", form });
  const failed = await h.waitFor("partial");
  const folder = join(h.projects, "fake-project");
  assert.ok(failed.kind === "partial");
  assert.deepEqual([failed.reason, failed.phase, failed.bizIncomplete, failed.canResume, failed.folder], ["failed", "extension", true, true, folder]);
  assert.equal((await readRegistry(h.data)).environments.length, 0, "not registered while Biz setup is incomplete");

  // The lock is still held: the resume fails the same way, and the environment stays as it is.
  await h.creator.command({ kind: "resume" });
  const again = await h.waitFor("partial");
  assert.ok(again.kind === "partial" && again.bizIncomplete && again.canResume && again.phase === "extension");
  assert.deepEqual(reinstalls, [`${folder} acme`]);
  assert.ok(!h.mise.includes(`up ${folder}`), "nothing starts on an incomplete install");
  assert.deepEqual(h.trashed, []);

  reinstallExit = 0;
  await h.creator.init(); // as the next launch
  await h.creator.command({ kind: "resume" });
  await h.waitFor("done");
  assert.deepEqual(reinstalls, [`${folder} acme`, `${folder} acme`], "the install ran again there, never a new environment");
  assert.deepEqual(h.mise.slice(-3), [`up ${folder}`, `connect ${folder}`, `doctor ${folder}`]);
  const environments = (await readRegistry(h.data)).environments;
  assert.equal(environments.length, 1);
  assert.deepEqual([environments[0]?.folder, environments[0]?.origin], [folder, BIZ_ORIGIN]);
  assert.equal(await readPending(h.data), null);
  assert.deepEqual(b.calls.filter((c) => c.startsWith("connect")), [`connect ${folder}`], "the grant was handed over once");
});

test("Biz: a committed extension is not installed again on resume", async () => {
  const b = bring(1);
  const reinstalls: string[] = [];
  const h = await harness("done", { takeBring: () => b.value, extensionInstalled: async () => true, installExtension: async (place) => (reinstalls.push(place.folder), 0) });
  await h.creator.command({ kind: "start", origin: "biz", form });
  const failed = await h.waitFor("partial");
  assert.ok(failed.kind === "partial" && failed.canResume && !failed.bizIncomplete);
  await h.creator.command({ kind: "resume" });
  await h.waitFor("done");
  assert.deepEqual(reinstalls, []);
});

test("D114: a canary environment follows its extension ref after install.py and before the Biz extension; stable runs nothing", async () => {
  const order: string[] = [];
  const b = bring(0);
  const connect = b.value.connect;
  const value: Bring = { ...b.value, connect: async (folder, log) => (order.push("connect"), connect(folder, log)) };
  const h = await harness("done", { takeBring: () => value, follow: async (place) => (order.push(`follow ${place.folder}`), 0) });
  await h.creator.command({ kind: "start", origin: "biz", form });
  await h.waitFor("done");
  assert.deepEqual(order, [`follow ${join(h.projects, "fake-project")}`, "connect"]);

  // A failed follow is logged and the environment is still created (its extensions follow releases).
  const failing = await harness("done", { follow: async () => 1 });
  await failing.creator.command({ kind: "start", origin: "local", form });
  await failing.waitFor("done");
  assert.match(await logText(failing.data), /ext:follow failed \(exit 1\)/);

  const stable = await harness("done");
  await stable.creator.command({ kind: "start", origin: "local", form });
  await stable.waitFor("done");
  assert.doesNotMatch(await logText(stable.data), /ext:follow/);
});

test("D114: resuming a canary environment follows its ref again before `up`", async () => {
  const b = bring(1);
  let installed = false;
  const follows: string[] = [];
  const h = await harness("done", { takeBring: () => b.value, extensionInstalled: async () => installed, follow: async (place) => (follows.push(place.folder), 0) });
  await h.creator.command({ kind: "start", origin: "biz", form });
  await h.waitFor("partial");
  installed = true;
  await h.creator.init();
  await h.creator.command({ kind: "resume" });
  await h.waitFor("done");
  const folder = join(h.projects, "fake-project");
  assert.deepEqual(follows, [folder, folder]);
});

test("Biz: removing a partial install revokes the grant it holds before the trash", async () => {
  const b = bring(1);
  const forgotten: string[] = [];
  const h = await harness("done", { takeBring: () => b.value, forget: async (folder) => void forgotten.push(folder) });
  await h.creator.command({ kind: "start", origin: "biz", form });
  const view = await h.waitFor("partial");
  assert.ok(view.kind === "partial" && view.reason === "failed" && view.phase === "extension");
  await h.creator.command({ kind: "remove" });
  await h.waitFor("form");
  const folder = join(h.projects, "fake-project");
  assert.deepEqual([forgotten, h.trashed], [[folder], [folder]]);
});

// --- D109: "Que lo arregle <engine>" on a failed create ---

const unixOnly = { skip: process.platform === "win32" && "install.py and sh wrappers on this machine; the fix commands are unit-tested in fix.test.ts" };

/** sh wrappers around fake-cli.mjs named like the real commands, in a folder of their own. */
async function fakeBin(root: string, roles: readonly string[]): Promise<string> {
  const bin = join(root, "bin");
  await mkdir(bin, { recursive: true });
  const cli = join(import.meta.dirname, "fake-cli.mjs");
  for (const role of roles) await writeFile(join(bin, role), `#!/bin/sh\nexec "${process.execPath}" "${cli}" ${role} "$@"\n`, { mode: 0o755 });
  return bin;
}

async function until(h: Harness, what: string, ok: (view: CreateView) => boolean): Promise<CreateView> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const view = h.creator.view();
    if (ok(view)) return view;
    if (Date.now() > deadline) throw new Error(`no ${what}; last ${JSON.stringify(view)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const fixOf = (view: CreateView) => (view.kind === "partial" || view.kind === "form" ? view.fix : undefined);

async function fixHarness(mode: string, roles: readonly string[], overrides: Partial<CreatorDeps> = {}) {
  const root = await realpath(await scratch());
  const bin = await fakeBin(root, roles);
  const python = await findOnPath("python3", process.env.PATH ?? "");
  assert.ok(python, "the installer fixture requires Python 3");
  await symlink(python, join(bin, "python3"));
  const record = join(root, "calls");
  process.env.FAKE_CLI_RECORD = record;
  delete process.env.FAKE_CLI_REPORT;
  const gh: string[][] = [];
  const opened: string[] = [];
  const copied: string[] = [];
  const h = await harness(mode, {
    path: async () => bin,
    engineState: async () => "ready",
    appVersion: "9.9.9",
    redactFacts: { home: root, user: "nobody-in-particular" },
    exec: async (command, args) => {
      gh.push([command, ...args]);
      if (args[0] === "auth") return { code: 0, stdout: "", stderr: "" };
      return { code: 0, stdout: "https://github.com/fyso-dev/agentic-framework/issues/4242\n", stderr: "" };
    },
    openUrl: async (url) => void opened.push(url),
    copyText: (text) => void copied.push(text),
    ...overrides,
  });
  const calls = async () => (await readFile(join(record, "calls.jsonl"), "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { role: string; args: string[]; cwd: string });
  return { ...h, bin, gh, opened, copied, calls };
}

test("a failed create offers its engine; the run streams, the report comes back redacted, and only a click publishes it", unixOnly, async () => {
  const h = await fixHarness("fail-workflow", ["claude", "gh"]);
  await h.creator.command({ kind: "start", origin: "local", form });
  await h.waitFor("partial");
  const offered = await until(h, "an offered fix", (v) => fixOf(v)?.unavailable === null);
  assert.deepEqual(fixOf(offered), { engine: "claude", unavailable: null, run: { kind: "idle" }, publish: { kind: "idle" }, copied: false });
  assert.equal((await readPending(h.data))?.engine, "claude", "the engine is on the pending record");
  assert.equal(h.gh.length, 0, "nothing published or asked before a click");

  await Promise.all([
    h.creator.command({ kind: "fix-start" }),
    h.creator.command({ kind: "fix-start" }),
  ]);
  const done = await until(h, "a report", (v) => fixOf(v)?.run.kind === "done");
  const run = fixOf(done)!.run;
  assert.ok(run.kind === "done");
  assert.equal(run.title, "mise could not install node on a fresh machine");
  assert.equal(run.report.includes("sk-ant-oat01-"), false, "the token is redacted");
  assert.ok(run.report.includes("Token seen: [redacted]"));
  assert.deepEqual([run.publishable, run.reason], [true, null]);
  assert.deepEqual(run.lines, ["Reading the install log.", `→ Read: ${run.lines[1]!.slice("→ Read: ".length)}`, "→ Bash: mise run doctor"]);
  assert.ok(run.lines[1]!.endsWith("context.md"));

  const calls = await h.calls();
  assert.equal(calls.length, 1, "overlapping clicks only launch one engine");
  const [call] = calls;
  assert.equal(call!.role, "claude");
  assert.equal(call!.cwd, join(h.projects, "fake-project"), "the agent works in the project folder");
  assert.equal(call!.args[0], "-p");
  const context = /^Read the file (.+?) and follow/.exec(call!.args[1]!)![1]!;
  const text = await readFile(context, "utf8");
  assert.ok(text.includes("tool_node") && text.includes("9.9.9") && text.includes(join(h.projects, "fake-project")));
  // The run's log keeps every line, the hidden ones too.
  assert.match(await readFile(join(context, "..", "run.log"), "utf8"), /"subtype":"init"[\s\S]*some diagnostics on stderr/);

  assert.deepEqual(h.gh.map((c) => c.slice(1, 3)), [["auth", "status"]], "gh only asked whether it is signed in");
  await h.creator.command({ kind: "report-publish" });
  const published = await until(h, "published", (v) => fixOf(v)?.publish.kind === "published");
  assert.deepEqual(fixOf(published)!.publish, { kind: "published", url: "https://github.com/fyso-dev/agentic-framework/issues/4242" });
  const create = h.gh[1]!;
  assert.deepEqual(create.slice(1, 9), ["issue", "create", "--repo", "fyso-dev/agentic-framework", "--title", "mise could not install node on a fresh machine", "--body-file", create[8]!]);
  assert.deepEqual(create.slice(9), ["--label", "installer"]);
  assert.equal((await readFile(create[8]!, "utf8")).includes("sk-ant-oat01-"), false, "gh gets the redacted body");
  await h.creator.command({ kind: "report-publish" });
  assert.equal(h.gh.length, 2, "published once");
  await h.creator.command({ kind: "report-view-issue" });
  await h.creator.command({ kind: "report-copy" });
  assert.deepEqual(h.opened, ["https://github.com/fyso-dev/agentic-framework/issues/4242"]);
  assert.ok(h.copied[0]!.startsWith("# mise could not install node"));
  assert.equal(fixOf(h.creator.view())!.copied, true);

  const beforeRecheck = h.creator.view();
  await h.creator.command({ kind: "fix-recheck" });
  assert.deepEqual(h.creator.view(), beforeRecheck, "a recheck keeps the report and publication result");

  // Removing the partial install drops the fix with it.
  await h.creator.command({ kind: "remove" });
  const form0 = await h.waitFor("form");
  assert.equal(fixOf(form0), undefined);
});

test("gh missing or signed out: the report opens GitHub's new-issue page instead", unixOnly, async () => {
  const h = await fixHarness("fail-workflow", ["claude"]);
  await h.creator.command({ kind: "start", origin: "local", form });
  await until(h, "an offered fix", (v) => fixOf(v)?.unavailable === null);
  await h.creator.command({ kind: "fix-start" });
  const done = await until(h, "a report", (v) => fixOf(v)?.run.kind === "done");
  const run = fixOf(done)!.run;
  assert.ok(run.kind === "done" && !run.publishable && run.reason === "no-gh");
  await h.creator.command({ kind: "report-publish" });
  assert.equal(h.gh.length, 0, "never gh without one");
  await h.creator.command({ kind: "report-open" });
  assert.equal(h.opened.length, 1);
  assert.ok(h.opened[0]!.startsWith("https://github.com/fyso-dev/agentic-framework/issues/new?title=mise%20could%20not"));
  assert.deepEqual(fixOf(h.creator.view())!.publish, { kind: "opened", truncated: false });

  const out = await fixHarness("fail-workflow", ["claude", "gh"], { exec: async () => ({ code: 1, stdout: "", stderr: "not logged in" }) });
  await out.creator.command({ kind: "start", origin: "local", form });
  await until(out, "an offered fix", (v) => fixOf(v)?.unavailable === null);
  await out.creator.command({ kind: "fix-start" });
  const unauth = fixOf(await until(out, "a report", (v) => fixOf(v)?.run.kind === "done"))!.run;
  assert.ok(unauth.kind === "done" && unauth.reason === "unauthenticated" && !unauth.publishable);
});

test("nothing created: the agent works in its own run folder and only reports", unixOnly, async () => {
  const h = await fixHarness("refuse", ["codex"]);
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, engine: "codex" } });
  const failed = await until(h, "an offered fix", (v) => v.kind === "form" && v.error?.kind === "failed" && fixOf(v)?.unavailable === null);
  assert.equal(fixOf(failed)!.engine, "codex");
  await h.creator.command({ kind: "fix-start" });
  const done = await until(h, "a report", (v) => fixOf(v)?.run.kind === "done");
  const [call] = await h.calls();
  assert.equal(call!.role, "codex");
  assert.ok(call!.cwd.startsWith(join(h.data, "fix")), call!.cwd);
  assert.deepEqual(call!.args.slice(0, 7), ["exec", "--json", "--sandbox", "workspace-write", "--skip-git-repo-check", "-C", call!.cwd]);
  const context = await readFile(join(call!.cwd, "context.md"), "utf8");
  assert.ok(context.includes("Only diagnose and report"));
  const finished = fixOf(done)!.run;
  assert.deepEqual(finished.kind === "done" ? finished.lines : null, ["Reading the install log.", "→ shell: mise run doctor"]);
  // A new attempt drops the old failure and its fix.
  process.env.FAKE_MODE = "done";
  await h.creator.command({ kind: "start", origin: "local", form });
  await h.waitFor("done");
});

test("the button only when the engine is ready here and its command is found", unixOnly, async () => {
  const signedOut = await fixHarness("fail-workflow", ["claude"], { engineState: async () => "signed-out" });
  await signedOut.creator.command({ kind: "start", origin: "local", form });
  const v1 = await until(signedOut, "unavailable", (v) => fixOf(v) !== undefined && fixOf(v)!.unavailable !== "checking");
  assert.equal(fixOf(v1)!.unavailable, "signed-out");
  await signedOut.creator.command({ kind: "fix-start" });
  assert.deepEqual(await signedOut.calls(), [], "never run when not offered");
  assert.equal(fixOf(signedOut.creator.view())!.run.kind, "idle");

  const missing = await fixHarness("fail-workflow", [], { engineState: async () => "missing" });
  await missing.creator.command({ kind: "start", origin: "local", form });
  assert.equal(fixOf(await until(missing, "unavailable", (v) => fixOf(v)?.unavailable === "missing"))!.unavailable, "missing");

  // Ready, but its command is not on the PATH (Pi without the project's mise).
  const notFound = await fixHarness("fail-workflow", [], { path: async () => "/usr/bin:/bin", miseWhich: async () => null });
  await notFound.creator.command({ kind: "start", origin: "local", form: { ...form, engine: "pi" } });
  assert.equal(fixOf(await until(notFound, "not found", (v) => fixOf(v)?.unavailable === "not-found"))!.engine, "pi");
  // Pi from the project's own mise counts as found.
  const viaMise = await fixHarness("fail-workflow", [], { path: async () => "/usr/bin:/bin", miseWhich: async (folder, tool) => join(folder, tool) });
  await viaMise.creator.command({ kind: "start", origin: "local", form: { ...form, engine: "pi" } });
  assert.equal(fixOf(await until(viaMise, "offered", (v) => fixOf(v)?.unavailable !== "checking"))!.unavailable, null);
});

test("D109 rechecks the selected engine after installation and sign-in without changing the pending install", unixOnly, async () => {
  const checked: string[] = [];
  let state: EngineState = "missing";
  const h = await fixHarness("fail-doctor", [], { engineState: async (engine) => {
    checked.push(engine);
    return state;
  } });
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, engine: "codex" } });
  const failed = await until(h, "a missing engine", (v) => fixOf(v)?.unavailable === "missing");
  assert.ok(failed.kind === "partial" && failed.canResume);
  const pending = await readPending(h.data);
  assert.ok(pending);
  const installRecord = await readFile(h.record, "utf8");
  const mise = [...h.mise];

  state = "ready";
  await h.creator.command({ kind: "fix-recheck" });
  assert.equal(fixOf(h.creator.view())?.unavailable, "not-found", "a ready state still needs an executable");
  await fakeBin(join(h.bin, ".."), ["codex"]);
  state = "signed-out";
  await h.creator.command({ kind: "fix-recheck" });
  assert.equal(fixOf(h.creator.view())?.unavailable, "signed-out");
  state = "ready";
  await h.creator.command({ kind: "fix-recheck" });

  assert.deepEqual(checked, ["codex", "codex", "codex", "codex"]);
  assert.equal(fixOf(h.views.at(-2)!)?.unavailable, "checking");
  assert.deepEqual(h.views.at(-1), { ...failed, fix: { ...fixOf(failed), unavailable: null } });
  assert.deepEqual(await readPending(h.data), pending);
  assert.equal(await readFile(h.record, "utf8"), installRecord);
  assert.deepEqual(h.mise, mise);
  assert.deepEqual(await h.calls(), []);
  assert.deepEqual(h.gh, []);
});

test("D109 ignores overlapping commands and discards a recheck of a replaced preflight failure", unixOnly, async () => {
  const probe = Promise.withResolvers<EngineState>();
  let checks = 0;
  let delay = false;
  const h = await fixHarness("done", ["claude", "codex"], {
    hostFacts: async () => ({ tools: new Set(["python3"]), userNamespaces: null }),
    engineState: async (engine) => {
      checks++;
      return engine === "claude" ? (delay ? probe.promise : "signed-out") : "ready";
    },
  });
  await h.creator.command({ kind: "start", origin: "local", form });
  await until(h, "a signed-out engine", (v) => fixOf(v)?.unavailable === "signed-out");
  delay = true;
  const recheck = h.creator.command({ kind: "fix-recheck" });
  assert.equal(fixOf(h.creator.view())?.unavailable, "checking");
  await h.creator.command({ kind: "fix-recheck" });
  await h.creator.command({ kind: "fix-start" });
  assert.equal(checks, 2);

  await h.creator.command({ kind: "start", origin: "local", form: { ...form, engine: "codex" } });
  const replacement = await until(h, "the new engine", (v) => fixOf(v)?.engine === "codex" && fixOf(v)?.unavailable === null);
  const updates = h.views.length;
  probe.resolve("ready");
  await recheck;
  assert.equal(h.views.length, updates);
  assert.deepEqual(h.creator.view(), replacement);
  assert.deepEqual(await h.calls(), []);
});

test("D109 a signed-in engine can diagnose preflight only after an explicit start", unixOnly, async () => {
  let tokenReads = 0;
  let checks = 0;
  const running = Promise.withResolvers<void>();
  const h = await fixHarness("done", ["codex"], {
    hostFacts: async () => ({ tools: new Set(["python3"]), userNamespaces: null }),
    source: { source: "https://user:private-source-credential@example.test/framework", ref: "main", dev: true },
    claudeToken: async () => (tokenReads++, "private-claude-token"),
    engineState: async () => (checks++, "ready"),
    onChange: (view) => {
      if (fixOf(view)?.run.kind === "running") running.resolve();
    },
  });
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, engine: "codex", chosenPassword: PASSWORD } });
  const failed = await until(h, "a preflight diagnosis offer", (v) => fixOf(v)?.unavailable === null);
  assert.ok(failed.kind === "form" && failed.error?.kind === "prerequisites");
  assert.equal(failed.fix?.engine, "codex");
  assert.deepEqual(await h.calls(), []);
  assert.equal(await readPending(h.data), null);
  await assert.rejects(readFile(h.record), { code: "ENOENT" });

  const diagnosis = h.creator.command({ kind: "fix-start" });
  await running.promise;
  await h.creator.command({ kind: "fix-recheck" });
  assert.equal(checks, 2, "a running diagnosis ignores availability rechecks");
  await diagnosis;
  const [call] = await h.calls();
  assert.equal(call?.role, "codex");
  assert.ok(call.cwd.startsWith(join(h.data, "fix")));
  const context = await readFile(join(call.cwd, "context.md"), "utf8");
  assert.match(context, /Failed step: preflight/);
  assert.match(context, /Missing host prerequisites: git/);
  assert.match(context, /Only diagnose and report/);
  assert.ok(!context.includes(PASSWORD));
  assert.ok(!context.includes("private-source-credential"));
  assert.equal(tokenReads, 0, "Codex does not need Desktop's stored Claude token");
  assert.deepEqual(h.mise, []);
  assert.deepEqual(h.gh, []);
  assert.equal(await readPending(h.data), null);
});

test("a run without a report, or stopped, ends as failed with its reason; the agent can run again", unixOnly, async () => {
  const h = await fixHarness("fail-doctor", ["pi"]);
  process.env.FAKE_CLI_REPORT = "none";
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, engine: "pi" } });
  await until(h, "an offered fix", (v) => fixOf(v)?.unavailable === null);
  await h.creator.command({ kind: "fix-start" });
  const failed = fixOf(await until(h, "failed", (v) => fixOf(v)?.run.kind === "failed"))!.run;
  assert.deepEqual(failed, { kind: "failed", reason: "no-report", lines: ["Reading the install log.", "→ bash: mise run doctor"] });
  const view = h.creator.view();
  assert.ok(view.kind === "partial" && view.canResume, "Reanudar stays offered after the agent");
  delete process.env.FAKE_CLI_REPORT;
  await h.creator.command({ kind: "fix-start" });
  assert.equal(fixOf(await until(h, "a report", (v) => fixOf(v)?.run.kind === "done"))!.run.kind, "done");
  // Resume drops the fix: it belongs to the failure it looked at.
  await h.creator.command({ kind: "resume" });
  assert.equal(fixOf(await h.waitFor("done")), undefined);
});

test("a verified workflow resumes after restart in place, with no credentials stored", async () => {
  const h = await harness("checkpoint");
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, chosenPassword: PASSWORD } });
  const pending = await readPending(h.data);
  assert.ok(pending?.checkpoint);
  assert.ok(!JSON.stringify(pending).includes(PASSWORD));
  const sentinel = join(pending.folder, "keep");
  await writeFile(sentinel, "original");
  const reopened = await harness("done", { dataDir: h.data, defaultFolder: h.root });
  await reopened.creator.init();
  const partial = reopened.creator.view();
  assert.ok(partial.kind === "partial" && partial.canResume && partial.requiresPassword);
  await reopened.creator.command({ kind: "resume" });
  await reopened.creator.command({ kind: "resume", chosenPassword: "short" });
  await assert.rejects(readFile(reopened.record));
  await Promise.all([1, 2].map(() => reopened.creator.command({ kind: "resume", chosenPassword: PASSWORD })));
  assert.equal(reopened.creator.view().kind, "done");
  const request = JSON.parse(await readFile(reopened.record, "utf8")).request;
  assert.deepEqual(request.resume, { ...pending.checkpoint, slug: pending.slug });
  assert.equal(request.folder, h.projects);
  assert.equal(request.port, pending.port);
  assert.equal(request.engine, pending.engine);
  assert.equal(request.install_id, pending.checkpoint.id);
  assert.equal(await readFile(sentinel, "utf8"), "original");
  assert.equal(await readPending(h.data), null);
  assert.equal((await readRegistry(h.data)).environments.length, 1);
  assert.ok(!(await logText(h.data)).includes(PASSWORD));
});

test("a missing prerequisite on resume preserves the attempt until it is available", async () => {
  let installed = true;
  const h = await harness("checkpoint", {
    platform: "darwin",
    hostFacts: async () => ({ tools: new Set(["python3", "git"]), commandLineTools: installed, userNamespaces: null }),
  });
  await h.creator.command({ kind: "start", origin: "local", form });
  const pending = await readPending(h.data);
  assert.ok(pending?.checkpoint);
  installed = false;
  await h.creator.command({ kind: "resume" });
  const blocked = h.creator.view();
  assert.ok(blocked.kind === "partial" && blocked.canResume);
  assert.deepEqual(blocked.missing, ["clt"]);
  assert.deepEqual(await readPending(h.data), pending);
  installed = true;
  await h.creator.command({ kind: "resume" });
  assert.equal(h.creator.view().kind, "done");
});

test("a checkpoint from another install is ignored", async () => {
  const h = await harness("wrong-id");
  await h.creator.command({ kind: "start", origin: "local", form });
  const partial = h.creator.view();
  assert.ok(partial.kind === "partial" && !partial.canResume);
});

test("an incomplete retry cannot mark the environment ready, and changed identity blocks further retries", async () => {
  const h = await harness("checkpoint");
  await h.creator.command({ kind: "start", origin: "local", form });
  const first = await readPending(h.data);
  assert.ok(first?.checkpoint);
  process.env.FAKE_MODE = "false-success";
  await h.creator.command({ kind: "resume" });
  assert.equal(h.creator.view().kind, "partial");
  assert.equal((await readRegistry(h.data)).environments.length, 0);
  assert.deepEqual((await readPending(h.data))?.checkpoint, first.checkpoint);
  await writeFile(join(first.folder, ".copier-answers.yml"), "project_slug: other\n");
  process.env.FAKE_MODE = "done";
  await h.creator.command({ kind: "resume" });
  const partial = h.creator.view();
  assert.ok(partial.kind === "partial" && !partial.canResume);
});

test("an access step already completed does not ask for the password again", async () => {
  const h = await harness("after-setup", { prepareRuntime: async () => "test-bundle" });
  await h.creator.command({ kind: "start", origin: "local", form: { ...form, chosenPassword: PASSWORD } });
  const partial = h.creator.view();
  assert.ok(partial.kind === "partial" && partial.canResume && !partial.requiresPassword);
  process.env.FAKE_MODE = "done";
  await h.creator.command({ kind: "resume" });
  assert.equal(h.creator.view().kind, "done");
});
