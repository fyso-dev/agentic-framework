// Dedicated native Project tab. The board implementation is shared with the Fyso page registry.
import os from "os";
import { randomUUID } from "crypto";
import { copyText, sessionJar } from "./shared/project.js";
import { botWebPane, formatNumber } from "./shared/lib.js";
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, checking, closeOverlay, commands, notify, openOverlay, panes, props, readTextFile, run, settings, spaces, theme } from "herdr";
import { button } from "./shared/ui.js";
import page from "./shared/pages/github-project.js";

export default class GithubProject extends View {
  init(_props, cx) {
    this.project = props()?.project ?? {};
    this.state = {};
    this.mode = props()?.mode;
    this.overlay = props()?.overlay;
    this.headerTitle = props()?.title ?? "";
    this.closeLabel = props()?.closeLabel ?? "";
    this.strings = {};
    this.lang = props()?.lang === "en" ? "en" : "es";
    this.width = 1200;
    this.height = 800;
    if (checking() || this.mode === "conversation-header") return;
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

  openWorkflowConversation(_cx, task) {
    const pane = botWebPane(this.project, task.bot.id, task.threadId);
    if (!pane || !commands().some((command) => command.name === "web.open")) {
      notify({ title: this.t("history.modalNeedsUpdate"), level: "info" }); return;
    }
    const space = spaces().find((space) => space.active);
    if (!space) return;
    run("web.open", { ...pane, cookieJar: sessionJar(this.project),
      key: `${pane.key}:thread-open:${randomUUID()}`, space: space.id,
      name: `${task.bot.name} · ${task.threadId}` });
  }

  render() {
    const t = theme();
    if (this.mode === "conversation-header") return h_flex().size_full().px(12).gap(8).items_center().bg(t.surface)
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(this.headerTitle))
      .child(button(t, "close-conversation", { label: this.closeLabel, variant: "ghost",
        onClick: () => closeOverlay(this.overlay) }));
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
