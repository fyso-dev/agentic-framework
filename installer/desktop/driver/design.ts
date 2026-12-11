// Screenshots of every view of the window in both themes, at the minimum window size and at
// 1920 px wide, for artifacts/delivery-evidence/desktop-app/design/. The app runs from this
// checkout against an empty, isolated FYSO_HOME; each view's state is pushed from the main
// process over the window's own channels (fyso:snapshot, fyso:create-view, fyso:biz-view), so
// the real preload, renderer and stylesheet draw recorded state. Nothing here ships.
//
//   FYSO_LIVE_WORKSPACE  disposable folder for FYSO_HOME and XDG_STATE_HOME
//   FYSO_LIVE_APP        a packaged executable instead of this checkout: the list and the form
//                        only, into design/packaged/, to prove the package carries its assets
//
// Run it under dbus-run-session so the app finds no tray and leaves the desktop alone; the
// fixtures say traySupported where the notice is not the point. Fyso Business is pointed at an
// address the app refuses (FYSO_BIZ_URL), so choosing it never reaches a network or a browser.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron, type ElectronApplication, type Page } from "playwright-core";
import type { BizView, CreateView, EnginesView, EnvironmentView, Snapshot } from "../src/shared/api.ts";
import { appLaunch, log, packagedApp, repo, required, sandboxFlags } from "./helpers.ts";

const workspace = await realpath(required("FYSO_LIVE_WORKSPACE", "driver/design.ts"));
const out = join(repo, "artifacts", "delivery-evidence", "desktop-app", "design", ...(packagedApp ? ["packaged"] : []));
await mkdir(out, { recursive: true });

// --- Recorded state ---

const base = { folder: "~/Fyso/proyecto", log: "~/Fyso/proyecto/.data/logs/up.log", miseMissing: false, organization: null, access: null, signIn: "password" as const, claude: null };
const can = (state: string) => ({ start: state === "stopped" || state === "failed", stop: state === "running", openPanel: state === "running", remove: state !== "starting" && state !== "stopping" });
const env = (e: Partial<EnvironmentView> & Pick<EnvironmentView, "id" | "name" | "port" | "state">): EnvironmentView =>
  ({ ...base, origin: "local", can: can(e.state), ...e }) as EnvironmentView;
const biz = (slug: string, name: string) => ({ origin: "biz" as const, organization: { slug, name } });

const environments: EnvironmentView[] = [
  env({ id: "a", name: "Mi proyecto", port: 8420, state: "running" }),
  env({ id: "b", name: "Clínica Norte", port: 8440, state: "running", ...biz("clinica-norte", "Clínica Norte"), access: "connected" }),
  env({ id: "c", name: "Estudio contable", port: 8460, state: "starting", ...biz("estudio", "Estudio Pérez & Asociados"), access: "checking" }),
  env({ id: "d", name: "Logística Sur", port: 8480, state: "running", ...biz("logistica", "Logística Sur"), access: "no-access" }),
  env({ id: "e", name: "Ventas", port: 8500, state: "running", ...biz("ventas", "Ventas"), access: "revoked" }),
  env({ id: "f", name: "Soporte", port: 8520, state: "running", ...biz("soporte", "Soporte"), access: "unreachable" }),
  env({ id: "j", name: "Mesa de ayuda", port: 8600, state: "running", ...biz("mesa", "Mesa de ayuda"), access: "not-connected" }),
  env({ id: "k", name: "Equipo de ventas", port: 8620, state: "running", claude: "not-connected" }),
  env({ id: "l", name: "Entorno de 2025", port: 8640, state: "stopped", claude: "needs-update" }),
  env({ id: "g", name: "Prototipo de agentes de atención al cliente con un nombre muy largo para ver cómo se corta", port: 8540, state: "stopped" }),
  env({ id: "h", name: "Pruebas", port: 8560, state: "failed" }),
  env({ id: "i", name: "Archivo viejo", port: 8580, state: "missing", folder: "~/Proyectos/clientes/2024/archivo-viejo-con-una-ruta-bastante-larga/entorno" }),
];
const snapshot = (over: Partial<Snapshot> = {}): Snapshot => ({ environments, traySupported: true, error: null, ...over });

const form = (over: Partial<Extract<CreateView, { kind: "form" }>> = {}): CreateView => ({ kind: "form", folder: "~/Fyso/mi-proyecto", devSource: null, error: null, ...over });
const stages = ["preparing", "generating", "configuring", "starting", "checking"] as const;
const tail = ["Copying from template version 0.9.0", "    create  mise.toml", "    create  project/AGENTS.md", "mise install: node@24.15.0 ✓", "uv sync --frozen", "Resolved 42 packages in 1.2s"];
const running = (over: Partial<Extract<CreateView, { kind: "running" }>> = {}): CreateView => ({
  kind: "running", name: "Mi proyecto", folder: "~/Fyso/mi-proyecto", stage: "generating", stages, startedAt: Date.now() - 73_000, cancelling: false, tail, ...over,
});
const partial = (over: Partial<Extract<CreateView, { kind: "partial" }>> = {}): CreateView => ({
  kind: "partial", name: "Mi proyecto", folder: "~/Fyso/mi-proyecto", reason: "failed", phase: "doctor", failedStep: "doctor",
  message: "doctor found 2 problems", checks: ["✗ engine: claude is not signed in (run `claude` once)", "✗ port 8424 is taken by another program"],
  log: "~/Fyso/mi-proyecto/.data/logs/install.log", canResume: true, bizIncomplete: false, busy: null, tail, ...over,
});
const organization = (over: Partial<Extract<BizView, { kind: "organization" }>> = {}): BizView =>
  ({
    kind: "organization", organization: "clinica-norte", organizationName: "Clínica Norte", admin: false,
    departments: [{ id: "1", name: "Administración", role: "Líder" }, { id: "2", name: "Atención al paciente", role: "Miembro" }, { id: "3", name: "Facturación", role: "Miembro" }],
    ...over,
  }) as BizView;

// The engine step (D100): a Mac whose Claude login is in the Keychain, and "Conectar Claude".
const engines = (over: Partial<EnginesView> = {}): EnginesView => ({
  states: { claude: "keychain", codex: "missing", pi: "signed-out" }, checking: false, canConnectClaude: true, claude: { kind: "idle" }, from: "engines", ...over,
});
const allReady: EnginesView = engines({ states: { claude: "ready", codex: "ready", pi: "ready" }, canConnectClaude: false });

type Scene = {
  name: string;
  wide?: boolean;
  snapshot?: Snapshot;
  view?: "list" | "new";
  step?: "local" | "biz";
  create?: CreateView;
  biz?: BizView;
  /** The engine step's state; without it a local or Biz form scene continues past the step. */
  engines?: EnginesView;
};
const scenes: Scene[] = [
  { name: "list", wide: true, snapshot: snapshot() },
  { name: "list-empty", wide: true, snapshot: snapshot({ environments: [] }) },
  { name: "list-no-tray-pending", snapshot: snapshot({ traySupported: false, environments: environments.slice(0, 2) }), create: running() },
  { name: "list-registry-error-partial", snapshot: snapshot({ error: "EACCES: permission denied, open '~/.local/share/fyso/registry.json'", environments: [] }), create: partial() },
  { name: "choice", wide: true, view: "new" },
  { name: "form", wide: true, view: "new", step: "local", create: form({ devSource: "~/src/agentic-framework@feat/x" }) },
  { name: "form-invalid", view: "new", step: "local", create: form({ error: { kind: "invalid", fields: ["name", "port"] } }) },
  { name: "form-prerequisites", view: "new", step: "local", create: form({ error: { kind: "prerequisites", missing: ["bwrap", "socat", "userns"], fix: "linux" } }) },
  { name: "engines-keychain", wide: true, view: "new", step: "local", engines: engines() },
  { name: "engines-signing-in", view: "new", step: "local", engines: engines({ claude: { kind: "signing-in", url: "https://claude.ai/oauth/authorize?x", asksCode: true } }) },
  { name: "engines-saved-update", view: "new", step: "local", engines: engines({ states: { claude: "ready", codex: "missing", pi: "signed-out" }, canConnectClaude: false, claude: { kind: "saved", environments: 3, needsUpdate: ["Entorno de 2025"], failed: [] } }) },
  { name: "engines-failed", view: "new", step: "local", engines: engines({ claude: { kind: "failed", reason: "timeout" } }) },
  { name: "list-claude-connecting", snapshot: snapshot(), engines: engines({ from: "card", claude: { kind: "signing-in", url: null, asksCode: false } }) },
  { name: "running", wide: true, view: "new", create: running() },
  { name: "running-biz-cancelling", view: "new", create: running({ stages: [...stages, "connecting"], stage: "connecting", cancelling: true }) },
  { name: "done", view: "new", create: { kind: "done", id: "a", name: "Mi proyecto" } },
  { name: "partial-failed", wide: true, view: "new", create: partial() },
  { name: "partial-biz-incomplete", view: "new", create: partial({ phase: "extension", failedStep: null, message: "incomplete install of biz", checks: [], bizIncomplete: true }) },
  { name: "partial-removing", view: "new", create: partial({ reason: "interrupted", canResume: false, busy: "removing", checks: [], failedStep: null, message: null }) },
  { name: "biz-signing-in", view: "new", step: "biz", biz: { kind: "signing-in", bizUrl: "http://localhost:3000", dev: true } },
  { name: "biz-listing", view: "new", step: "biz", biz: { kind: "listing", bizUrl: "https://fyso.biz" } },
  { name: "biz-organization", wide: true, view: "new", step: "biz", snapshot: snapshot(), biz: organization() },
  { name: "biz-organization-admin", view: "new", step: "biz", biz: organization({ admin: true, departments: [] }) },
  { name: "biz-chosen-form", view: "new", step: "biz", biz: { kind: "chosen", organization: "clinica-norte", organizationName: "Clínica Norte", project: null } },
  { name: "biz-no-access", view: "new", step: "biz", biz: { kind: "no-access", organization: "Clínica Norte", message: "User has no departments in this organization" } },
  { name: "biz-refused", view: "new", step: "biz", biz: { kind: "failed", reason: "refused", message: "Token audience mismatch" } },
  { name: "biz-failed", view: "new", step: "biz", biz: { kind: "failed", reason: "unreachable", message: null } },
  { name: "biz-projects", view: "new", step: "biz", biz: { kind: "projects", organization: "Clínica Norte", projects: [{ id: "p1", name: "Turnos", level: "editor", teams: ["Recepción", "Agenda"] }, { id: "p2", name: "Historias clínicas", level: "lector", teams: [] }] } as BizView },
  { name: "biz-empty", view: "new", step: "biz", biz: { kind: "empty", organization: "Clínica Norte" } },
];

if (packagedApp) scenes.splice(0, scenes.length, ...scenes.filter((s) => s.name === "list" || s.name === "form"));

// --- The app ---

const home = await mkdtemp(join(workspace, "home-"));
const { flags } = await sandboxFlags();
const app: ElectronApplication = await electron.launch({
  ...appLaunch(flags),
  env: { ...process.env, FYSO_HOME: home, XDG_STATE_HOME: join(home, "state"), FYSO_LANG: process.env.FYSO_LANG || "es", FYSO_BIZ_URL: "http://biz.invalid" } as Record<string, string>,
  timeout: 30_000,
});
const page: Page = await app.firstWindow();
const problems: string[] = [];
page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && problems.push(`console ${m.type()}: ${m.text()}`));
page.on("requestfailed", (r) => problems.push(`request failed: ${r.url()} ${r.failure()?.errorText}`));
page.on("response", (r) => r.status() >= 400 && problems.push(`HTTP ${r.status()}: ${r.url()}`));
await page.waitForSelector('#list[data-ready="true"]', { state: "attached" });

const send = (channel: string, value: unknown) =>
  app.evaluate(({ BrowserWindow }, [c, v]) => BrowserWindow.getAllWindows()[0]!.webContents.send(c as string, v), [channel, value] as const);
const size = (w: number, h: number) =>
  app.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0]!;
    win.unmaximize();
    win.setContentSize(w, h);
  }, [w, h] as const);

/** Back to the list with nothing under way, then into the scene's view and step. */
async function enter(scene: Scene): Promise<void> {
  await send("fyso:biz-view", { kind: "idle" });
  await send("fyso:create-view", form());
  await send("fyso:snapshot", scene.snapshot ?? snapshot());
  await send("fyso:engines-view", engines({ claude: { kind: "idle" } }));
  await send("fyso:view", "list");
  if (scene.view === "new") {
    await send("fyso:view", "new");
    // The app checks this computer's engines on entering; let that answer land before ours.
    await page.waitForTimeout(300);
    await page.waitForSelector("#engine-recheck:not([data-busy])", { state: "attached" });
  }
  if (scene.step === "local") await page.click("#choose-local");
  if (scene.step === "biz") {
    await page.click("#choose-biz"); // FYSO_BIZ_URL is refused: no network, no browser
    await page.waitForSelector('#biz-flow[data-biz="failed"]');
  }
  if (scene.biz) await send("fyso:biz-view", scene.biz);
  await send("fyso:engines-view", scene.engines ?? allReady);
  // A form scene shows the form: continue past the engine step with a connected engine.
  if (!scene.engines && (scene.step === "local" || scene.biz?.kind === "chosen")) await page.click("#engine-continue");
  if (scene.create) await send("fyso:create-view", scene.create);
  await page.mouse.move(1, 1); // no hover left from a click
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500); // let the 220 ms transitions settle
}

const facts: Record<string, unknown> = {};
try {
  for (const theme of ["light", "dark"] as const) {
    // The theme as the system would set it: Playwright's own light emulation is turned off first.
    await page.emulateMedia({ colorScheme: null });
    await app.evaluate(({ nativeTheme }, t) => (nativeTheme.themeSource = t), theme);
    await page.waitForFunction((t) => matchMedia("(prefers-color-scheme: dark)").matches === (t === "dark"), theme);
    facts[`${theme}-background`] = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    for (const [label, w, h] of [["min", 560, 480], ["wide", 1920, 1080]] as const) {
      await size(w, h);
      await page.waitForTimeout(300);
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      facts[`${theme}-${label}-viewport`] = viewport;
      for (const scene of scenes) {
        if (label === "wide" && !scene.wide) continue;
        await enter(scene);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        assert.ok(overflow <= 0, `${scene.name} ${theme} ${label}: ${overflow}px of horizontal overflow`);
        await page.screenshot({ path: join(out, `${theme}-${label}-${scene.name}.png`), fullPage: true });
        log(`${theme} ${label} ${viewport.width}x${viewport.height} ${scene.name}`);
      }
    }
  }

  // What the drivers and the design rules rely on, checked on the full list.
  await size(560, 480);
  await enter(scenes[0]!);
  // Keyboard focus: the ring on the third control of the list (the first row's first action).
  for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
  await page.screenshot({ path: join(out, "dark-min-focus.png") });
  facts.fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts].map((f) => `${f.family} ${f.weight} ${f.status}`);
  });
  facts.images = await page.evaluate(() => [...document.images].map((i) => `${i.getAttribute("src")} ${i.naturalWidth}x${i.naturalHeight}`));
  facts.rowHooks = await page.locator("article.environment").evaluateAll((els) =>
    els.map((e) => ({ states: e.querySelectorAll("[data-state]").length, access: e.querySelectorAll("[data-access]").length, firstLines: (e as HTMLElement).innerText.split("\n").filter(Boolean).slice(0, 3) })),
  );
  // At the minimum width each row's actions fit on one line.
  facts.actionLines = await page.locator("article.environment .actions").evaluateAll((els) =>
    els.map((e) => new Set([...e.querySelectorAll("button")].map((b) => (b as HTMLElement).offsetTop)).size),
  );
  facts.problems = problems;
  console.log(JSON.stringify(facts, null, 2));
  for (const f of facts.fonts as string[]) assert.match(f, /loaded$/, f);
  for (const r of facts.rowHooks as { states: number; access: number; firstLines: string[] }[]) {
    assert.equal(r.states, 1);
    assert.ok(r.access <= 1);
    assert.ok(r.firstLines.some((l) => /Local|Fyso Business/.test(l)), `origin not in the first three lines: ${r.firstLines.join(" | ")}`);
  }
  for (const lines of facts.actionLines as number[]) assert.equal(lines, 1, "a row's actions wrap at the minimum width");
  assert.deepEqual(problems, []);
} finally {
  await app.close();
}
