// Fyso notifications: a card with a level icon, title, body and an action link.
// Chosen by the layout's "toast" field; it gets { title, body, level, icon, action, overlay }.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, closeOverlay, exec, props, readTextFile, run, theme } from "herdr";

const LEVELS = { success: ["circle-check", "done"], warning: ["triangle-alert", "working"], error: ["circle-x", "blocked"], info: ["info", "ansi4"] };

export default class FysoToast extends View {
  init(_props, cx) {
    this.action = "";
    cx.spawn(async (cx) => {
      const result = await exec("sh", ["-c", 'printf "%s" "$LANG"']).catch(() => null);
      const lang = /^en(?:\b|[_-])/i.test(result?.stdout ?? "") ? "en" : "es";
      const read = async (name) => JSON.parse(await readTextFile(`${appHome()}/mods/fyso/locales/${name}.json`).catch(() => "{}") || "{}");
      this.action = { ...(await read("es")), ...(await read(lang)) }.toastAction ?? "";
      cx.notify();
    });
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const [glyph, key] = LEVELS[p.level] ?? LEVELS.info;
    const color = t[key];
    const open = () => {
      if (p.action?.name) run(p.action.name, p.action.args ?? {});
      closeOverlay(p.overlay);
    };
    const link = Boolean(p.action?.name && this.action);
    const linkEl = () => div().flex_none().text_size(12).font_medium().text_color(t.ansi5).child(this.action);
    // The host gives a notification a fixed, two-line frame: the action link shares the body line.
    return h_flex().id("toast").size_full().pl(14).pr(12).gap(10).items_center().bg(t.surface)
      .cursor_pointer().on_click(open)
      .child(svg(`mods/fyso/icons/${glyph}.svg`).size(18).flex_none().text_color(color))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child((p.title ?? "").split("\n", 1)[0]))
        .when(Boolean(p.body), (el) => el.child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(String(p.body).split("\n", 1)[0]))
          .when(link, (row) => row.child(linkEl()))))
        .when(!p.body && link, (el) => el.child(linkEl())))
      .child(h_flex().id("toast-close").size(18).flex_none().items_center().justify_center().rounded(6)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); closeOverlay(p.overlay); })
        .child(svg("mods/fyso/icons/x.svg").size(14).text_color(t.muted)));
  }
}
