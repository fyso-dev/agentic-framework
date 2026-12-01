// Creating an environment on Windows without WSL (native-install.ts and the creator's native
// branch): the hidden commands it runs, in order, and what it registers. The scripts and mise
// are stood in by small Node processes, so this runs on every system.
import assert from "node:assert/strict";
import { spawn as nodeSpawn, type SpawnOptions } from "node:child_process";
import { mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Creator, type NativeCreate } from "../../src/create/creator.ts";
import type { Bring } from "../../src/biz/flow.ts";
import type { InstallEvent } from "../../src/create/events.ts";
import {
  ensureGitIdentity,
  blockAllowed,
  chooseTarget,
  NATIVE_TEMPLATE,
  nativeDocsUrl,
  nativeTemplate,
  runNativeInstall,
  scriptSteps,
  slugFor,
  taskSteps,
  templateUrl,
} from "../../src/create/native-install.ts";
import { readPending } from "../../src/create/pending.ts";
import type { CreateForm } from "../../src/create/request.ts";
import { readRegistry } from "../../src/registry/store.ts";
import type { CreateView } from "../../src/shared/api.ts";
import { scratch } from "../registry/helpers.ts";

const PASSWORD = "una clave de prueba larga";
const form: CreateForm = { name: "Mi Proyecto", engine: "codex", admin: "ana", password: PASSWORD, port: "" };
const target = { folder: "C:\\Users\\ana\\Fyso\\mi-proyecto", slug: "mi-proyecto", port: 8400, url: "http://panel.mi-proyecto-8400.localhost:8400" };
const tools = { git: "C:\\tools\\git\\cmd\\git.exe", mise: "C:\\tools\\mise\\bin\\mise.exe" };

test("the scripts run hidden, without a profile or a question, with the form's answers and the pinned template", () => {
  const steps = scriptSteps(form, target, NATIVE_TEMPLATE, "C:\\data\\password-x\\initial-password", (name) => `C:\\app\\windows\\${name}`);
  const hidden = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"];
  assert.deepEqual(
    steps.map((s) => [s.step, s.command, ...s.args]),
    [
      ["tool_bootstrap", "powershell.exe", ...hidden, "C:\\app\\windows\\Install-FysoNativeTools.ps1"],
      [
        "generate", "powershell.exe", ...hidden, "C:\\app\\windows\\New-FysoNativeProject.ps1",
        "-ProjectSlug", "mi-proyecto", "-Destination", target.folder, "-PortBase", "8400", "-Engine", "codex",
        "-ProjectName", "Mi Proyecto", "-AdminUser", "ana",
        "-TemplateSource", "https://github.com/fyso-dev/agentic-framework.git", "-TemplateRef", NATIVE_TEMPLATE.ref!,
      ],
      ["web_auth", "powershell.exe", ...hidden, "C:\\app\\windows\\Install-FysoNativeRuntime.ps1", "-ProjectDirectory", target.folder],
    ],
  );
  // The password reaches the project only through a file the runtime installer reads.
  assert.deepEqual(steps[2]!.env, { FYSO_INITIAL_PASSWORD_FILE: "C:\\data\\password-x\\initial-password" });
  assert.equal(JSON.stringify(steps).includes(PASSWORD), false);
  assert.deepEqual(
    taskSteps(target, tools).map((s) => [s.step, s.command, ...s.args, s.cwd, s.timeoutMs]),
    [
      ["start", tools.mise, "run", "--raw", "up", target.folder, 15 * 60_000],
      ["doctor", tools.mise, "run", "--raw", "doctor", target.folder, 5 * 60_000],
    ],
  );
});

test("the template is one pinned commit of the published repository unless a development override names another", () => {
  assert.match(NATIVE_TEMPLATE.ref!, /^[0-9a-f]{40}$/);
  assert.deepEqual(nativeTemplate({}), { ...NATIVE_TEMPLATE, dev: false });
  assert.deepEqual(nativeTemplate({ FYSO_SOURCE: "gh:someone/fork", FYSO_REF: "abc" }), { source: "https://github.com/someone/fork.git", ref: "abc", dev: true });
  assert.deepEqual(nativeTemplate({ FYSO_SOURCE: "D:\\a\\checkout" }), { source: "D:\\a\\checkout", ref: null, dev: true });
  assert.equal(templateUrl("gh:fyso-dev/agentic-framework"), "https://github.com/fyso-dev/agentic-framework.git");
  assert.equal(nativeDocsUrl(), `https://github.com/fyso-dev/agentic-framework/blob/${NATIVE_TEMPLATE.ref}/docs/windows-native.md`);
});

test("slugs and port blocks follow install.py: ASCII slugs, unused ones, free blocks of twenty", async () => {
  assert.equal(slugFor("Mi Proyecto Ñandú", () => false), "mi-proyecto-nandu");
  assert.equal(slugFor("2024", () => false), "fyso-2024");
  assert.equal(slugFor("Ventas", (s) => s === "ventas"), "ventas-2");
  assert.equal(blockAllowed(8400, [], []), true);
  assert.equal(blockAllowed(8405, [], []), false);
  assert.equal(blockAllowed(8400, [8410], []), false, "too close to a known project");
  assert.equal(blockAllowed(8400, [], [8419]), false, "an excluded port inside the block");

  const parent = await scratch();
  await mkdir(join(parent, "ventas"));
  await writeFile(join(parent, "ventas", ".copier-answers.yml"), "project_slug: ventas\nport_base: 8400\n");
  const taken = new Set([8420]);
  const chosen = await chooseTarget({ name: "Ventas", port: "" }, parent, [8440], async (p) => !taken.has(p));
  assert.deepEqual(chosen, { folder: join(parent, "ventas-2"), slug: "ventas-2", port: 8460, url: "http://panel.ventas-2-8460.localhost:8460" });
  assert.equal(await chooseTarget({ name: "Otro", port: "8420" }, parent, [], async (p) => !taken.has(p)), null);
});

/**
 * Stand-ins for the scripts and mise: each step is a short Node process. The bootstrap prints the
 * two tool paths, the generator creates the folder and its mise.toml, the runtime installer copies the password
 * file it was given; `up` and `doctor` exit with the codes asked.
 */
function fakeSpawn(record: string, codes: { up?: number; doctor?: number; generate?: number } = {}) {
  const calls: { command: string; args: string[]; env: NodeJS.ProcessEnv; windowsHide: boolean }[] = [];
  const spawn = (command: string, args: readonly string[], options: SpawnOptions) => {
    calls.push({ command, args: [...args], env: options.env ?? {}, windowsHide: options.windowsHide === true });
    const script = args.find((a) => a.endsWith(".ps1")) ?? "";
    let code = "";
    if (script.endsWith("Install-FysoNativeTools.ps1")) code = `console.log("downloading");console.log(${JSON.stringify(tools.git)});console.log(${JSON.stringify(tools.mise)})`;
    else if (script.endsWith("New-FysoNativeProject.ps1")) {
      const destination = args[args.indexOf("-Destination") + 1];
      code = `const fs=require("fs");fs.mkdirSync(${JSON.stringify(destination)},{recursive:true});fs.writeFileSync(require("path").join(${JSON.stringify(destination)},"mise.toml"),"");process.exit(${codes.generate ?? 0})`;
    } else if (script.endsWith("Install-FysoNativeRuntime.ps1")) code = `const f=process.env.FYSO_INITIAL_PASSWORD_FILE;require("fs").writeFileSync(${JSON.stringify(record)},JSON.stringify({file:f,content:require("fs").readFileSync(f,"utf8")}))`;
    else if (args[2] === "up") code = `console.log("panel ready");process.exit(${codes.up ?? 0})`;
    else if (args[2] === "doctor") code = `console.log("dagu ready");process.exit(${codes.doctor ?? 0})`;
    return nodeSpawn(process.execPath, ["-e", code], { ...options, cwd: undefined });
  };
  return { spawn, calls };
}

test("an install runs the steps in order, tells the creator where it is, and leaves no password file behind", async () => {
  const root = await realpath(await scratch());
  const record = join(root, "record.json");
  const { spawn, calls } = fakeSpawn(record);
  const events: InstallEvent[] = [];
  const local = { ...target, folder: join(root, "mi-proyecto") };
  const run = await runNativeInstall({ form, target: local, template: NATIVE_TEMPLATE, dataDir: root, log: join(root, "logs", "create.log"), onEvent: (e) => events.push(e), spawn, script: (n) => n, env: { Path: "C:\\Users\\ana\\bin", SystemRoot: "C:\\Windows" } });
  assert.equal(await run.exited, 0);
  assert.deepEqual(
    events.map((e) => (e.kind === "step" ? `step ${e.step}` : e.kind === "phase" ? `phase ${e.phase}` : e.kind)),
    ["target", "phase workflow", "step tool_bootstrap", "step generate", "step web_auth", "phase registered", "step start", "phase doctor", "result"],
  );
  assert.ok(calls.every((c) => c.windowsHide), "no console window for any step");
  // The project's tasks get the tools the bootstrap printed, first on PATH, and the pinned SOPS settings.
  // The project gets a Git identity when Git has none (here the fake answers that it has one).
  assert.deepEqual(calls.filter((c) => c.command === tools.git).map((c) => c.args.slice(2)), [["config", "user.name"], ["config", "user.email"]]);
  const up = calls.find((c) => c.args[2] === "up")!;
  assert.equal(up.command, tools.mise);
  assert.equal(up.env.Path, "C:\\tools\\git\\cmd;C:\\tools\\mise\\bin;C:\\Windows\\System32;C:\\Windows\\System32\\WindowsPowerShell\\v1.0;C:\\Users\\ana\\bin");
  assert.match(calls[2]!.env.Path ?? "", /^C:\\Windows\\System32;/, "the scripts get Windows' own tools first too");
  assert.equal(up.env.MISE_SOPS_ROPS, "false");
  assert.equal(up.env.FYSO_INITIAL_PASSWORD_FILE, undefined);
  const given = JSON.parse(await readFile(record, "utf8"));
  assert.equal(given.content, `${PASSWORD}\n`);
  assert.deepEqual(await readdir(root).then((names) => names.filter((n) => n.startsWith("password-"))), [], "the password file is gone");
  const log = await readFile(join(root, "logs", "create.log"), "utf8");
  assert.equal(log.includes(PASSWORD), false);
  assert.match(log, /\[doctor\] \$ mise run doctor/);
});

test("a failed step stops the install there and says which one", async () => {
  const root = await realpath(await scratch());
  const { spawn, calls } = fakeSpawn(join(root, "record.json"), { generate: 3 });
  const events: InstallEvent[] = [];
  const run = await runNativeInstall({ form, target: { ...target, folder: join(root, "p") }, template: NATIVE_TEMPLATE, dataDir: root, log: join(root, "create.log"), onEvent: (e) => events.push(e), spawn, script: (n) => n });
  assert.equal(await run.exited, 3);
  assert.equal(calls.length, 2);
  assert.deepEqual(events.slice(-2), [{ kind: "step-failed", step: "generate" }, { kind: "result", outcome: "failed", phase: "workflow", message: null }]);
});

async function nativeHarness({ takeBring, ...overrides }: Partial<NativeCreate> & { codes?: { up?: number; doctor?: number }; takeBring?: () => Bring | null } = {}) {
  const root = await realpath(await scratch());
  const data = join(root, "home");
  const parent = join(root, "Fyso");
  const scripts = join(root, "windows");
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, "Install-FysoNativeTools.ps1"), "");
  const { spawn, calls } = fakeSpawn(join(root, "record.json"), overrides.codes);
  const mise: string[] = [];
  const views: CreateView[] = [];
  const creator = new Creator({
    dataDir: data,
    resources: join(root, "nowhere"),
    lang: "es",
    source: { source: "gh:fyso-dev/agentic-framework", ref: "main", dev: false },
    platform: "win32",
    path: async () => "",
    hostFacts: null,
    distribution: null,
    defaultFolder: parent,
    chooseFolder: async () => null,
    confirmRemove: async () => true,
    trash: async () => {},
    mise: async (place, task) => (mise.push(`${task} ${place.folder} ${place.distribution ?? "native"}`), 0),
    spawn,
    onRegistered: async () => {},
    onChange: (view) => views.push(view),
    ...(takeBring ? { takeBring } : {}),
    native: { template: NATIVE_TEMPLATE, scripts, facts: null, openDocs: async () => {}, blockFree: async () => true, ...overrides },
  });
  const waitFor = async (kind: CreateView["kind"]) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const view = creator.view();
      if (view.kind === kind && !(view.kind === "partial" && view.busy)) return view;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no ${kind} view; last ${JSON.stringify(creator.view())}`);
  };
  return { creator, root, data, parent, calls, mise, views, waitFor };
}

test("on Windows a finished install is registered on this machine, with no WSL distribution", async () => {
  const h = await nativeHarness();
  const view = h.creator.view();
  assert.ok(view.kind === "form" && view.windowsNative, "the form says it is native Windows");
  await h.creator.command({ kind: "start", origin: "local", form });
  await h.waitFor("done");
  const [environment] = (await readRegistry(h.data)).environments;
  assert.deepEqual(
    { name: environment?.name, folder: environment?.folder, port: environment?.port, distribution: environment?.distribution },
    { name: "Mi Proyecto", folder: join(h.parent, "mi-proyecto"), port: 8400, distribution: undefined },
  );
  assert.ok(h.views.some((v) => v.kind === "running" && v.windowsNative), "the running view says it is native Windows");
  assert.equal(await readPending(h.data), null);
});

/** A stand-in for the Biz step: records calls; `exit` is how the extension install ends. */
function nativeBring(exit: number) {
  const calls: string[] = [];
  const value: Bring = {
    origin: { kind: "biz", bizUrl: "http://127.0.0.1:3000", organization: "acme", organizationName: "Acme", account: null, projectId: null, projectName: null } as Bring["origin"],
    connect: async (folder) => (calls.push(`connect ${folder}`), { cancel: () => {}, exited: Promise.resolve(exit) }),
    release: async () => void calls.push("release"),
  };
  return { value, calls };
}

test("on Windows a Fyso Business environment gets its connection step after the install, then is registered with its origin", async () => {
  const b = nativeBring(0);
  const h = await nativeHarness({ takeBring: () => b.value });
  await h.creator.command({ kind: "start", origin: "biz", form });
  await h.waitFor("done");
  const folder = join(h.parent, "mi-proyecto");
  assert.deepEqual(b.calls, [`connect ${folder}`, "release"]);
  assert.ok(h.views.some((v) => v.kind === "running" && v.stage === "connecting" && v.windowsNative), "the progress shows the Biz stage");
  const [environment] = (await readRegistry(h.data)).environments;
  assert.equal(environment?.origin.kind, "biz");
  assert.equal(environment?.distribution, undefined);
});

test("on Windows a failed connection step leaves a stopped partial install, and a failed install never connects", async () => {
  const failing = nativeBring(1);
  const h = await nativeHarness({ takeBring: () => failing.value });
  await h.creator.command({ kind: "start", origin: "biz", form });
  const view = await h.waitFor("partial");
  assert.ok(view.kind === "partial" && view.phase === "extension");
  assert.equal((await readRegistry(h.data)).environments.length, 0);
  const unused = nativeBring(0);
  const doctor = await nativeHarness({ codes: { doctor: 1 }, takeBring: () => unused.value });
  await doctor.creator.command({ kind: "start", origin: "biz", form });
  await doctor.waitFor("partial");
  assert.deepEqual(unused.calls, ["release"], "never connected, so the grant is given back");
  const none = await nativeHarness({ takeBring: () => null });
  await none.creator.command({ kind: "start", origin: "biz", form });
  const refused = await none.waitFor("form");
  assert.ok(refused.kind === "form" && refused.error?.kind === "biz-expired");
});

test("on Windows a doctor failure leaves a stopped project to resume, stopped natively", async () => {
  const h = await nativeHarness({ codes: { doctor: 1 } });
  await h.creator.command({ kind: "start", origin: "local", form });
  const view = await h.waitFor("partial");
  assert.ok(view.kind === "partial" && view.canResume && view.phase === "doctor");
  assert.equal(h.mise[0], `down ${join(h.parent, "mi-proyecto")} native`);
  assert.equal((await readRegistry(h.data)).environments.length, 0);
});

test("on Windows the preflight speaks of Windows 11, disk, internet and ports, before anything is created", async () => {
  const lacking = await nativeHarness({ facts: async () => ({ build: 19045, freeBytes: 1024, internet: false }) });
  await lacking.creator.command({ kind: "start", origin: "local", form });
  assert.deepEqual(lacking.creator.view(), {
    kind: "form", folder: lacking.parent, devSource: null, windowsNative: true,
    error: { kind: "prerequisites", missing: ["windows11", "disk", "internet"], fix: "windows" },
  });
  const full = await nativeHarness({ blockFree: async () => false });
  await full.creator.command({ kind: "start", origin: "local", form });
  const error = full.creator.view();
  assert.deepEqual(error.kind === "form" && error.error, { kind: "prerequisites", missing: ["ports"], fix: "windows" });
  assert.equal(full.calls.length + lacking.calls.length, 0, "nothing ran");
});

test("a project task that never answers is stopped and fails, so the window never waits forever", async () => {
  const root = await realpath(await scratch());
  const events: InstallEvent[] = [];
  const spawn = (command: string, args: readonly string[], options: SpawnOptions) =>
    nodeSpawn(process.execPath, ["-e", args[2] === "up" ? "setTimeout(() => {}, 60000)" : `console.log(${JSON.stringify(`${tools.git}\n${tools.mise}`)})`], { ...options, cwd: undefined });
  const run = await runNativeInstall({
    form, target: { ...target, folder: root }, template: NATIVE_TEMPLATE, dataDir: root, log: join(root, "create.log"), onEvent: (e) => events.push(e), spawn, script: (n) => n,
    steps: (t, tl) => taskSteps(t, tl).map((s) => ({ ...s, timeoutMs: 300 })),
  });
  assert.equal(await run.exited, 124);
  assert.deepEqual(events.at(-2), { kind: "step-failed", step: "start" });
  assert.match(await readFile(join(root, "create.log"), "utf8"), /\[start\] no answer after 0 minutes: stopped/);
});

test("a project gets the account's name as its Git identity only when Git has none", async () => {
  const asked: string[][] = [];
  await ensureGitIdentity("C:\\p", {}, async (args) => (asked.push(args), { code: args.length === 4 ? 1 : 0, out: "" }));
  assert.deepEqual(asked.map((a) => a.slice(2, 4)), [["config", "user.name"], ["config", "user.name"], ["config", "user.email"], ["config", "user.email"]]);
  assert.match(asked[3]![4]!, /@localhost\.local$/);
  const kept: string[][] = [];
  await ensureGitIdentity("C:\\p", {}, async (args) => (kept.push(args), { code: 0, out: "" }));
  assert.equal(kept.length, 2, "an identity Git already has is kept");
});
