import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("the environment choice keeps two native buttons with localized accessible names and descriptions", async () => {
  const html = await readFile(new URL("../../src/renderer/index.html", import.meta.url), "utf8");
  const choice = html.match(/<section\b([^>]*\bid="new-choice"[^>]*)>([\s\S]*?)<\/section>/);
  assert.ok(choice);
  assert.match(choice[1]!, /\shidden\b/);

  const buttons = [...choice[2]!.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)];
  assert.equal(buttons.length, 2);
  for (const [index, origin] of ["local", "biz"].entries()) {
    const [, attrs, content] = buttons[index]!;
    assert.match(attrs!, new RegExp(`\\bid="choose-${origin}"`));
    assert.match(attrs!, /\btype="button"/);
    for (const [attribute, part] of [["aria-labelledby", "action"], ["aria-describedby", "help"]]) {
      const id = attrs!.match(new RegExp(`\\b${attribute}="([^"]+)"`))?.[1];
      assert.equal(id, `choice-${origin}-${part}`);
      assert.match(content!, new RegExp(`<span\\b[^>]*id="${id}"[^>]*data-i18n="choice\\.${origin}_${part}"`));
    }
    assert.match(content!, /aria-hidden="true">\s*<svg\b[^>]*focusable="false"/);
  }
});
