// Apps: native screen of the Fyso shell (board PantallasRestantes, APPS). The panel's "Abrir" tab:
// framework, project and extension apps as tiles with their health. Apps are web pages, so
// "Abrir" hands them to the browser (view.openUrl) until Herdr has web tabs. Health comes through
// the gateway where the mod can reach it (apps-data.js `probeFor`); the rest says "sin comprobar".
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, chip, dot, icon, pageHeader } from "../ui.js";
import { initials } from "../lib.js";
import { banner, columns, grid } from "./connectors.js";
import { okStatus } from "./connectors-data.js";
import { TEMPLATE_COMMAND, appGlyph, healthOf, hostOf, inGroup, localized, parseApps, probeFor, tileHealth } from "./apps-data.js";

const REFRESH_MS = 30000;
const HEALTH_MS = 60000;

function init(s) {
  if (s.ready) return s;
  Object.assign(s, { ready: true, apps: null, error: false, loading: false, health: {}, healthAt: 0, probing: false });
  return s;
}

async function loadApps(view, project, s, cx) {
  if (s.loading) return;
  s.loading = true;
  const answer = await view.api(project, "GET", "/config/apps.json");
  s.apps = okStatus(answer) ? parseApps(answer.json) : null;
  s.error = s.apps === null;
  s.loading = false;
  cx.notify();
}

async function probeAll(view, project, s, cx) {
  if (s.probing || !s.apps) return;
  s.probing = true;
  await Promise.all(s.apps.map(async (app) => {
    const target = probeFor(app);
    if (!target) return;
    const answer = await view.api(project, "GET", target.path, { timeout: 8000 }).catch(() => ({ status: 0 }));
    s.health[app.id] = healthOf(answer.status);
  }));
  s.probing = false;
  s.healthAt = Date.now();
  cx.notify();
}

function tile(view, t, ctx, app) {
  const state = tileHealth(app, ctx.state.health);
  const name = localized(view.lang, app.name, app.name_i18n);
  const description = localized(view.lang, app.description, app.description_i18n);
  const note = app.accessNote ? localized(view.lang, app.accessNote, app.accessNote_i18n) : null;
  const tone = { ok: t.ansi2, down: t.blocked, unknown: t.unknown, off: t.unknown }[state];
  const glyph = appGlyph(app.icon);
  const flag = state === "off" ? badge(t, view.t("apps.off"), "neutral")
    : state === "down" ? badge(t, view.t("apps.downFlag"), "danger")
      : note ? badge(t, note, "violet") : null;
  return card(t, `app-tile-${app.id}`).child(v_flex().gap(10).p(14).when(state === "off", (el) => el.opacity(0.6))
    .child(h_flex().gap(10).items_center()
      .child(glyph ? v_flex().size(34).flex_none().items_center().justify_center().rounded(8).bg(t.selected).child(icon(glyph, 18, t.ansi5)) : chip(t, initials(name), 34))
      .child(div().flex_1())
      .child(h_flex().gap(6).items_center().child(dot(tone, 8, state === "ok"))
        .child(div().text_size(11).text_color(t.muted).child(view.t(`apps.health.${state}`)))))
    .child(v_flex().gap(2).child(div().text_size(14).font_semibold().text_color(t.foreground).child(name))
      .child(div().text_size(12).text_color(t.muted).child(description)))
    .child(h_flex().gap(8).items_center().child(button(t, `app-open-${app.id}`, { label: view.t("apps.open"), icon: "arrow-right", variant: state === "off" ? "secondary" : "violet",
      size: "sm", disabled: state === "off", tooltip: hostOf(app.url) || undefined, onClick: () => view.openUrl(app.url) }))
      .when(Boolean(flag), (row) => row.child(flag))));
}

function render(view, t, project, ctx) {
  const s = init(ctx.state);
  const cols = columns(ctx.width);
  const page = v_flex().w_full().gap(14);
  page.child(pageHeader(t, { eyebrow: `${view.t("environment")} · ${project.name}`, title: view.t("navApps"), subtitle: view.t("apps.subtitle"),
    actions: [button(t, "apps-refresh", { label: view.t("refresh"), icon: "rotate-ccw", variant: "secondary", size: "sm", disabled: s.loading || s.probing,
      onClick: (_e, cx) => { s.until = 0; s.healthAt = 0; loadApps(view, project, s, cx).then(() => probeAll(view, project, s, cx)); } })] }));
  if (s.error) page.child(banner(t, view.t("apps.loadError"), "danger"));
  if (s.apps === null && !s.error) page.child(div().text_size(12).text_color(t.muted).child(view.t("loadingData")));
  if (s.apps) {
    const groups = [
      { id: "framework", title: view.t("apps.framework") },
      { id: "project", title: project.name || view.t("apps.project") },
      { id: "extension", title: view.t("apps.extension") },
    ];
    for (const group of groups) {
      const apps = inGroup(s.apps, group.id);
      if (group.id === "extension" && !apps.length) continue;
      const tiles = apps.map((app) => tile(view, t, ctx, app));
      if (group.id === "project") {
        tiles.push(card(t, "app-add").child(v_flex().gap(8).p(14)
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("apps.add")))
          .child(div().text_size(12).text_color(t.muted).child(view.t("apps.addHint")))
          .child(h_flex().gap(8).items_center().child(button(t, "app-add-copy", { label: view.t("apps.addCopy"), icon: "plus", variant: "secondary", size: "sm",
            onClick: () => { void view.copy(TEMPLATE_COMMAND); } })))));
      }
      page.child(h_flex().gap(8).items_center().child(div().text_size(16).font_semibold().text_color(t.foreground).child(group.title))
        .child(div().text_size(12).text_color(t.muted).child(String(apps.length))));
      page.child(grid(tiles, cols));
    }
  }
  page.child(h_flex().gap(8).items_center().child(icon("info", 14, t.muted))
    .child(div().text_size(12).text_color(t.muted).child(view.t("apps.browserNote"))));
  return page;
}

export default {
  id: "apps",
  icon: "home",
  label: "navApps",
  nav: false,
  strings: "apps",
  access: (view, project) => view.allows(project, "page:panel:apps"),
  async load(view, project, state, cx) {
    const s = init(state);
    if (Date.now() >= s.until) {
      s.until = Date.now() + REFRESH_MS;
      await loadApps(view, project, s, cx).catch(() => { s.loading = false; });
    }
    if (s.apps && Date.now() - s.healthAt >= HEALTH_MS) {
      s.healthAt = Date.now();
      probeAll(view, project, s, cx).catch(() => { s.probing = false; });
    }
  },
  render,
};
