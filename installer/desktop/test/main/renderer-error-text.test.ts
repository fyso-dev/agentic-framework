// #239: the window's text for a failed create. errorText lives in the renderer page
// (src/renderer/app.js, which needs a DOM), so its source is taken from the file and run with the
// app's own i18next and locales.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import type { i18n } from "i18next";
import { createI18n, LANGUAGES, loadResources } from "../../src/main/i18n.ts";
import type { CreateError } from "../../src/shared/api.ts";

const root = join(import.meta.dirname, "..", "..");

async function errorTextFor(t: i18n["t"]): Promise<(error: CreateError) => string[]> {
  const app = await readFile(join(root, "src", "renderer", "app.js"), "utf8");
  const start = app.indexOf("function errorText(error) {");
  assert.ok(start >= 0, "errorText is in app.js");
  const end = app.indexOf("\n}\n", start);
  return new Function("t", `${app.slice(start, end + 2)}\nreturn errorText;`)(t);
}

test("#239: a full disk says, in each language, to free space on that folder's drive and still links the log", async () => {
  const resources = loadResources(join(root, "locales"));
  const free = { es: /Liberá espacio en ese disco y volvé a intentarlo/, en: /Free some space on that drive and try again/ };
  for (const lng of LANGUAGES) {
    const texts = await createI18n(lng, resources);
    const errorText = await errorTextFor(texts.t.bind(texts));
    const lines = errorText({ kind: "failed", message: null, log: "/data/logs/create-x.log", cause: { kind: "no-space", folder: "/data/runtimes" } });
    assert.equal(lines.length, 2, lng);
    assert.ok(lines[0]!.includes("/data/runtimes"), `${lng}: ${lines[0]}`);
    assert.match(lines[0]!, free[lng], lng);
    assert.equal(lines[1], texts.t("create.log", { log: "/data/logs/create-x.log" }), lng);
    assert.ok(lines[1]!.includes("/data/logs/create-x.log"), lng);
    // Every other failure keeps the generic message.
    assert.deepEqual(errorText({ kind: "failed", message: "boom", log: "/l" }), [texts.t("create.failed"), "boom", texts.t("create.log", { log: "/l" })], lng);
  }
});
