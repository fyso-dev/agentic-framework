// The create flow against a stand-in install.py (fake-install.py: same arguments, stdin and
// events) and a recorded `mise`: what gets registered, what is left pending, what runs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Creator, type CreatorDeps } from "../../src/create/creator.ts";
import { readPending } from "../../src/create/pending.ts";
import type { CreateForm } from "../../src/create/request.ts";
import type { Bring } from "../../src/biz/flow.ts";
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
  assert.deepEqual(h.creator.view(), { kind: "form", folder: h.projects, devSource: null, error: { kind: "prerequisites", missing: ["clt", "python3", "git"], fix: "darwin" } });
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
