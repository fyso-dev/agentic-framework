import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { STAGES } from "../../src/create/events.ts";
import { KNOWN_TYPES } from "../../src/notices/text.ts";
import { createI18n, LANGUAGES, loadResources, pickLanguage } from "../../src/main/i18n.ts";
import { channelTraits } from "../../src/shared/channel.ts";

const root = join(import.meta.dirname, "..", "..");

test("Spanish unless the system or FYSO_LANG asks for English", () => {
  assert.equal(pickLanguage([], undefined), "es");
  assert.equal(pickLanguage(["fr-FR", "de"], undefined), "es");
  assert.equal(pickLanguage(["en-US", "es-AR"], undefined), "en");
  assert.equal(pickLanguage(["fr", "es-AR", "en"], undefined), "es");
  assert.equal(pickLanguage(["en-GB"], "es"), "es");
  assert.equal(pickLanguage(["es"], "en_US"), "en");
  assert.equal(pickLanguage(["es"], "pt"), "es");
});

test("both locales have the same keys, and every key the app uses exists", async () => {
  const es = JSON.parse(await readFile(join(root, "locales", "es.json"), "utf8"));
  const en = JSON.parse(await readFile(join(root, "locales", "en.json"), "utf8"));
  assert.deepEqual(Object.keys(en).sort(), Object.keys(es).sort());
  const sources: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else sources.push(await readFile(path, "utf8"));
    }
  };
  await walk(join(root, "src"));
  const used = new Set<string>();
  for (const source of sources) {
    for (const m of source.matchAll(/\bt\("([a-z_]+\.[a-z_.]+)"/g)) used.add(m[1]!);
    for (const m of source.matchAll(/data-i18n="([a-z_.]+)"/g)) used.add(m[1]!);
  }
  for (const state of ["running", "starting", "stopping", "stopped", "failed"]) used.add(`state.${state}`);
  for (const origin of ["local", "biz"]) used.add(`origin.${origin}`);
  // Keys the window builds from a value (src/renderer/app.js).
  for (const stage of STAGES) used.add(`stage.${stage}`);
  for (const f of ["name", "folder", "engine", "port"]) used.add(`create.invalid_${f}`);
  for (const k of ["clt_offer", "clt_started", "clt_install", "clt_reopen"]) used.add(`create.${k}`);
  for (const m of ["python3", "bwrap", "socat", "userns"]) used.add(`create.missing_${m}`);
  for (const r of ["failed", "cancelled", "interrupted"]) used.add(`create.partial_${r}`);
  for (const k of ["cancel", "cancelling", "resume", "resuming", "remove", "removing", "partial_resumable", "partial_removable", "partial_biz_incomplete", "partial_biz_removable", "pending_running", "pending_partial"]) {
    used.add(`create.${k}`);
  }
  const reasons = ["unreachable", "oauth_not_supported", "registration_failed", "timeout", "denied", "invalid_callback", "token_failed", "refused", "tool_error", "unexpected_response", "invalid_origin"];
  for (const r of reasons) used.add(`biz.reason_${r}`);
  for (const k of ["page_done", "page_failed"]) used.add(`biz.${k}`);
  for (const k of ["missing_claude", "missing_codex", "signed_out_claude", "signed_out_claude_terminal", "signed_out_codex", "signed_out_pi"]) used.add(`engines.${k}`);
  for (const r of ["missing", "exited", "timeout", "invalid", "write"]) used.add(`claude.failed_${r}`);
  // D109: why the agent is not offered, how its run failed, and why gh cannot publish.
  for (const u of ["checking", "missing", "signed_out", "keychain", "not_found", "wsl"]) used.add(`fix.unavailable_${u}`);
  for (const r of ["no_report", "spawn", "cancelled"]) used.add(`fix.failed_${r}`);
  for (const r of ["no_gh", "unauthenticated"]) used.add(`report.reason_${r}`);
  // System notifications (src/notices/text.ts); the ones with a count have one text for one and one for more.
  for (const type of [...KNOWN_TYPES, "other"]) {
    if (["respuesta", "sala", "other"].includes(type)) for (const n of ["one", "other"]) used.add(`notice.${type}_${n}`);
    else used.add(`notice.${type}`);
  }
  used.delete("notice.other");
  const missing = [...used].filter((key) => !(key in es));
  assert.deepEqual(missing, []);
});

test("lost access names what Fyso Business takes away now, and the panel actions that exist", async () => {
  // Access is by department; the panel labels are fyso-ext-biz's own (Fyso Biz page, both locales).
  const panel = { es: ["Desconectar", "Conectar con Fyso Business"], en: ["Disconnect", "Connect to Fyso Business"] };
  for (const [lang, actions] of Object.entries(panel)) {
    const texts = JSON.parse(await readFile(join(root, "locales", `${lang}.json`), "utf8"));
    assert.match(texts["access.no-access"], /departamento|department/i, lang);
    assert.doesNotMatch(texts["access.no-access"], /nivel|level|proyecto|project/i, lang);
    for (const action of actions) assert.ok(texts["access.revoked"].includes(action), `${lang}: ${action}`);
  }
});

test("no text writes the app's name: {{app}} is the channel's product name (D114)", async () => {
  const resources = loadResources(join(root, "locales"));
  for (const lng of LANGUAGES) {
    for (const [key, text] of Object.entries(resources[lng].translation)) {
      // Fyso Business (and its panel page, Fyso Biz) is another product; it keeps its name.
      assert.doesNotMatch(text, /\bFyso\b(?! Business| Biz)/, `${lng} ${key}`);
    }
  }
});

test("stable reads exactly as before; canary says Fyso Canary everywhere it names the app", async () => {
  const resources = loadResources(join(root, "locales"));
  const stable = channelTraits("stable").productName;
  const canary = channelTraits("canary").productName;
  assert.equal(stable, "Fyso");
  assert.equal(canary, "Fyso Canary");
  for (const lng of LANGUAGES) {
    const s = await createI18n(lng, resources, stable);
    const c = await createI18n(lng, resources, canary);
    const byDefault = await createI18n(lng, resources);
    for (const [key, text] of Object.entries(resources[lng].translation)) {
      const values = { version: "1.2.3", percent: 40, folder: "/home/x", organization: "Org", url: "https://biz.example", user: "admin", name: "n", slug: "s", message: "m" };
      const stableText = s.t(key, values);
      assert.equal(byDefault.t(key, values), stableText, `${lng} ${key}`);
      assert.doesNotMatch(stableText, /\{\{app\}\}|Canary/, `${lng} ${key}`);
      if (!text.includes("{{app}}")) continue;
      // Stable: the text as it was written before the name became a value.
      assert.equal(stableText, s.t(key, { ...values, app: "Fyso" }), `${lng} ${key}`);
      assert.equal(c.t(key, values), stableText.replaceAll(/\bFyso\b(?! Business| Biz)/g, canary), `${lng} ${key}`);
    }
    assert.equal(s.t("app.title"), "Fyso");
    assert.equal(c.t("app.title"), "Fyso Canary");
    assert.match(c.t("tray.show"), /Fyso Canary$/);
    assert.match(c.t("tray.quit"), /Fyso Canary$/);
    assert.match(c.t("update.available", { version: "0.2.7" }), /Fyso Canary.*0\.2\.7/);
  }
});
