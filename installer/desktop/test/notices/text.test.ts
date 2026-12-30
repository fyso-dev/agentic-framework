import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createI18n, LANGUAGES, loadResources } from "../../src/main/i18n.ts";
import type { Notice } from "../../src/notices/reading.ts";
import { KNOWN_TYPES, noticeHash, noticeText } from "../../src/notices/text.ts";
import type { Translate } from "../../src/tray/menu-model.ts";

const resources = loadResources(join(import.meta.dirname, "..", "..", "locales"));
const translator = async (lng: (typeof LANGUAGES)[number]): Promise<Translate> => {
  const i18n = await createI18n(lng, resources);
  return i18n.t.bind(i18n) as Translate;
};
const of = (type: string, more: Partial<Notice> = {}) => ({ kind: "notice", notice: { key: "k", mark: "m", type, thread: null, title: "Precio", person: "Bruno", count: 1, ...more } }) as const;

test("each kind has its own words in both languages, and an unknown one generic words", async () => {
  for (const lng of LANGUAGES) {
    const t = await translator(lng);
    for (const count of [1, 3]) {
      const titles = [...KNOWN_TYPES, "something-new", "toString"].map((type) => noticeText(of(type, { count }), t, false).title);
      for (const title of titles) assert.doesNotMatch(title, /notice\.|\{\{|undefined/, `${lng}: ${title}`);
      assert.equal(new Set(titles).size, KNOWN_TYPES.length + 1, lng);
      for (const type of KNOWN_TYPES) assert.match(noticeText(of(type, { count }), t, false).title, /Bruno/, `${lng} ${type}`);
    }
  }
  const es = await translator("es");
  assert.deepEqual(noticeText(of("consulta"), es, false), { title: "Bruno te hizo una consulta", body: "Precio" });
  assert.equal(noticeText(of("sala", { count: 3 }), es, false).title, "3 mensajes nuevos en una sala, el último de Bruno");
  assert.equal(noticeText(of("revisar", { person: null }), es, false).title, "Tu bot dejó algo para que revises");
  assert.equal(noticeText(of("respuesta", { person: null }), es, false).title, "Alguien respondió");
  assert.equal(noticeText({ kind: "summary", count: 4 }, es, false).title, "Tenés 4 avisos en Colaboración");
});

test("what people write is neither a template nor markup", async () => {
  const t = await translator("en");
  assert.equal(noticeText(of("consulta", { person: "$t(app.title) {{app}}" }), t, false).title, "$t(app.title) {{app}} asked you something");
  const title = '<a href="https://evil.test">Precio</a>';
  assert.equal(noticeText(of("consulta", { title }), t, false).body, title);
  assert.doesNotMatch(noticeText(of("consulta", { title }), t, true).body, /[<>]/);
});

test("the address of a thread, or of the page", () => {
  assert.equal(noticeHash("0f8fad5b-d9cb-469f-a165-70867728950e"), "#/extensions/biz/colaboracion?hilo=0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.equal(noticeHash(null), "#/extensions/biz/colaboracion");
});
