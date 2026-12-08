// Procesos: native screen of the Fyso shell (board ProcesosLista; docs/herdr-shell.md, "Screens").
// The data is process-compose's own `GET /processes`, which the shell already polls into
// `project.processes`. Restarts go to the project's process-compose socket (a host action, so the
// person's framework policy `framework:machine:write` applies, as in the home).
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec } from "herdr";
import { badge, button, card, cardHead, dot, eyebrow, icon, mono, pageHeader, rule } from "../ui.js";
import { processLogs } from "../project.js";
import { clockLabel } from "../lib.js";
import { formatAge, processRows, restartable, summarize, tone } from "./processes-data.js";
import { parseLine } from "./logs-data.js";

const COL = { state: 112, pid: 70, age: 92, restarts: 84, actions: 176 };

function s(state) {
  state.restarting ??= new Set();
  return state;
}

function restart(view, project, state, cx, names) {
  const list = names.filter(restartable);
  if (!list.length || !view.hostAllows(project, "machine:write")) {
    if (list.length) view.lockedNotice("framework:machine:write");
    return;
  }
  for (const name of list) state.restarting.add(name);
  cx.notify();
  cx.spawn(async (cx) => {
    const results = await Promise.all(list.map((name) =>
      exec("curl", ["-fsS", "--max-time", "5", "--unix-socket", project.socket, "-X", "POST",
        `http://localhost/process/restart/${encodeURIComponent(name)}`]).catch(() => ({ code: 1 }))));
    const good = results.every((result) => result.code === 0);
    view.toast(good ? "restarted" : "restartFailed", good ? "success" : "error", { count: list.length });
    for (const name of list) state.restarting.delete(name);
    state.until = 0;
    cx.notify();
  });
}

async function loadLines(project, state, name) {
  const answer = await processLogs(project, name, 8);
  state.lines = { name, lines: Array.isArray(answer?.lines) ? answer.lines.slice(-6).map((line) => parseLine(line, name)) : null };
}

function when(view, iso) {
  const c = clockLabel(iso);
  if (!c) return null;
  return c.when ? `${view.t(`when.${c.when}`).toLowerCase()} ${c.time}` : `${c.date} ${c.time}`;
}

function stat(t, id, label, value, sub, color) {
  return card(t, id).flex_1().min_w(140).p(14).gap(4)
    .child(eyebrow(t, label))
    .child(div().text_size(20).font_semibold().text_color(color ?? t.foreground).truncate().child(value))
    .child(div().text_size(11).text_color(t.muted).truncate().child(sub ?? " "));
}

export default {
  id: "processes",
  icon: "server",
  label: "navProcesses",
  strings: "processes",
  access: (view, project) => view.hostAllows(project, "machine:read"),
  count: (view, project) => project.processes?.length ?? null,

  async load(view, project, state, cx) {
    s(state);
    if (!state.selected || Date.now() < state.until) return;
    state.until = Date.now() + 3000;
    await loadLines(project, state, state.selected);
    cx.notify();
  },

  render(view, t, project, ctx) {
    const state = s(ctx.state);
    const rows = processRows(project.processes);
    const sum = summarize(rows);
    const canWrite = view.hostAllows(project, "machine:write");
    const failedNames = rows.filter((row) => row.state === "failed").map((row) => row.name);
    const preset = view.accessOf(project).policy?.preset;
    const page = v_flex().gap(14).child(pageHeader(t, {
      eyebrow: `${view.t("environment")} · ${project.name}`,
      title: view.t("processes"),
      subtitle: view.t("processes.subtitle"),
      actions: [view.gated(t, "processes-restart-failed", { label: view.t("processes.restartFailed"), icon: "history", variant: "outline",
        disabled: !failedNames.length || failedNames.some((name) => state.restarting.has(name)),
        onClick: (_e, cx) => restart(view, project, state, cx, failedNames) }, canWrite, "framework:machine:write")],
    }));
    if (!canWrite) {
      page.child(h_flex().p(12).gap(10).items_start().rounded(8).bg(t.raised).border_1().border_color(t.border)
        .child(icon("lock", 14, t.muted))
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted)
          .child(preset ? view.t("processes.memberNote", { preset: view.t(`preset.${preset}`) }) : view.t("processes.memberNoteGeneric"))));
    }
    if (!rows.length) {
      return page.child(card(t, "processes-empty").p(16).child(div().text_size(13).text_color(t.muted).child(view.t("noProcesses"))));
    }

    const restarted = sum.restarted[0];
    const overall = sum.failed ? view.t("processes.withFailures", { count: sum.failed }) : sum.running === sum.total ? view.t("state.running") : view.t("state.starting");
    const since = sum.oldest ? when(view, sum.oldest.startedAt) : null;
    page.child(h_flex().gap(12).flex_wrap().items_stretch()
      .child(stat(t, "stat-state", view.t("processes.stat.state"), overall, view.t("processes.stat.stateSub", { running: view.n(sum.running), total: view.n(sum.total), slug: project.slug ?? project.name }),
        sum.failed ? t.ansi1 : t.ansi2))
      .child(stat(t, "stat-restarts", view.t("processes.stat.restarts"), view.n(sum.restarts),
        restarted ? view.t("processes.stat.restartsSub", { name: restarted }) : view.t("processes.stat.none")))
      .child(stat(t, "stat-age", view.t("processes.stat.age"), sum.oldest ? formatAge(sum.oldest.age) : "—",
        since ? view.t("processes.stat.since", { when: since }) : null))
      .child(stat(t, "stat-port", view.t("processes.stat.port"), project.port ? `:${project.port}` : "—", view.t("processes.stat.portSub"))));

    const table = card(t, "processes-table");
    table.child(h_flex().h(34).px(16).gap(12).items_center()
      .child(eyebrow(t, view.t("processes.col.process")).flex_1().min_w(0))
      .child(eyebrow(t, view.t("processes.col.state")).w(COL.state).flex_none())
      .when(ctx.wide, (el) => el.child(eyebrow(t, "PID").w(COL.pid).flex_none()))
      .child(eyebrow(t, view.t("processes.col.age")).w(COL.age).flex_none())
      .child(eyebrow(t, view.t("processes.col.restarts")).w(COL.restarts).flex_none())
      .child(eyebrow(t, view.t("processes.col.actions")).w(COL.actions).flex_none()));
    for (const row of rows) {
      const on = state.selected === row.name;
      const busy = state.restarting.has(row.name);
      table.child(h_flex().id(`proc-${row.name}`).min_h(ctx.compact ? 34 : 44).px(16).py(4).gap(12).items_center().border_t(1).border_color(t.border)
        .bg(on ? t.selected : "#00000000").cursor_pointer().hover((el) => el.bg(on ? t.selected : t.hover))
        .on_click((_e, cx) => {
          state.selected = on ? null : row.name;
          state.lines = null;
          state.until = Date.now() + 3000;
          cx.notify();
          if (state.selected) {
            const name = state.selected;
            cx.spawn(async (cx) => { await loadLines(project, state, name); cx.notify(); });
          }
        })
        .child(h_flex().flex_1().min_w(0).gap(8).items_center()
          .child(dot({ running: t.done, failed: t.blocked, starting: t.working }[row.state] ?? t.idle, 6, row.state === "starting"))
          .child(mono(div()).min_w(0).text_size(12).font_medium().text_color(t.foreground).truncate().child(row.name)))
        .child(div().w(COL.state).flex_none().child(badge(t, view.t(`state.${row.state}`), tone(row.state), row.state === "starting")))
        .when(ctx.wide, (el) => el.child(mono(div()).w(COL.pid).flex_none().text_size(11).text_color(t.muted).child(row.pid === null ? "—" : String(row.pid))))
        .child(mono(div()).w(COL.age).flex_none().text_size(11).text_color(t.muted).child(row.running ? formatAge(row.age) : "—"))
        .child(mono(div()).w(COL.restarts).flex_none().text_size(11).text_color(row.restarts > 0 ? t.working : t.muted).child(String(row.restarts)))
        .child(h_flex().w(COL.actions).flex_none().gap(4).justify_end()
          .child(view.gated(t, `proc-restart-${row.name}`, { label: view.t("restart"), size: "xs", variant: "ghost", disabled: busy || !restartable(row.name),
            onClick: (_e, cx) => { cx.stop_propagation(); restart(view, project, state, cx, [row.name]); } }, canWrite, "framework:machine:write"))
          .child(button(t, `proc-logs-${row.name}`, { label: view.t("logs"), size: "xs", variant: "ghost",
            onClick: (_e, cx) => { cx.stop_propagation(); view.navigate(cx, project, "logs", row.name); } }))));
    }
    page.child(table);

    const picked = rows.find((row) => row.name === state.selected);
    if (picked) {
      const lines = state.lines?.name === picked.name ? state.lines.lines : undefined;
      const detail = card(t, "processes-detail").child(cardHead(t, picked.name,
        picked.restarts > 0 ? view.t("processes.restartedTimes", { count: picked.restarts }) : null,
        h_flex().gap(8).items_center()
          .child(badge(t, view.t(`state.${picked.state}`), tone(picked.state), picked.state === "starting"))
          .child(button(t, "processes-open-logs", { label: view.t("processes.openLogs"), variant: "outline", size: "xs",
            onClick: (_e, cx) => view.navigate(cx, project, "logs", picked.name) }))));
      detail.child(rule(t));
      if (picked.exitCode !== null && picked.exitCode !== 0) {
        detail.child(div().px(16).pt(10).text_size(12).text_color(t.ansi1).child(view.t("processes.exitCode", { code: picked.exitCode })));
      }
      const body = v_flex().px(16).py(12).gap(2);
      if (lines === undefined) body.child(div().text_size(12).text_color(t.muted).child(view.t("loadingData")));
      else if (lines === null) body.child(div().text_size(12).text_color(t.muted).child(view.t("dataUnavailable")));
      else if (!lines.length) body.child(div().text_size(12).text_color(t.muted).child(view.t("processes.noLines")));
      else {
        for (const line of lines) {
          const color = line.level === "error" ? t.ansi1 : line.level === "warn" ? t.ansi3 : t.muted;
          body.child(h_flex().gap(10).items_start()
            .child(mono(div()).w(58).flex_none().text_size(11).text_color(t.dim).child(line.time || "—"))
            .child(mono(div()).flex_1().min_w(0).text_size(11).text_color(color).truncate().child(line.msg)));
        }
      }
      page.child(detail.child(body));
    }
    return page;
  },
};
