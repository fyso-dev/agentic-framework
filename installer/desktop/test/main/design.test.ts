import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

const root = join(import.meta.dirname, "..", "..");
const panelCss = join(root, "..", "..", "template", "framework", "panel", "src", "styles.css");

/** The --fy-* declarations of the first block that `opener` starts. */
function tokens(css: string, opener: RegExp): Map<string, string> {
  const start = css.search(opener);
  assert.ok(start >= 0, `no block ${opener}`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return new Map([...body.matchAll(/(--fy-[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

test("the window's light and dark tokens are the panel's", async () => {
  const panel = await readFile(panelCss, "utf8");
  const app = await readFile(join(root, "src", "renderer", "style.css"), "utf8");
  const themes = [
    { name: "light", panel: tokens(panel, /^\.fy-light \{/m), app: tokens(app, /^\/\* Light theme/m) },
    { name: "dark", panel: tokens(panel, /^\.fy-dark \{/m), app: tokens(app, /prefers-color-scheme: dark\) \{\r?\n  :root \{/) },
  ];
  for (const theme of themes) {
    assert.ok(theme.app.size >= 20, `${theme.name}: too few tokens read`);
    for (const [name, value] of theme.app) assert.equal(value, theme.panel.get(name), `${theme.name} ${name}`);
  }
});
