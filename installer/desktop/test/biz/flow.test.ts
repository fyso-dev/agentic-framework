// Bringing an environment up to the create form: what the window sees, and that no grant is
// left unused in Biz whichever way the person leaves.
import assert from "node:assert/strict";
import { mkdir, stat, readFile, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { CHECKOUT_LINK, extensionArgs, extensionSource, followArgs, GRANT_FILE, handOff, handOffPanelGrant, linkCheckout, PANEL_GRANT_FILE, readPanelGrantClaimSecret, revokeGrantFile } from "../../src/biz/extension.ts";
import { BizFlow, type BizView } from "../../src/biz/flow.ts";
import type { Grant } from "../../src/biz/oauth.ts";
import { parseBizUrl, PRODUCTION_BIZ, type BizUrl } from "../../src/biz/origin.ts";
import { scratch } from "../registry/helpers.ts";
import { ADMIN_INFO, fakeBiz, type FakeBiz } from "./fake-biz.ts";

const ID = "4c1289f4-6c82-4207-989e-e2d08b598c69";

function flow(biz: FakeBiz, mode: "approve" | "ignore" = "approve") {
  const views: BizView[] = [];
  const connected: { folder: string; grant: Grant }[] = [];
  const f = new BizFlow({
    target: { url: biz.origin, dev: true },
    timeoutMs: 300,
    openBrowser: async (url) => void biz.browser(url, mode),
    page: () => "",
    connect: async (folder, _log, grant) => {
      connected.push({ folder, grant });
      return { cancel: () => {}, exited: Promise.resolve(0) };
    },
    onChange: (v) => views.push(v),
  });
  return { f, views, connected, kinds: () => views.map((v) => v.kind) };
}

const DEPARTMENTS = { organizacion: "acme", departamentos: [{ departamento_id: "d1", nombre: "Ventas", rol: { id: "miembro", name: "Miembro" }, equipos: [] }] };
const LEGACY = { proyectos_framework: { value: { organizacion: "acme", proyectos: [{ proyecto_id: ID, nombre: "Ventas", nivel: { nombre: "Operador" }, equipos: [] }] } } };

test("sign in, read, bring: the creator takes a Biz origin bound to the organization only", async () => {
  const biz = await fakeBiz();
  try {
    biz.tools = { departamentos_framework: { value: DEPARTMENTS }, contexto: { value: { info: ADMIN_INFO, organizacion: "Acme SA" } } };
    const { f, kinds, connected } = flow(biz);
    await f.command({ kind: "sign-in" });
    assert.deepEqual(kinds(), ["idle", "signing-in", "listing", "organization"]);
    assert.deepEqual(f.view(), { kind: "organization", organization: "acme", organizationName: "Acme SA", admin: true, departments: [{ id: "d1", name: "Ventas", role: "Miembro" }] });
    await f.command({ kind: "pick", projectId: ID });
    assert.equal(f.view().kind, "organization", "no project to pick by department");
    await f.command({ kind: "bring" });
    assert.deepEqual(f.view(), { kind: "chosen", organization: "acme", organizationName: "Acme SA", project: null });
    await f.command({ kind: "back" });
    assert.equal(f.view().kind, "organization");
    await f.command({ kind: "bring" });
    const bring = f.take();
    assert.ok(bring);
    assert.deepEqual(bring.origin, { kind: "biz", bizUrl: biz.origin, organization: "acme", organizationName: "Acme SA", account: null, projectId: null, projectName: null });
    assert.equal(f.view().kind, "idle");
    assert.equal(f.take(), null, "taken once");
    await bring.connect("/p", "/log");
    await bring.release();
    assert.equal(connected.length, 1);
    assert.deepEqual(biz.revoked, [], "a handed-over grant is never revoked by the app");
  } finally {
    await biz.close();
  }
});

test("legacy: a Biz without departments lists projects, and the pick binds the project too", async () => {
  const biz = await fakeBiz();
  try {
    biz.tools = LEGACY;
    const { f, kinds } = flow(biz);
    await f.command({ kind: "sign-in" });
    assert.deepEqual(kinds(), ["idle", "signing-in", "listing", "projects"]);
    await f.command({ kind: "bring" });
    assert.equal(f.view().kind, "projects", "bring is for an organization");
    await f.command({ kind: "pick", projectId: "not-listed" });
    assert.equal(f.view().kind, "projects");
    await f.command({ kind: "pick", projectId: ID });
    assert.deepEqual(f.view(), { kind: "chosen", organization: "acme", organizationName: null, project: { id: ID, name: "Ventas", level: "Operador", teams: [] } });
    await f.command({ kind: "back" });
    assert.equal(f.view().kind, "projects");
    await f.command({ kind: "pick", projectId: ID });
    assert.deepEqual(f.take()?.origin, { kind: "biz", bizUrl: biz.origin, organization: "acme", organizationName: null, account: null, projectId: ID, projectName: "Ventas" });
  } finally {
    await biz.close();
  }
});

test("every way out without an environment revokes both grants (the environment's and the panel session's): cancel, no access, no projects, an install that never connects", async () => {
  const biz = await fakeBiz();
  try {
    biz.tools = { departamentos_framework: { value: DEPARTMENTS } };
    const a = flow(biz);
    await a.f.command({ kind: "sign-in" });
    await a.f.command({ kind: "cancel" });
    assert.equal(biz.revoked.length, 2);
    assert.equal(a.f.view().kind, "idle");

    biz.refuse = "acceso_denegado: la credencial no tiene departamentos vigentes.";
    const b = flow(biz);
    await b.f.command({ kind: "sign-in" });
    assert.deepEqual(b.f.view(), { kind: "no-access", organization: null, message: biz.refuse });
    assert.equal(biz.revoked.length, 4);
    biz.refuse = null;

    biz.tools = { proyectos_framework: { value: { organizacion: "acme", proyectos: [] } } };
    const c = flow(biz);
    await c.f.command({ kind: "sign-in" });
    assert.deepEqual(c.f.view(), { kind: "empty", organization: "acme" });
    assert.equal(biz.revoked.length, 6);

    biz.tools = { departamentos_framework: { value: DEPARTMENTS } };
    const d = flow(biz);
    await d.f.command({ kind: "sign-in" });
    await d.f.command({ kind: "bring" });
    const bring = d.f.take()!;
    await bring.release();
    await bring.release();
    assert.equal(biz.revoked.length, 8, "released once");

    // Signing in again from the organization (another organization) gives the first grant back.
    const e = flow(biz);
    await e.f.command({ kind: "sign-in" });
    await e.f.command({ kind: "sign-in" });
    assert.equal(biz.revoked.length, 10);
    assert.equal(e.f.view().kind, "organization");
  } finally {
    await biz.close();
  }
});

test("a reading error keeps the sign-in: retry reads again without a new client", async () => {
  const biz = await fakeBiz();
  try {
    biz.tools = { departamentos_framework: { result: { isError: true, content: [] } } };
    const { f } = flow(biz);
    await f.command({ kind: "sign-in" });
    assert.deepEqual(f.view(), { kind: "failed", reason: "tool_error", message: null });
    biz.tools = { departamentos_framework: { value: DEPARTMENTS } };
    await f.command({ kind: "retry" });
    assert.equal(f.view().kind, "organization");
    assert.deepEqual(biz.registered, ["client-1"]);
  } finally {
    await biz.close();
  }
});

test("the browser never returns: timeout, then retry signs in again; cancel while waiting goes back", async () => {
  const biz = await fakeBiz();
  try {
    const { f } = flow(biz, "ignore");
    await f.command({ kind: "sign-in" });
    assert.deepEqual(f.view(), { kind: "failed", reason: "timeout", message: null });
    const waiting = f.command({ kind: "retry" });
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(f.view().kind, "signing-in");
    await f.command({ kind: "cancel" });
    await waiting;
    assert.equal(f.view().kind, "idle");
    assert.deepEqual(biz.revoked, []);
  } finally {
    await biz.close();
  }
});

test("a refused origin never reaches the network", async () => {
  const views: BizView[] = [];
  const f = new BizFlow({
    target: { invalid: "http://evil.example" },
    timeoutMs: 100,
    openBrowser: async () => assert.fail("no browser"),
    page: () => "",
    connect: async () => assert.fail("no connect"),
    onChange: (v) => views.push(v),
  });
  await f.command({ kind: "sign-in" });
  assert.deepEqual(f.view(), { kind: "failed", reason: "invalid_origin", message: null });
});

test("the install request for a Biz environment: the organization only, the project only on the legacy path", () => {
  const binding = { bizUrl: PRODUCTION_BIZ as BizUrl, organization: "acme", projectId: null };
  assert.deepEqual(extensionSource({}), { kind: "catalog" });
  assert.deepEqual(extensionSource({ FYSO_EXT_BIZ_SOURCE: "relative/path" }), { kind: "catalog" });
  assert.deepEqual(extensionSource({ FYSO_EXT_BIZ_SOURCE: "/src/fyso-ext-biz/" }), { kind: "checkout", path: resolve("/src/fyso-ext-biz") });
  assert.deepEqual(extensionArgs({ kind: "catalog" }, binding), [
    "exec", "--", "framework/scripts/ext.sh", "apply", "add", "biz", "--",
    "-d", "biz_access_organization=acme",
  ]);
  // Native Windows has no Bash: ext.sh's own Node entry.
  assert.deepEqual(extensionArgs({ kind: "catalog" }, binding, true).slice(0, 5), ["exec", "--", "node", "framework/scripts/ext.cjs", "apply"]);
  assert.deepEqual(extensionArgs({ kind: "catalog" }, { ...binding, projectId: ID }).slice(-4), ["-d", "biz_access_organization=acme", "-d", `biz_access_project=${ID}`]);
  const local = { ...binding, bizUrl: parseBizUrl("http://localhost:3000")! };
  assert.deepEqual(extensionArgs({ kind: "catalog" }, local).slice(7, 9), ["-d", "biz_url=http://localhost:3000"]);
  assert.deepEqual(extensionArgs({ kind: "checkout", path: "/src/x" }, local), [
    "run", "ext:add", CHECKOUT_LINK, "--", "--defaults", "--vcs-ref", "HEAD",
    "-d", "biz_url=http://localhost:3000", "-d", "biz_access_organization=acme",
  ]);
});

test("a canary environment follows its extension ref with one task; Biz then installs through the catalog, committed", () => {
  // The followed ref lives in project/marketplaces.yaml (ext:follow), so `apply add` resolves it.
  assert.deepEqual(followArgs("canary"), ["run", "ext:follow", "canary"]);
  const binding = { bizUrl: PRODUCTION_BIZ as BizUrl, organization: "acme", projectId: null };
  assert.deepEqual(extensionArgs(extensionSource({}), binding), [
    "exec", "--", "framework/scripts/ext.sh", "apply", "add", "biz", "--", "-d", "biz_access_organization=acme",
  ]);
});

test("hand-off: the grant file is owner-only and in the extension's format; the checkout is linked inside the project", async () => {
  const folder = await scratch();
  const origin = parseBizUrl("http://localhost:3000")!;
  const grant: Grant = { origin, clientId: "c", accessToken: "a", refreshToken: "r", expiresAt: 1, connectedAt: "2026-01-01T00:00:00.000Z" };
  await handOff(folder, grant);
  const file = join(folder, GRANT_FILE);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
  if (process.platform !== "win32") assert.equal((await stat(join(folder, ".data", "ext", "biz"))).mode & 0o777, 0o700);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), grant);
  const checkout = resolve(folder, "fyso-ext-biz");
  await mkdir(checkout);
  await linkCheckout(folder, { kind: "checkout", path: checkout });
  await linkCheckout(folder, { kind: "checkout", path: checkout });
  assert.equal(await realpath(join(folder, CHECKOUT_LINK)), await realpath(checkout));
  const revoked: Grant[] = [];
  assert.equal(await revokeGrantFile(folder, origin, async (g) => (revoked.push(g), true)), true);
  assert.equal(await revokeGrantFile(folder, parseBizUrl("https://fyso.biz")!, async () => true), false, "another origin's grant is not touched");
  assert.equal(revoked.length, 1);
});

test("panel grant: a private one-use claim secret is stored locally without changing the Biz grant", async () => {
  const folder = await scratch();
  const origin = parseBizUrl("https://fyso.biz")!;
  const grant: Grant = { origin, clientId: "c", accessToken: "a", refreshToken: "r", expiresAt: 1, connectedAt: "2026-01-01T00:00:00.000Z" };
  await handOffPanelGrant(folder, grant);
  const file = join(folder, PANEL_GRANT_FILE);
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.deepEqual(Object.fromEntries(Object.entries(saved).filter(([key]) => key !== "claimSecret")), grant);
  assert.match(saved.claimSecret, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(await readPanelGrantClaimSecret(folder), saved.claimSecret);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
});
