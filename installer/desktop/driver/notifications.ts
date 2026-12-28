// Live check of the system notifications (src/notices/, src/main/notifications.ts), on Linux: the
// app runs from this checkout against an isolated FYSO_HOME with one Fyso Business environment made
// of files, whose sockets and gateway this driver answers. Nothing is installed and nobody signs in.
// The desktop is a stand-in too (fake-notification-daemon.py), so run it on a private session bus and
// a virtual screen, where no window or notification reaches the person's own desktop:
//
//   XDG_RUNTIME_DIR=$(mktemp -d) dbus-run-session -- xvfb-run -a node driver/notifications.ts
//
// It proves what the unit tests cannot: a notification really reaches the desktop, its click opens
// the right page of the panel, signed in, and without loading it again when it is already there.
// Needs Python with GLib's bindings (python3-gi). Prints its evidence; exits 1 when a check fails.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { _electron as electron } from "playwright-core";
import { bizSocket } from "../src/environments/access.ts";
import { socketPath } from "../src/environments/project.ts";
import { canonicalFolder } from "../src/registry/legacy.ts";
import { addEnvironment, type Environment, type PortBase } from "../src/registry/model.ts";
import { newEnvironmentId, updateRegistry } from "../src/registry/store.ts";
import { appLaunch, exists, log, sandboxFlags, sleep } from "./helpers.ts";
import { menuText, trayClick, trayIcon, trayItem, trayMenu } from "./tray.ts";

assert.equal(process.platform, "linux", "this driver stands in for a Linux desktop");
const home = await realpath(await mkdtemp(join(tmpdir(), "fyso-notifications-")));
const port = Number(process.env.FYSO_LIVE_PORT ?? 19640) as PortBase;
const slug = `notices${process.pid}`;
const stack = socketPath(slug, port);
const biz = bizSocket(port);
for (const socket of [stack, biz]) assert.equal(await exists(socket), false, `something already runs on port ${port}; set FYSO_LIVE_PORT`);
const panel = `http://panel.${slug}-${port}.localhost:${port}`;
const PAGE = "#/extensions/biz/colaboracion";
const HILO = "0f8fad5b-d9cb-469f-a165-70867728950e";
const OTHER = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

// The desktop.
type Shown = { kind: "shown"; id: number; title: string; body: string; urgency: number | null };
type Said = Shown | { kind: "closed"; id: number } | { kind: "badge"; properties: unknown } | { kind: "ready" };
const said: Said[] = [];
const desktop = spawn("python3", [join(import.meta.dirname, "fake-notification-daemon.py")], { stdio: ["pipe", "pipe", "inherit"] });
createInterface({ input: desktop.stdout }).on("line", (line) => said.push(JSON.parse(line) as Said));
const ready = await Promise.race([once(desktop.stdout, "data").then(() => true), once(desktop, "exit").then(() => false)]);
assert.ok(ready, "this session bus already has a desktop: use dbus-run-session");
const shown = () => said.filter((s): s is Shown => s.kind === "shown");
const closed = (id: number) => said.some((s) => s.kind === "closed" && s.id === id);
const click = (n: Shown) => desktop.stdin.write(`click ${n.id}\n`);
async function until<T>(what: string, check: () => T | Promise<T>, timeoutMs = 25_000): Promise<NonNullable<T>> {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline; await sleep(100)) {
    const value = await check();
    if (value) return value;
  }
  throw new Error(`timed out waiting for ${what}`);
}
/** The next notification after the ones already seen. */
let seen = 0;
const next = async (what: string) => {
  const n = await until(what, () => shown()[seen]);
  seen++;
  return n;
};

// The environment: its stack, its extension and its gateway.
type Aviso = { clave: string; marca: string; tipo: string; hilo: string | null; titulo: string; persona: string | null; cuantos: number };
const aviso = (clave: string, more: Partial<Aviso> = {}): Aviso => ({ clave, marca: "1", tipo: "consulta", hilo: HILO, titulo: `Asunto ${clave}`, persona: "Bruno", cuantos: 1, ...more });
let avisos: Aviso[] = [aviso("uno"), aviso("dos")];
let signedIn = false;
let loads = 0;
/** The panel's next load gets no answer. */
let stalled: "no" | "next" | "now" = "no";
let reads = 0;
const servers: Server[] = [];
async function serve(at: string | number, reply: (path: string, headers: Record<string, unknown>) => { status?: number; type?: string; body: string; stall?: boolean }): Promise<Server> {
  const server = createServer((req, res) => {
    const { status = 200, type = "application/json", body, stall } = reply(req.url ?? "", req.headers);
    if (!stall) res.writeHead(status, { "Content-Type": type }).end(body);
  });
  await new Promise<void>((resolve) => (typeof at === "number" ? server.listen(at, "127.0.0.1", resolve) : server.listen(at, resolve)));
  servers.push(server);
  return server;
}
const stackServer = await serve(stack, () => ({ body: JSON.stringify({ data: [{ name: "caddy", status: "Running", is_ready: "Ready", exit_code: 0 }] }) }));
const bizServer = await serve(biz, (path) => {
  if (path === "/access") return { body: '{"access":"connected"}' };
  if (path !== "/colaboracion/avisos") return { status: 404, body: "" };
  reads++;
  return { body: JSON.stringify({ disponible: true, yo: "ana", pendientes: avisos.length, avisos }) };
});
await serve(port, (path, headers) => {
  if (path === "/.well-known/fyso-auth") return { body: '{"mode":"managed"}' };
  if (path === "/api/ext/biz/profile/status") {
    signedIn = true;
    return { body: '{"connected":true}' };
  }
  if (path === "/" && headers["sec-fetch-dest"] === "document") {
    loads++;
    if (stalled === "next") {
      stalled = "now";
      return { body: "", stall: true };
    }
  }
  return path === "/" ? { type: "text/html", body: "<!doctype html><title>Panel</title><h1>Panel</h1>" } : { body: "{}" };
});

await mkdir(join(home, "project"));
const folder = (await canonicalFolder(join(home, "project")))!;
await writeFile(join(folder, ".copier-answers.yml"), `project_slug: ${slug}\n`);
const environment: Environment = {
  id: newEnvironmentId(), name: "Notices", folder, port,
  origin: { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme", organizationName: null, account: null, projectId: null, projectName: null },
};
await updateRegistry(home, (r) => addEnvironment(r, environment));

const { flags } = await sandboxFlags();
const env: Record<string, string> = { ...(process.env as Record<string, string>), FYSO_HOME: home, XDG_STATE_HOME: join(home, "state"), FYSO_LANG: "es" };
// The virtual screen is X11's; a Wayland session of the person's must not get the window.
delete env.WAYLAND_DISPLAY;
const app = await electron.launch({
  ...appLaunch([...flags, "--ozone-platform=x11", "--js-flags=--expose-gc"]),
  env,
  timeout: 30_000,
});
let output = "";
for (const stream of [app.process().stdout, app.process().stderr]) stream?.on("data", (chunk: Buffer) => (output += chunk.toString()));
const panelUrl = () => app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().map((w) => w.getURL()).find((u) => u.startsWith(origin)) ?? null, panel);
const inPanel = (script: string) =>
  app.evaluate(({ webContents }, [origin, code]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(origin!))!.executeJavaScript(code!), [panel, script]);
const at = (hash: string) => until(`the panel at ${hash}`, async () => (await panelUrl()) === `${panel}/${hash}`);
const rounds = async (n: number) => {
  const from = reads;
  await until(`${n} more readings`, () => reads >= from + n);
  await sleep(300);
};
const evidence: Record<string, unknown> = {};
let failed = true;
try {
  const window = await app.firstWindow();
  await window.waitForSelector('#list[data-ready="true"]', { state: "attached" });

  const summary = await next("the summary of the first reading");
  assert.equal(summary.title, "Tenés 2 avisos en Colaboración");
  assert.equal(await app.evaluate(({ app: a }) => a.getBadgeCount()), 2);

  // Someone else's words arrive as text: no markup for the desktop to read, and no content of messages.
  avisos = [...avisos, aviso("tres", { titulo: '<a href="https://evil.test">Precio</a>' })];
  const direct = await next("a notification of its own");
  assert.equal(direct.title, "Bruno te hizo una consulta");
  assert.match(direct.body, /Precio/);
  assert.doesNotMatch(direct.body, /[<>]/);
  assert.equal(await panelUrl(), null, "nothing opens by itself");

  // The app lives in the tray: the window is hidden, and the notification outlived a collection.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.hide();
    (globalThis as unknown as { gc: () => void }).gc();
  });
  click(direct);
  await at(`${PAGE}?hilo=${HILO}`);
  assert.ok(signedIn, "the panel's sign-in was asked first");
  await until("the window", () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible()));
  assert.equal(loads, 1);

  // The panel is open somewhere else, with something half done: the next click only moves it.
  await inPanel("window.draft = 'kept'; location.hash = '#/apps'; undefined");
  avisos = [aviso("cuatro", { hilo: OTHER, tipo: "sala" })];
  const room = await next("a notification of a room");
  assert.ok(closed(summary.id), "what the summary told was read");
  click(room);
  await at(`${PAGE}?hilo=${OTHER}`);
  assert.deepEqual([await inPanel("window.draft"), loads], ["kept", 1], "the page was not loaded again");

  // Clicked while the panel is stuck loading: it is loaded again, and there.
  stalled = "next";
  await inPanel("setTimeout(() => location.reload()); undefined");
  await until("a stuck load", () => stalled === "now");
  avisos = [...avisos, aviso("nueve")];
  click(await next("a notification while it loads"));
  await at(`${PAGE}?hilo=${HILO}`);
  await until("the panel's page", () => app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(origin))!.getTitle() === "Panel", panel));
  assert.equal(loads, 3);

  // More under the same key takes its place; something else is another one.
  avisos = [aviso("cuatro", { hilo: OTHER, tipo: "sala", marca: "2", cuantos: 2 })];
  const more = await next("the room again");
  assert.deepEqual([more.title, more.urgency === 0], ["2 mensajes nuevos en una sala, el último de Bruno", false], "GNOME shows no banner for low urgency");
  avisos = [aviso("cuatro", { hilo: OTHER, tipo: "sala", marca: "3", cuantos: 3 })];
  const replaced = await next("the room replaced");
  assert.ok(closed(more.id));
  avisos = [];
  await until("read notices to close", () => closed(replaced.id));
  await until("no number", async () => (await app.evaluate(({ app: a }) => a.getBadgeCount())) === 0);

  // The tray's checkbox, kept in a file of its own.
  const tray = await trayItem(app.process().pid!);
  const box = (label: string) => label === "Mostrar notificaciones";
  evidence.tray = menuText(await trayMenu(tray));
  const plain = await trayIcon(tray);
  await trayClick(tray, box);
  await until("the choice to be kept", async () => (await readFile(join(home, "chromium", "notifications.json"), "utf8").catch(() => "")) === '{"enabled":false}');
  assert.equal(await until("the menu", async () => (await trayMenu(tray)).find((e) => box(e.label) && !e.checked)).then((e) => e.checked), false);
  assert.equal(await exists(join(home, "chromium", "appearance.json")), false, "the appearance preference is not touched");
  avisos = [aviso("cinco")];
  await rounds(3);
  assert.equal(shown().length, seen, "switched off, nothing shows");
  assert.equal(await app.evaluate(({ app: a }) => a.getBadgeCount()), 1, "the number goes on");
  assert.notEqual(await trayIcon(tray), plain, "the tray icon carries the number");
  await trayClick(tray, box);
  await rounds(2);
  assert.equal(shown().length, seen, "what passed while it was off does not come back");

  // Clicked right as its environment stops: the app shows its list and goes on.
  avisos = [aviso("seis", { hilo: null, tipo: "revisar", persona: null })];
  const last = await next("a notification of the person's bot");
  assert.equal(last.title, "Tu bot dejó algo para que revises");
  for (const server of [stackServer, bizServer]) {
    server.closeAllConnections();
    server.close();
  }
  await until("the environment to stop", () => window.locator(`article[data-env-id="${environment.id}"] [data-state="stopped"]`).count());
  click(last);
  await until("the list", () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.contentView.children.length === 0));
  assert.doesNotMatch(output, /Unhandled|TypeError|notification .*:/);
  assert.equal(loads, 3);

  evidence.notifications = shown().map(({ title, body }) => ({ title, body }));
  evidence.launcherSignals = said.filter((s) => s.kind === "badge").length;
  failed = false;
} finally {
  await app.close().catch(() => {});
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  desktop.stdin.end();
  if (failed) console.error(output, said);
  await rm(home, { recursive: true, force: true });
}
console.log(JSON.stringify(evidence, null, 2));
log("PASS notifications");
