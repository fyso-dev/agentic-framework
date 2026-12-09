// Live check: "Copiar contraseña" is offered only where the panel takes the local password. The
// app runs from this checkout against an isolated FYSO_HOME whose registry holds three stopped
// environments made of files only (nothing installed, nothing started):
//   - a Fyso Business one with what fyso-ext-biz's sign-in with Fyso Business leaves (its
//     provider fragment and `oauth.autoRedirect: fyso-biz` in project/auth/tinyauth.yaml);
//   - a Fyso Business one as fyso-ext-biz v0.8.6 left it (no redirect, no provider);
//   - a local one with the same files as the first (a local one always keeps the password).
// Reads each card's buttons and, where the desktop has a tray area (Linux, D-Bus), each tray
// submenu. Results: artifacts/delivery-evidence/desktop-app/sign-in.json and sign-in.png.
//
//   FYSO_LIVE_WORKSPACE  disposable folder for FYSO_HOME, XDG_STATE_HOME and the project folders
import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { _electron as electron } from "playwright-core";
import { canonicalFolder } from "../src/registry/legacy.ts";
import { addEnvironment, type Environment, type Origin, type PortBase } from "../src/registry/model.ts";
import { newEnvironmentId, updateRegistry } from "../src/registry/store.ts";
import { appLaunch, appRoot, evidence, log, repo, required, row, sandboxFlags, scrubber } from "./helpers.ts";
import { environmentEntries, menuText, trayItem, trayMenu } from "./tray.ts";

const workspace = await realpath(required("FYSO_LIVE_WORKSPACE", "driver/sign-in.ts"));
const home = await mkdtemp(join(workspace, "sign-in-"));
const fixture = join(appRoot, "test", "environments", "fixtures", "tinyauth-sign-in-with-biz.yaml");
const template = (await readFile(join(repo, "template", "project", "auth", "tinyauth.yaml.jinja"), "utf8")).replaceAll("{{ admin_user }}", "admin");
const biz: Origin = { kind: "biz", bizUrl: "https://fyso.biz", organization: "acme", organizationName: "Acme SA", account: null, projectId: null, projectName: null };

/** A project folder with only the files the app reads for the sign-in. */
async function project(name: string, signInWithBiz: boolean): Promise<string> {
  const folder = join(home, "projects", name);
  await mkdir(join(folder, "project", "auth"), { recursive: true });
  if (signInWithBiz) {
    await copyFile(fixture, join(folder, "project", "auth", "tinyauth.yaml"));
    await mkdir(join(folder, "extensions", "biz"), { recursive: true });
    await writeFile(join(folder, "extensions", "biz", "tinyauth.providers.yaml"), 'fyso-biz:\n  name: Fyso Business\n  clientId: "${FYSO_AUTH_BIZ_LOGIN_CLIENT_ID}"\n');
  } else {
    await writeFile(join(folder, "project", "auth", "tinyauth.yaml"), template);
  }
  return folder;
}

const cases = [
  { key: "bizSignIn", name: "Biz con inicio de sesión", origin: biz, files: true, copy: false },
  { key: "biz086", name: "Biz v0.8.6", origin: biz, files: false, copy: true },
  { key: "local", name: "Local", origin: { kind: "local" } as Origin, files: true, copy: true },
];
const ids: Record<string, string> = {};
let port = 9600;
for (const c of cases) {
  const environment: Environment = { id: newEnvironmentId(), name: c.name, folder: (await canonicalFolder(await project(c.key, c.files)))!, port: port as PortBase, origin: c.origin };
  port += 20;
  ids[c.key] = environment.id;
  await updateRegistry(home, (r) => addEnvironment(r, environment));
}

const { flags, label } = await sandboxFlags();
const app = await electron.launch({
  ...appLaunch(flags),
  env: { ...process.env, FYSO_HOME: home, XDG_STATE_HOME: join(home, "state"), FYSO_LANG: "es" } as Record<string, string>,
  timeout: 30_000,
});
const result: Record<string, unknown> = { startedAt: new Date().toISOString(), chromiumOsSandbox: label };
try {
  const page = await app.firstWindow();
  await page.waitForSelector('#list[data-ready="true"]', { state: "attached" });
  for (const c of cases) await page.waitForSelector(`article[data-env-id="${ids[c.key]}"]`);
  const cards: Record<string, string[]> = {};
  for (const c of cases) cards[c.key] = await row(page, ids[c.key]!).locator("button[data-action]").evaluateAll((bs) => bs.map((b) => b.getAttribute("data-action") ?? ""));
  result.cards = cards;
  for (const c of cases) assert.equal(cards[c.key]!.includes("copy-password"), c.copy, `${c.key}: Copy password ${c.copy ? "missing" : "shown"}`);
  await page.screenshot({ path: join(evidence, "sign-in.png"), fullPage: true, mask: [page.locator(".hint")] });

  const tray = await trayItem(app.process().pid!).catch(() => null);
  if (tray) {
    const menu = await trayMenu(tray);
    result.tray = menuText(menu);
    const entries = environmentEntries(menu);
    for (const c of cases) {
      const entry = entries.find((e) => e.label.startsWith(c.name));
      assert.ok(entry, `${c.key}: no tray entry`);
      assert.equal(entry.children.some((e) => e.label === "Copiar contraseña"), c.copy, `${c.key}: tray Copy password ${c.copy ? "missing" : "shown"}`);
    }
  } else {
    result.tray = "no tray area on this desktop: the menu model is unit-tested (test/tray/menu-model.test.ts)";
  }
  result.passed = true;
  log("PASS sign-in");
} finally {
  await writeFile(join(evidence, "sign-in.json"), JSON.stringify(scrubber({ [home]: "<home>", [workspace]: "<spike-workspace>" })(result), null, 2) + "\n");
  await app.close();
}
