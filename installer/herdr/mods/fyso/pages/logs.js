// Registros: native screen of the Fyso shell (board RegistrosVista; docs/herdr-shell.md, "Screens").
// Lines come from process-compose's own log API on the project socket (project.js processLogs):
// a host action, so the person's policy `framework:machine:read` applies. "Seguir" polls every 2 s
// while the screen is shown. The terminal button keeps today's `mise run logs <name>` (ANSI, full history).
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { button, card, cardHead, dot, eyebrow, icon, mono, pageHeader, searchField, tabsRow } from "../ui.js";
import { processLogs } from "../project.js";
import { KEEP, asText, counts, filterLines, merge, validSource } from "./logs-data.js";

const SHOWN = 300;
const ALL_LIMIT = 300;
const ONE_LIMIT = 1000;

function s(state) {
  state.by ??= {};
  state.merged ??= [];
  state.counts ??= {};
  state.source ??= "all";
  state.level ??= "all";
  state.follow ??= false;
  state.seen ??= 0;
  return state;
}

function names(project) {
  return (project.processes ?? []).map((p) => p?.name).filter(validSource).sort((a, b) => a.localeCompare(b));
}

async function fetchLines(project, state) {
  const all = names(project);
  const wanted = state.source === "all" ? all : all.filter((name) => name === state.source);
  const limit = state.source === "all" ? ALL_LIMIT : ONE_LIMIT;
  const answers = await Promise.all(wanted.map(async (name) => [name, await processLogs(project, name, limit).catch(() => undefined)]));
  let any = false;
  for (const [name, answer] of answers) {
    if (Array.isArray(answer?.lines)) { state.by[name] = answer.lines; any = true; }
  }
  for (const known of Object.keys(state.by)) if (!all.includes(known)) delete state.by[known];
  state.failed = wanted.length > 0 && !any && !Object.keys(state.by).length;
  state.merged = merge(state.by, KEEP);
  state.counts = counts(state.by);
  state.tail = state.tail || state.follow || !state.loaded;
  state.loaded = true;
}

function follow(view, project, state, cx) {
  if (state.looping || !state.follow) return;
  state.looping = true;
  cx.spawn(async (cx) => {
    try {
      // The loop belongs to the shown screen: when nothing has drawn it for a while, stop (load() resumes it).
      while (state.follow && Date.now() - state.seen < 9000) {
        await fetchLines(project, state);
        cx.notify();
        await cx.sleep(2000);
      }
    } finally {
      state.looping = false;
    }
  });
}

const PALETTE = ["ansi4", "ansi5", "ansi6", "ansi2", "ansi3", "accent"];
function sourceColor(t, name, all) {
  const index = Math.max(0, all.indexOf(name));
  return t[PALETTE[index % PALETTE.length]];
}

function countText(view, entry) {
  if (!entry) return null;
  if (entry.error) return { text: view.t("logs.errors", { count: entry.error }), warn: false };
  if (entry.warn) return { text: view.t("logs.warns", { count: entry.warn }), warn: true };
  return null;
}

function sourceRow(view, t, state, id, label, entry, all, onClick) {
  const on = state.source === id;
  const note = countText(view, entry);
  return h_flex().id(`logs-source-${id}`).h(32).px(10).gap(8).items_center().rounded(8).cursor_pointer()
    .bg(on ? t.selected : "#00000000").hover((el) => el.bg(on ? t.selected : t.hover)).on_click(onClick)
    .child(id === "all" ? icon("file-text", 13, t.muted) : dot(sourceColor(t, id, all), 6))
    .child(mono(div()).flex_1().min_w(0).text_size(12).font_medium().text_color(on ? t.foreground : t.muted).truncate().child(label))
    .when(Boolean(note), (el) => el.child(div().flex_none().text_size(11).text_color(note.warn ? t.ansi3 : t.ansi1).child(note.text)));
}

export default {
  id: "logs",
  icon: "file-text",
  label: "navLogs",
  strings: "logs",
  access: (view, project) => view.hostAllows(project, "machine:read"),
  count: () => null,

  async load(view, project, state, cx) {
    s(state);
    if (state.follow) { follow(view, project, state, cx); return; }
    if (Date.now() < (state.until ?? 0)) return;
    state.until = Date.now() + 15000;
    await fetchLines(project, state);
    cx.notify();
  },

  render(view, t, project, ctx) {
    const state = s(ctx.state);
    const all = names(project);
    // Arriving from Procesos with a process name: show that source.
    const arg = ctx.route.arg;
    if (typeof arg === "string" && all.includes(arg) && (arg !== state.arg0 || Date.now() - state.seen > 10000)) {
      state.arg0 = arg;
      state.source = arg;
      state.until = 0;
      state.loaded = false;
    }
    state.seen = Date.now();
    const search = view.field("logs.search", { placeholder: view.t("logs.search") });
    if (!state.searchHooked) { state.searchHooked = true; search.on("change", (_e, cx) => cx.notify()); }
    const query = search.value();
    if (state.source !== "all" && !all.includes(state.source)) state.source = "all";

    const page = v_flex().gap(14).child(pageHeader(t, {
      eyebrow: `${view.t("environment")} · ${project.name}`,
      title: view.t("logs"),
      subtitle: view.t("logs.subtitle"),
    }));
    if (!all.length) {
      return page.child(card(t, "logs-empty").p(16).child(div().text_size(13).text_color(t.muted).child(view.t("noProcesses"))));
    }

    const pick = (id) => (_e, cx) => {
      state.source = id;
      state.loaded = false;
      state.until = 0;
      cx.notify();
      cx.spawn(async (cx) => { await fetchLines(project, state); cx.notify(); });
    };
    const total = Object.values(state.counts).reduce((n, c) => ({ warn: n.warn + c.warn, error: n.error + c.error }), { warn: 0, error: 0 });
    const sources = v_flex().id("logs-sources").gap(2).p(8)
      .child(sourceRow(view, t, state, "all", view.t("logs.all"), total.error || total.warn ? total : null, all, pick("all")))
      .children(all.map((name) => sourceRow(view, t, state, name, name, state.counts[name], all, pick(name))));
    const sourcesCard = card(t, "logs-sources-card").child(cardHead(t, view.t("logs.sources"))).child(sources)
      .child(v_flex().p(12).gap(6).border_t(1).border_color(t.border)
        .child(eyebrow(t, view.t("logs.flowsTitle")))
        .child(div().text_size(12).text_color(t.muted).child(view.t("logs.flowsNote")))
        .child(h_flex().child(button(t, "logs-go-flows", { label: view.t("navFlows"), variant: "ghost", size: "xs", icon: "arrow-right",
          onClick: (_e, cx) => view.navigate(cx, project, "flows") }))));

    const filtered = filterLines(state.merged, { source: state.source, level: state.level, query });
    const shown = filtered.slice(-SHOWN);
    const levels = [{ id: "all", label: view.t("logs.level.all") }, { id: "info", label: view.t("logs.level.info") },
      { id: "warn", label: view.t("logs.level.warn") }, { id: "error", label: view.t("logs.level.error") }];
    const terminal = state.source !== "all";
    const toolbar = v_flex().gap(8)
      .child(h_flex().gap(10).items_center().flex_wrap()
        .child(searchField(t, search, { width: 260 }))
        .child(tabsRow(t, "logs-level", levels, state.level, (id, cx) => { state.level = id; state.tail = true; cx.notify(); }))
        .child(div().flex_1())
        .child(button(t, "logs-follow", { label: view.t("logs.follow"), icon: state.follow ? "square" : "play", variant: state.follow ? "violet" : "outline",
          onClick: (_e, cx) => { state.follow = !state.follow; state.tail = true; if (state.follow) follow(view, project, state, cx); cx.notify(); } }))
        .child(button(t, "logs-copy", { label: view.t("logs.copy"), variant: "outline", disabled: !filtered.length,
          onClick: () => { view.copy(asText(filtered)); } }))
        .child(button(t, "logs-terminal", { label: view.t("logs.terminal"), icon: "terminal", variant: "outline", disabled: !terminal,
          tooltip: terminal ? undefined : view.t("logs.terminalPick"),
          onClick: (_e, cx) => view.openTab(cx, project, `${view.t("logs")} · ${state.source}`, ["mise", "run", "logs", state.source]) })));

    state.scroll = view.logScroll;
    const body = v_flex().id("logs-body").h(ctx.compact ? 380 : 460).p(8).overflow_y_scrollbar().track_scroll(state.scroll);
    if (!state.loaded) body.child(div().p(8).text_size(12).text_color(t.muted).child(view.t("loadingData")));
    else if (state.failed) body.child(div().p(8).text_size(12).text_color(t.muted).child(view.t("dataUnavailable")));
    else if (!shown.length) body.child(div().p(8).text_size(12).text_color(t.muted).child(view.t("logs.noMatches")));
    for (let i = 0; i < shown.length; i += 1) {
      const line = shown[i];
      const levelColor = line.level === "error" ? t.ansi1 : line.level === "warn" ? t.ansi3 : t.dim;
      body.child(h_flex().id(`log-${i}`).gap(10).px(4).py(1).items_start()
        .child(mono(div()).w(60).flex_none().text_size(11).text_color(t.dim).child(line.time || "—"))
        .when(state.source === "all", (el) => el.child(mono(div()).w(104).flex_none().text_size(11).font_medium().text_color(sourceColor(t, line.source, all)).truncate().child(line.source)))
        .child(mono(div()).w(40).flex_none().text_size(11).font_semibold().text_color(levelColor).child(line.level.toUpperCase()))
        .child(mono(div()).flex_1().min_w(0).text_size(11).text_color(line.level === "info" ? t.foreground : levelColor).child(line.msg)));
    }
    if (state.tail && shown.length) {
      state.tail = false;
      try { state.scroll.scroll_to_item(shown.length - 1); } catch { /* the handle is only a convenience */ }
    }
    const status = [state.follow ? view.t("logs.following") : view.t("logs.paused"), view.t("logs.lineCount", { count: state.merged.length })];
    if (query.trim()) status.push(view.t("logs.matches", { count: filtered.length, query: query.trim() }));
    if (filtered.length > SHOWN) status.push(view.t("logs.lastShown", { count: SHOWN }));
    status.push(view.t("logs.kept", { count: KEEP }));
    const logCard = card(t, "logs-card").child(v_flex().p(12).child(toolbar)).child(body)
      .child(div().px(16).py(8).border_t(1).border_color(t.border).text_size(11).text_color(t.muted).child(status.join(" · ")));

    if (ctx.wide) return page.child(h_flex().gap(14).items_start().child(sourcesCard.w(240).flex_none()).child(logCard.flex_1().min_w(0)));
    return page.child(sourcesCard).child(logCard);
  },
};
