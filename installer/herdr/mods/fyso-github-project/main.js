// Dedicated native Project tab. The board implementation is shared with the Fyso page registry.
import os from "os";
import { copyText } from "./shared/project.js";
import { formatNumber } from "./shared/lib.js";
import { View } from "gpui-kit";
import { v_flex } from "gpui-base";
import { appHome, checking, panes, props, readTextFile, settings, spaces, theme } from "herdr";
import page from "./shared/pages/github-project.js";

export default class GithubProject extends View {
  init(_props, cx) {
    this.project = props()?.project ?? {};
    this.state = {};
    this.strings = {};
    this.lang = props()?.lang === "en" ? "en" : "es";
    this.width = 1200;
    this.height = 800;
    if (checking()) return;
    cx.spawn(async (cx) => {
      const read = async (lang) => {
        try { return JSON.parse(await readTextFile(`${appHome()}/mods/fyso/locales/pages/github-project.${lang}.json`)); } catch { return {}; }
      };
      let base = {};
      try { base = JSON.parse(await readTextFile(`${appHome()}/mods/fyso/locales/es.json`)); } catch {}
      if (this.lang === "en") {
        try { base = { ...base, ...JSON.parse(await readTextFile(`${appHome()}/mods/fyso/locales/en.json`)) }; } catch {}
      }
      this.strings = { ...base, ...await read("es"), ...await read(this.lang) };
      let first = true;
      for (;;) {
        const active = spaces().find((space) => space.active)?.tabs.find((tab) => tab.active);
        if (first || panes().some((pane) => pane.tab === active?.id && pane.mod === "fyso-github-project")) {
          first = false;
          await page.load(this, this.project, this.state, cx);
          cx.notify();
        }
        await cx.sleep(3000);
      }
    });
  }

  t(key, values = {}) {
    return String(this.strings[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
  }

  n(value) { return formatNumber(value, this.lang); }

  async copy(value) {
    // The shell's existing clipboard implementation keeps platform handling in one place.
    await copyText(value, os.platform());
  }

  render() {
    const t = theme();
    const root = v_flex().size_full().min_w(0).min_h(0).relative().bg(t.canvas).p(16)
      .on_size_change((size, cx) => {
        const zoom = Number(settings()?.zoom) || 1;
        const width = size.width / zoom, height = size.height / zoom;
        if (Math.abs(this.width - width) > 1 || Math.abs(this.height - height) > 1) {
          this.width = width; this.height = height; cx.notify();
        }
      });
    const ctx = { state: this.state, width: this.width - 32, height: this.height - 32 };
    root.child(page.render(this, t, this.project, ctx));
    const detail = page.modal(this, t, this.project, ctx);
    if (detail) root.child(detail);
    return root;
  }
}
