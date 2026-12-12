// What the live drivers (live.ts for F2, create.ts for F3) share: host facts, the window's
// environment rows, and the panel behind its login, reached through the project's gateway.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdir, readFile, readlink, stat, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { ElectronApplication, Page } from "playwright-core";
import { answers } from "../src/registry/legacy.ts";
import { PORT_BLOCK_SIZE, type Environment } from "../src/registry/model.ts";
import { readProjectInfo } from "../src/environments/project.ts";
import { localFolder } from "../src/environments/wsl.ts";

export const run = promisify(execFile);
export const appRoot = join(import.meta.dirname, "..");
export const repo = join(appRoot, "..", "..");
/**
 * FYSO_LIVE_APP: a packaged executable (the AppImage, or /opt/Fyso/fyso from the .deb) to drive
 * instead of this checkout's sources. Its evidence goes to a packaged/ folder beside the rest.
 */
export const packagedApp = process.env.FYSO_LIVE_APP || null;
export const evidence = join(repo, "artifacts", "delivery-evidence", "desktop-app", ...(packagedApp ? ["packaged"] : []));
/** This checkout's Electron; also the bare screen capturer of the tray check, never the app under test. */
const electronBinary = process.platform === "darwin" ? join("Electron.app", "Contents", "MacOS", "Electron") : process.platform === "win32" ? "electron.exe" : "electron";
export const devElectron = join(appRoot, "node_modules", "electron", "dist", electronBinary);
export const executablePath = packagedApp ?? devElectron;
/**
 * How Playwright opens the app. A package knows its own sources and runs from wherever a person
 * starts it; the dev Electron is given this folder. Playwright adds --no-sandbox on Linux unless
 * told otherwise, which a package refuses.
 */
export function appLaunch(flags: readonly string[]): { executablePath: string; args: string[]; cwd: string; chromiumSandbox: boolean } {
  return packagedApp
    ? { executablePath, args: [...flags], cwd: homedir(), chromiumSandbox: true }
    : { executablePath, args: [...flags, appRoot], cwd: appRoot, chromiumSandbox: false };
}

export function required(name: string, header: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required (see the header of ${header})`);
  return value;
}

export const log = (line: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);

/** Replace machine paths (longest first) and secrets in what goes into evidence files. */
export function scrubber(replacements: Record<string, string>): (value: unknown) => unknown {
  const pairs = Object.entries({ ...replacements, [homedir()]: "~" }).sort((a, b) => b[0].length - a[0].length);
  return (value) => {
    let text = JSON.stringify(value);
    for (const [from, to] of pairs) if (from) text = text.replaceAll(from, to);
    return JSON.parse(text);
  };
}

export async function sandboxFlags(): Promise<{ flags: string[]; label: string }> {
  // A package refuses --no-sandbox; whether the sandbox really runs is checked on its processes.
  if (packagedApp) return { flags: [], label: "on (packaged app)" };
  const sandbox = await stat(join(appRoot, "node_modules", "electron", "dist", "chrome-sandbox"));
  const rootSuid = sandbox.uid === 0 && (sandbox.mode & 0o4755) === 0o4755;
  return rootSuid ? { flags: [], label: "on" } : { flags: ["--no-sandbox"], label: "off (chrome-sandbox not root-owned 4755; --no-sandbox)" };
}

/**
 * Whether Chromium's OS sandbox runs in the app whose main process is `mainPid`: no process of
 * the app carries --no-sandbox, and each renderer lives in its own user namespace under a
 * seccomp filter (the namespace sandbox; Seccomp 2 is filter mode). Linux only.
 */
export async function chromiumSandboxProof(mainPid: number): Promise<Record<string, unknown>> {
  const parent = new Map<number, number>();
  for (const name of await readdir("/proc")) {
    if (!/^\d+$/.test(name)) continue;
    const stat = await readFile(`/proc/${name}/stat`, "utf8").catch(() => "");
    const ppid = Number(/^\d+ \(.*\) \S+ (\d+)/.exec(stat)?.[1] ?? 0);
    if (ppid) parent.set(Number(name), ppid);
  }
  const inApp = (pid: number): boolean => {
    for (let p = pid; p > 1; p = parent.get(p) ?? 0) if (p === mainPid) return true;
    return false;
  };
  const pids = [...parent.keys()].filter(inApp).sort((a, b) => a - b);
  const mainNs = await readlink(`/proc/${mainPid}/ns/user`);
  const processes = [];
  for (const pid of pids) {
    // Chromium rewrites its children's titles into one space-separated string.
    const argv = (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).split(/[\0 ]/);
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(() => "");
    processes.push({
      type: argv.find((a) => a.startsWith("--type="))?.slice(7) ?? (pid === mainPid ? "browser" : argv[0]?.split("/").pop() ?? "?"),
      noSandboxFlag: argv.includes("--no-sandbox"),
      ownUserNamespace: (await readlink(`/proc/${pid}/ns/user`).catch(() => mainNs)) !== mainNs,
      seccomp: Number(/^Seccomp:\s+(\d+)/m.exec(status)?.[1] ?? -1),
    });
  }
  const renderers = processes.filter((p) => p.type === "renderer");
  return {
    anyNoSandboxFlag: processes.some((p) => p.noSandboxFlag),
    renderers: renderers.length,
    renderersSandboxed: renderers.length > 0 && renderers.every((r) => r.ownUserNamespace && r.seccomp === 2),
    processes,
  };
}

export async function listeners(first: number): Promise<number[]> {
  const { stdout } = await run("ss", ["-ltnH"]);
  const ports = stdout
    .split("\n")
    .map((line) => Number(line.trim().split(/\s+/)[3]?.split(":").pop()))
    .filter((p) => p >= first && p < first + PORT_BLOCK_SIZE);
  return [...new Set(ports)].sort();
}

export async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Continue after engine detection, using the signed-out option when the selected engine is unavailable.
 * Changing the engine from an existing form returns to that form.
 */
export async function passEngineStep(
  page: Page,
  engine: "claude" | "codex" | "pi" = "claude",
  next: "choice" | "form" = "choice",
): Promise<void> {
  await page.waitForSelector(`#engine-step:not([hidden]) .engine-row[data-engine="${engine}"]:not([data-state="checking"])`, { timeout: 60_000 });
  await page.check(`input[name="engine-pick"][value="${engine}"]`);
  await page.click((await page.locator("#engine-continue").isEnabled()) ? "#engine-continue" : "#engine-anyway");
  await page.waitForSelector(next === "choice" ? "#new-choice" : "#create-form", { timeout: 5000 });
}

export const row = (page: Page, id: string) => page.locator(`article[data-env-id="${id}"]`);
export const stateOf = (page: Page, id: string) => row(page, id).locator("[data-state]").getAttribute("data-state");

/** Poll the window until the environment shows `want`; returns every state seen on the way. */
export async function waitState(page: Page, id: string, want: string, timeoutMs: number): Promise<{ seen: string[]; ms: number }> {
  const t0 = performance.now();
  const seen: string[] = [];
  for (;;) {
    const state = await stateOf(page, id);
    if (state && seen.at(-1) !== state) seen.push(state);
    if (state === want) return { seen, ms: Math.round(performance.now() - t0) };
    if (state === "failed") throw new Error(`state failed while waiting for ${want}: ${seen.join(" > ")}`);
    if (performance.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${want}: ${seen.join(" > ")}`);
    await sleep(250);
  }
}

export type Reply = { status: number; headers: Record<string, string | string[] | undefined>; body: string };

export function http(port: number, host: string, path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path, method: init.method ?? "GET", headers: { Host: `${host}:${port}`, ...init.headers }, timeout: 10_000 },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(init.body);
  });
}

/**
 * "Copy password" on the done screen of a create: the generated panel password, as the app put
 * it in the clipboard (the page only says it was copied).
 */
export async function copyDonePassword(app: ElectronApplication, page: Page): Promise<string> {
  await app.evaluate(({ clipboard }) => clipboard.writeText(""));
  await page.click("#create-copy-password");
  let copied = "";
  for (const deadline = Date.now() + 60_000; !copied && Date.now() < deadline; await sleep(200)) copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.equal(await page.getAttribute("#create-done-copied", "data-copy"), "copied");
  return copied;
}

/** The panel refuses an anonymous browser, signs in with the panel user, then serves the SPA. */
export async function panelBehindLogin(environment: Environment, password: string): Promise<Record<string, unknown>> {
  const info = await readProjectInfo(environment);
  const url = new URL(info.panelUrl);
  const domain = url.hostname.replace(/^panel\./, "");
  const browser = { "User-Agent": "Mozilla/5.0 Chrome/130.0.0.0", Accept: "text/html" };
  const anonymous = await http(environment.port, url.hostname, "/", { headers: browser });
  const user = answers(await readFile(join(localFolder(environment), ".copier-answers.yml"), "utf8")).get("admin_user") || "admin";
  const login = await http(environment.port, `auth.${domain}`, "/api/user/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: user, password }),
  });
  const cookies = ([] as string[]).concat(login.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]).join("; ");
  const signedIn = await http(environment.port, url.hostname, "/", { headers: { ...browser, Cookie: cookies } });
  const title = /<title>([^<]*)<\/title>/.exec(signedIn.body)?.[1] ?? null;
  return { panelUrl: info.panelUrl, anonymousStatus: anonymous.status, loginStatus: login.status, signedInStatus: signedIn.status, signedInTitle: title };
}

/**
 * FYSO_LIVE_CONFINE: `on` (default) runs the app and the new projects as a person gets them,
 * preflight and confinement included. `off` is for a host without bubblewrap, socat or
 * unprivileged user namespaces (development only, said in the evidence): the app runs with
 * FYSO_DESKTOP_SKIP_PREFLIGHT=1 and the driver writes FYSO_CONFINE=off into each new project's
 * mise.local.toml as soon as Copier generated it (the F0 prototype's mechanism). The app
 * itself never does either.
 */
export const confineMode = process.env.FYSO_LIVE_CONFINE === "off" ? "off" : "on";
// The create and Biz drivers keep confined runs apart from the earlier unconfined ones.
export const runEvidence = join(evidence, ...(confineMode === "on" ? ["confined"] : []));

/** With FYSO_LIVE_CONFINE=off, write FYSO_CONFINE=off into each new project under `parent`; otherwise nothing. */
export function confineOff(parent: string): { stop: () => Promise<string[]> } {
  if (confineMode === "on") return { stop: async () => [] };
  const wrote: string[] = [];
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      const entries = (await exists(parent)) ? await readdir(parent) : [];
      for (const name of entries) {
        const project = join(parent, name);
        if (wrote.includes(project)) continue;
        if ((await exists(join(project, ".copier-answers.yml"))) && !(await exists(join(project, ".git")))) {
          await writeFile(join(project, "mise.local.toml"), '[env]\nFYSO_CONFINE = "off"\n');
          wrote.push(project);
        }
      }
      await sleep(100);
    }
  })();
  return { stop: async () => ((stopped = true), await loop, wrote) };
}

/**
 * Who serves each port of a running project (D93): the listening program, whether a `bwrap`
 * is among its ancestors, whether it lives in another user namespace than this driver, its
 * FYSO_CONFINED, and which of the host's /tmp/fyso-* sockets it can see. Linux only.
 */
export async function listenerConfinement(ports: number[]): Promise<Record<string, unknown>[]> {
  const { stdout } = await run("ss", ["-ltnpH"]);
  const hostSockets = (await readdir("/tmp")).filter((n) => n.startsWith("fyso-") && n.endsWith(".sock")).sort();
  const ours = await readlink("/proc/self/ns/user");
  const parentOf = async (pid: number) => Number(/^\d+ \(.*\) \S+ (\d+)/.exec(await readFile(`/proc/${pid}/stat`, "utf8").catch(() => ""))?.[1] ?? 0);
  const comm = async (pid: number) => (await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim();
  const out = [];
  for (const port of ports) {
    const line = stdout.split("\n").find((l) => l.trim().split(/\s+/)[3]?.endsWith(`:${port}`));
    const pid = Number(/pid=(\d+)/.exec(line ?? "")?.[1] ?? 0);
    if (!pid) {
      out.push({ port, listener: null });
      continue;
    }
    let bwrapAncestor = false;
    for (let p = await parentOf(pid); p > 1; p = await parentOf(p)) bwrapAncestor ||= (await comm(p)) === "bwrap";
    const environ = (await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "")).split("\0");
    const seen = await readdir(`/proc/${pid}/root/tmp`).catch(() => [] as string[]);
    out.push({
      port,
      listener: await comm(pid),
      bwrapAncestor,
      otherUserNamespace: (await readlink(`/proc/${pid}/ns/user`).catch(() => ours)) !== ours,
      FYSO_CONFINED: environ.find((e) => e.startsWith("FYSO_CONFINED="))?.slice(14) ?? null,
      // Started from an AppImage, nothing may point inside its mount, which goes away on quit.
      appImageEnv: environ.filter((e) => /^(APPDIR|APPIMAGE)=/.test(e) || e.includes("/.mount_")).map((e) => e.split("=")[0]),
      hostSocketsMissingInside: hostSockets.filter((n) => !seen.includes(n)),
    });
  }
  return out;
}

/**
 * That a running project is really confined, not just missing FYSO_CONFINE=off: what doctor's
 * selftest said, nothing turning it off in the project, the app's preflight not skipped, and
 * Dagu (port+1) and OpenMausBot (port+4) served from inside a sandbox while Caddy (port) is not.
 * Asserted with FYSO_LIVE_CONFINE=on; recorded either way.
 */
export async function confinementProof(folder: string, port: number, state: string, doctorOut: string, appOutput: string): Promise<Record<string, unknown>> {
  const env = { ...process.env, XDG_STATE_HOME: state };
  const [caddy, dagu, omb] = await listenerConfinement([port, port + 1, port + 4]);
  const denied = await run("grep", ["-rlE", "EACCES|EPERM|Permission denied|Operation not permitted", join(folder, ".data", "logs")]).then(
    (o) => o.stdout.split("\n").filter(Boolean),
    () => [] as string[],
  );
  const proof = {
    doctorLine: doctorOut.split("\n").find((l) => /OMB and Dagu/.test(l))?.trim() ?? null,
    miseLocalToml: await exists(join(folder, "mise.local.toml")),
    FYSO_CONFINE: (await run("mise", ["exec", "--", "printenv", "FYSO_CONFINE"], { cwd: folder, env }).catch(() => ({ stdout: "" }))).stdout.trim(),
    preflightSkippedByApp: appOutput.includes("FYSO_DESKTOP_SKIP_PREFLIGHT=1"),
    listeners: { caddy, dagu, omb },
    logsWithPermissionErrors: denied,
  };
  if (confineMode === "on") {
    assert.match(proof.doctorLine ?? "", /✓ OMB and Dagu confined to /, "doctor's confinement selftest did not pass");
    assert.equal(proof.miseLocalToml, false, "the project has a mise.local.toml");
    assert.equal(proof.FYSO_CONFINE, "strict");
    assert.equal(proof.preflightSkippedByApp, false, "the app skipped its preflight");
    for (const [name, l] of Object.entries({ caddy, dagu, omb })) assert.deepEqual(l?.appImageEnv ?? [], [], `${name} inherited the AppImage's environment`);
    for (const [name, l] of Object.entries({ dagu, omb })) {
      assert.ok(l?.bwrapAncestor && l.otherUserNamespace && l.FYSO_CONFINED, `${name} is not served from a sandbox: ${JSON.stringify(l)}`);
    }
    assert.ok(caddy?.listener && !caddy.bwrapAncestor, "Caddy should run unconfined (by design)");
  }
  return proof;
}
