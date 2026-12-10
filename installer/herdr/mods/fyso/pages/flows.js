// Flujos: native screen of the Fyso shell (board FlujosLista; docs/herdr-shell.md, "Screens").
// Dagu through the gateway: the list, the run history of one flow, one run with its steps and output.
// Step logs are read only when the gateway allows them: a 403 is shown as a notice, never worked around.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, cardHead, dot, eyebrow, formRow, icon, inputBox, mono, modal, pageHeader, rule, searchField, tabsRow } from "../ui.js";
import { clockLabel, elapsed } from "../lib.js";
import {
  GROUPS, buildParams, cronKind, duration, filterFlows, groupCounts, hasNextPage, historySummary, isSecretName, otherOutputs,
  paramsOf, paramsSummary, parseDag, parseRun, seconds, statusKey, stepOutput, tailText,
} from "./flows-data.js";

const enc = encodeURIComponent;
const DAGU = "/api/dagu";
const ok = (answer) => answer.status >= 200 && answer.status < 300;
const TONE = { running: "info", completed: "success", partial: "warning", failed: "danger", unknown: "neutral", never: "neutral" };

function s(state) {
  state.runs ??= new Map();
  state.specs ??= new Map();
  state.pending ??= new Map();
  state.starting ??= new Set();
  state.filters ??= { group: "all", status: "all", schedule: "all" };
  state.details ??= new Map();
  return state;
}

// ---- words -----------------------------------------------------------------------------------

function scheduleText(view, expression) {
  const d = cronKind(expression);
  const day = (n) => view.t(`flows.dow.${n}`);
  switch (d.kind) {
    case "minute": return view.t("flows.cron.minute");
    case "everyMinutes": return view.t("flows.cron.everyMinutes", { count: d.count });
    case "hourly": return d.minute === 0 ? view.t("flows.cron.hourly") : view.t("flows.cron.hourlyAt", { minute: d.minute });
    case "everyHours": return view.t("flows.cron.everyHours", { count: d.count });
    case "daily": return view.t("flows.cron.daily", { at: d.at });
    case "weekly": return view.t("flows.cron.weekly", { day: day(d.day), at: d.at });
    case "monthly": return view.t("flows.cron.monthly", { day: d.day, at: d.at });
    default: return d.expression;
  }
}

function schedulesText(view, item) {
  if (!item.schedules.length) return view.t("flows.manual");
  const text = scheduleText(view, item.schedules[0]);
  return item.schedules.length > 1 ? `${text} +${item.schedules.length - 1}` : text;
}

/** "hoy 13:00", "ayer 09:10" or "12/05 13:00". */
function whenText(view, iso) {
  const c = clockLabel(iso);
  if (!c) return "—";
  if (c.when) return `${view.t(`when.${c.when}`).toLowerCase()} ${c.time}`;
  const [, month, day] = c.date.split("-");
  return `${view.lang === "en" ? `${month}/${day}` : `${day}/${month}`} ${c.time}`;
}

function agoText(view, iso) {
  const ago = elapsed(iso);
  return ago ? view.t(ago.key, { count: ago.count }) : "—";
}

function triggerText(view, run) {
  const base = run.trigger === "scheduler" ? view.t("flows.trigger.scheduler") : run.trigger === "retry" ? view.t("flows.trigger.retry")
    : view.t("flows.trigger.manual");
  return run.retries > 0 ? `${base} · ${view.t("flows.retries", { count: run.retries })}` : base;
}

// ---- data ------------------------------------------------------------------------------------

async function loadList(view, project, state) {
  const items = [];
  for (let page = 1; page <= 20; page += 1) {
    const answer = await view.api(project, "GET", `${DAGU}/dags?perPage=100&page=${page}`);
    if (!ok(answer)) { state.error = answer.status; return false; }
    for (const entry of answer.json?.dags ?? []) {
      const item = parseDag(entry);
      if (item) items.push(item);
    }
    if (!hasNextPage(answer.json)) break;
  }
  state.items = items;
  state.error = null;
  return true;
}

/** Declared parameters of one workflow, kept once read. */
async function ensureSpec(view, project, state, name) {
  if (state.specs.has(name)) return state.specs.get(name);
  try {
    const defs = paramsOf(await view.dag(project).spec(name));
    state.specs.set(name, defs);
    return defs;
  } catch {
    return null;
  }
}

async function loadSpecs(view, project, state, cx) {
  if (state.specsBusy) return;
  state.specsBusy = true;
  try {
    const names = (state.items ?? []).map((item) => item.name).filter((name) => !state.specs.has(name));
    for (let i = 0; i < names.length; i += 3) {
      await Promise.all(names.slice(i, i + 3).map((name) => ensureSpec(view, project, state, name)));
      cx.notify();
    }
  } finally {
    state.specsBusy = false;
  }
}

async function loadRuns(view, project, state, name) {
  if (!view.allows(project, `workflow:${name}:read`)) { state.runs.set(name, { denied: true }); return; }
  const answer = await view.api(project, "GET", `${DAGU}/dags/${enc(name)}/dag-runs?limit=10`);
  if (answer.status === 403 || answer.status === 401) state.runs.set(name, { denied: true });
  else if (!ok(answer)) state.runs.set(name, { error: answer.status });
  else state.runs.set(name, { list: (answer.json?.dagRuns ?? answer.json?.items ?? []).map(parseRun).filter(Boolean) });
}

async function loadDetail(view, project, state, name, id) {
  const key = `${name}/${id}`;
  const answer = await view.api(project, "GET", `${DAGU}/dag-runs/${enc(name)}/${enc(id)}`);
  const previous = state.details.get(key);
  if (!ok(answer)) { state.details.set(key, { ...previous, error: answer.status }); return; }
  const run = parseRun(answer.json?.dagRunDetails);
  let outputs = previous?.outputs;
  if (run && statusKey(run.status) !== "running" && !outputs && view.allows(project, `workflow:${name}:read-outputs`)) {
    try { outputs = await view.dag(project).outputs(name, id); } catch { outputs = {}; }
  }
  state.details.set(key, { run, outputs, error: null });
}

async function refresh(view, project, state, cx) {
  state.loading = true;
  try {
    if (await loadList(view, project, state)) {
      if (state.selected) await loadRuns(view, project, state, state.selected);
      if (state.selected && state.runId) await loadDetail(view, project, state, state.selected, state.runId);
      loadSpecs(view, project, state, cx);
    }
  } finally {
    state.loading = false;
    cx.notify();
  }
}

async function pollPending(view, project, state, cx) {
  let changed = false;
  for (const [name, id] of [...state.pending]) {
    try {
      const run = await view.dag(project).run(name, id);
      if (!["running", "queued", "waiting", "not_started"].includes(String(run.status))) { state.pending.delete(name); changed = true; }
    } catch (error) {
      if (error.status === 404) continue;
      state.pending.delete(name);
      changed = true;
    }
  }
  if (changed) { state.until = 0; cx.notify(); }
}

function start(view, project, state, cx, name, params) {
  if (state.starting.has(name)) return;
  state.starting.add(name);
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const id = await view.dag(project).start(name, params);
      state.pending.set(name, id);
      view.toast("flows.started", "success", { name });
      state.until = 0;
    } catch (error) {
      view.toast(error?.status === 403 ? "flows.startDenied" : "flows.startFailed", "error", { name });
    }
    state.starting.delete(name);
    cx.notify();
  });
}

/** A run button: parameterless flows run directly, the rest open the parameter dialog. */
function run(view, project, state, cx, name) {
  cx.spawn(async (cx) => {
    const defs = await ensureSpec(view, project, state, name);
    if (defs === null) { view.toast("flows.startFailed", "error", { name }); return; }
    if (!defs.length) { start(view, project, state, cx, name); return; }
    for (const def of defs) view.field(`flows.param.${def.name}`, { value: def.default, masked: isSecretName(def.name) });
    state.modal = { name, defs, error: null, choices: {} };
    cx.notify();
  });
}

function select(view, project, state, cx, name) {
  state.selected = state.selected === name ? null : name;
  state.runId = null;
  state.stepLog = null;
  if (!state.selected) { cx.notify(); return; }
  cx.notify();
  cx.spawn(async (cx) => {
    await loadRuns(view, project, state, name);
    cx.notify();
  });
}

function openRun(view, project, state, cx, id) {
  state.runId = state.runId === id ? null : id;
  state.stepLog = null;
  cx.notify();
  if (!state.runId) return;
  cx.spawn(async (cx) => {
    await loadDetail(view, project, state, state.selected, id);
    cx.notify();
  });
}

function stepLog(view, project, state, cx, name, id, step) {
  const key = `${name}/${id}/${step}`;
  state.stepLog = { key, loading: true };
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      state.stepLog = { key, text: tailText(await view.dag(project).stepLog(name, id, step, 200)) };
    } catch (error) {
      // The gateway refuses step logs for managed access (the policy has no permission for them): say so, nothing more.
      if (error?.status === 403 || error?.status === 401) { state.logsLocked = true; state.stepLog = null; }
      else { state.stepLog = { key, error: true }; }
    }
    cx.notify();
  });
}

function newFlow(view, project, ctx, cx) {
  const architect = (ctx.bots ?? []).find((bot) => bot.name === "Workflow Architect" && bot.id);
  if (!architect) { view.toast("flows.noArchitect", "info"); return; }
  view.openBotChat(cx, project, architect);
}

// ---- page ------------------------------------------------------------------------------------

function badgeFor(view, t, key, live) {
  return badge(t, view.t(`state.${key}`), TONE[key] ?? "neutral", live);
}

function listCard(view, t, project, ctx, state) {
  const { compact, wide, can } = ctx;
  const items = state.items ?? [];
  const pendingOf = (name) => state.pending.has(name) || state.starting.has(name);
  const filtered = filterFlows(items, { ...state.filters, query: view.field("flows.search").value() }, pendingOf);
  const columns = { schedule: wide ? 168 : 120, params: 128, status: 104, last: 84, duration: 76, action: 96 };
  const list = card(t, "flows-list");
  list.child(h_flex().h(34).px(16).gap(12).items_center()
    .child(eyebrow(t, view.t("flows.col.flow")).flex_1().min_w(0))
    .child(eyebrow(t, view.t("flows.col.schedule")).w(columns.schedule).flex_none())
    .when(wide, (el) => el.child(eyebrow(t, view.t("flows.col.params")).w(columns.params).flex_none()))
    .child(eyebrow(t, view.t("flows.col.status")).w(columns.status).flex_none())
    .child(eyebrow(t, view.t("flows.col.last")).w(columns.last).flex_none())
    .child(eyebrow(t, view.t("flows.col.duration")).w(columns.duration).flex_none())
    .child(div().w(columns.action).flex_none()));
  if (!filtered.length) list.child(rule(t)).child(div().px(16).py(14).text_size(12).text_color(t.muted).child(view.t("flows.empty")));
  for (const group of GROUPS) {
    const rows = filtered.filter((item) => item.group === group).sort((a, b) => a.name.localeCompare(b.name));
    if (!rows.length) continue;
    list.child(h_flex().h(30).px(16).gap(8).items_center().bg(t.raised).border_t(1).border_color(t.border)
      .child(eyebrow(t, view.t(`flows.group.${group}`)))
      .child(mono(div()).text_size(11).text_color(t.dim).child(String(rows.length))));
    for (const item of rows) {
      const pending = pendingOf(item.name);
      const key = statusKey(item.last?.status, pending);
      const defs = state.specs.get(item.name);
      const on = state.selected === item.name;
      const runnable = can(`workflow:${item.name}:run`);
      const secs = seconds(item.last?.startedAt, item.last?.finishedAt);
      list.child(h_flex().id(`flow-${item.name}`).min_h(compact ? 36 : 48).px(16).py(6).gap(12).items_center().border_t(1).border_color(t.border)
        .bg(on ? t.selected : "#00000000").cursor_pointer().hover((el) => el.bg(on ? t.selected : t.hover))
        .on_click((_e, cx) => select(view, project, state, cx, item.name))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(mono(div()).text_size(12).font_medium().text_color(t.foreground).truncate().child(item.name))
          .when(!compact && Boolean(item.description), (el) => el.child(div().text_size(11).text_color(t.muted).truncate().child(item.description))))
        .child(div().w(columns.schedule).flex_none().text_size(12).text_color(item.suspended ? t.dim : t.muted).truncate()
          .child(item.suspended ? view.t("flows.paused") : schedulesText(view, item)))
        .when(wide, (el) => el.child(mono(div()).w(columns.params).flex_none().text_size(11).text_color(t.muted).truncate()
          .child(defs === undefined ? "…" : defs?.length ? paramsSummary(defs) : "—")))
        .child(div().w(columns.status).flex_none().child(badgeFor(view, t, key, pending)))
        .child(mono(div()).w(columns.last).flex_none().text_size(11).text_color(t.muted).truncate()
          .child(pending ? view.t("flows.now") : agoText(view, item.last?.finishedAt ?? item.last?.startedAt)))
        .child(mono(div()).w(columns.duration).flex_none().text_size(11).text_color(t.muted).child(pending ? "—" : duration(secs)))
        .child(h_flex().w(columns.action).flex_none().justify_end()
          .child(view.gated(t, `flow-run-${item.name}`, { label: view.t("flows.run"), icon: "play", variant: "secondary", size: "xs",
            disabled: !ctx.online || pending,
            onClick: (_e, cx) => { cx.stop_propagation(); run(view, project, state, cx, item.name); } }, runnable, `workflow:${item.name}:run`))));
    }
  }
  return list;
}

function runRow(view, t, run, selected, onClick) {
  const key = statusKey(run.status);
  return h_flex().id(`run-${run.id}`).min_h(40).px(16).py(6).gap(12).items_center().border_t(1).border_color(t.border).cursor_pointer()
    .bg(selected ? t.selected : "#00000000").hover((el) => el.bg(selected ? t.selected : t.hover)).on_click(onClick)
    .child(div().w(104).flex_none().child(badgeFor(view, t, key, key === "running")))
    .child(mono(div()).w(110).flex_none().text_size(12).text_color(t.foreground).child(whenText(view, run.startedAt)))
    .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).truncate().child(triggerText(view, run)))
    .child(mono(div()).flex_none().text_size(11).text_color(t.muted).child(duration(seconds(run.startedAt, run.finishedAt))));
}

function runDetail(view, t, project, ctx, state, name) {
  const key = `${name}/${state.runId}`;
  const entry = state.details.get(key);
  const run = entry?.run;
  const body = card(t, "flows-run");
  if (!run) {
    return body.child(cardHead(t, view.t("flows.runTitle", { when: "…" })))
      .child(div().px(16).pb(14).text_size(12).text_color(t.muted).child(entry?.error ? view.t("dataUnavailable") : view.t("loadingData")));
  }
  const readable = ctx.can(`workflow:${name}:read`);
  body.child(cardHead(t, view.t("flows.runTitle", { when: whenText(view, run.startedAt) }), run.params ? run.params : null,
    badgeFor(view, t, statusKey(run.status), statusKey(run.status) === "running")));
  if (!run.steps.length) body.child(rule(t)).child(div().px(16).py(12).text_size(12).text_color(t.muted).child(view.t("flows.noSteps")));
  for (const step of run.steps) {
    const output = stepOutput(step, entry.outputs);
    const logKey = `${name}/${run.id}/${step.name}`;
    const shown = state.stepLog?.key === logKey ? state.stepLog : null;
    const sk = statusKey(step.status);
    body.child(v_flex().id(`step-${step.name}`).px(16).py(8).gap(4).border_t(1).border_color(t.border)
      .child(h_flex().gap(10).items_center()
        .child(dot({ running: t.working, completed: t.done, partial: t.working, failed: t.blocked }[sk] ?? t.idle, 6, sk === "running"))
        .child(mono(div()).w(120).flex_none().text_size(12).font_medium().text_color(t.foreground).truncate().child(step.name))
        .child(mono(div()).flex_1().min_w(0).text_size(11).text_color(t.muted).truncate().child(step.command ?? ""))
        .child(mono(div()).flex_none().text_size(11).text_color(t.muted).child(duration(seconds(step.startedAt, step.finishedAt))))
        .when(readable && !state.logsLocked, (el) => el.child(button(t, `step-log-${step.name}`, { label: view.t("flows.stepLog"), variant: "ghost", size: "xs",
          disabled: shown?.loading === true, onClick: (_e, cx) => stepLog(view, project, state, cx, name, run.id, step.name) }))))
      .when(Boolean(step.error), (el) => el.child(div().pl(16).text_size(11).text_color(t.ansi1).child(step.error)))
      .when(output !== undefined, (el) => el.child(mono(div()).pl(16).text_size(11).text_color(t.muted).child(`${view.t("flows.output")}: ${output}`)))
      .when(Boolean(shown?.text !== undefined), (el) => el.child(logBox(t, shown.text || view.t("flows.logEmpty"))))
      .when(shown?.error === true, (el) => el.child(div().pl(16).text_size(11).text_color(t.ansi1).child(view.t("dataUnavailable")))));
  }
  const extra = otherOutputs(run.steps, entry.outputs);
  if (extra.length) {
    body.child(v_flex().px(16).py(8).gap(2).border_t(1).border_color(t.border)
      .children(extra.map(([k, v]) => mono(div()).text_size(11).text_color(t.muted).child(`${view.t("flows.output")} ${k}: ${v}`))));
  }
  if (state.logsLocked || !readable) {
    body.child(h_flex().mx(16).mt(4).mb(14).p(12).gap(10).items_start().rounded(8).bg(t.raised).border_1().border_color(t.border)
      .child(icon("lock", 14, t.muted))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(view.t("flows.logsLocked.title")))
        .child(div().text_size(12).text_color(t.muted).child(view.t("flows.logsLocked.body")))
        .child(h_flex().pt(6).child(button(t, "flows-open-dagu-run", { label: view.t("flows.openDaguBrowser"), variant: "outline", size: "xs",
          onClick: () => view.openUrl(`${(project.urls.dagu ?? "").replace(/\/+$/, "")}/dag-runs/${enc(name)}/${enc(run.id)}`) })))));
  } else {
    body.child(div().h(14));
  }
  return body;
}

function logBox(t, text) {
  return mono(div()).ml(16).mt(2).p(8).rounded(6).bg(t.raised).border_1().border_color(t.border).max_h(220).overflow_hidden()
    .text_size(11).text_color(t.foreground).child(text);
}

function detailCard(view, t, project, ctx, state) {
  const name = state.selected;
  const item = (state.items ?? []).find((entry) => entry.name === name);
  if (!item) return null;
  const defs = state.specs.get(name);
  const entry = state.runs.get(name);
  const runnable = ctx.can(`workflow:${name}:run`);
  const pending = state.pending.has(name) || state.starting.has(name);
  const head = card(t, "flows-detail").child(h_flex().px(16).py(12).gap(12).items_start().justify_between()
    .child(v_flex().min_w(0).gap(3)
      .child(mono(div()).text_size(14).font_semibold().text_color(t.foreground).child(name))
      .when(Boolean(item.description), (el) => el.child(div().text_size(12).text_color(t.muted).child(item.description)))
      .child(h_flex().gap(14).flex_wrap().items_center().pt(4)
        .child(v_flex().gap(1).child(eyebrow(t, view.t("flows.col.schedule")))
          .child(item.schedules.length
            ? mono(div()).text_size(12).text_color(t.foreground).child(item.schedules.map((e) => `${e} · ${scheduleText(view, e).toLowerCase()}`).join("  |  "))
            : div().text_size(12).text_color(t.foreground).child(view.t("flows.manual")))
          .when(Boolean(item.nextRun), (el) => el.child(div().text_size(11).text_color(t.muted).child(view.t("flows.next", { when: whenText(view, item.nextRun) })))))
        .child(v_flex().gap(1).child(eyebrow(t, view.t("flows.col.params")))
          .child(div().text_size(12).text_color(t.foreground).child(defs === undefined ? "…" : defs?.length
            ? defs.map((def) => def.name).join(", ") : view.t("flows.noParams"))))))
    .child(view.gated(t, "flows-detail-run", { label: view.t("flows.run"), icon: "play", variant: "violet", disabled: !ctx.online || pending,
      onClick: (_e, cx) => run(view, project, state, cx, name) }, runnable, `workflow:${name}:run`)));
  const history = card(t, "flows-history");
  const list = entry?.list ?? [];
  const sum = historySummary(list);
  history.child(cardHead(t, view.t("flows.history"), list.length
    ? `${view.t("flows.histOk", { count: sum.ok })}${sum.failed ? ` · ${view.t("flows.histFailed", { count: sum.failed })}` : ""}` : null));
  if (entry?.denied) history.child(div().px(16).pb(14).text_size(12).text_color(t.muted).child(view.t("access.locked", { capability: `workflow:${name}:read` })));
  else if (entry?.error) history.child(div().px(16).pb(14).text_size(12).text_color(t.muted).child(view.t("dataUnavailable")));
  else if (!entry) history.child(div().px(16).pb(14).text_size(12).text_color(t.muted).child(view.t("loadingData")));
  else if (!list.length) history.child(div().px(16).pb(14).text_size(12).text_color(t.muted).child(view.t("flows.noRuns")));
  for (const runItem of list) {
    history.child(runRow(view, t, runItem, state.runId === runItem.id, (_e, cx) => openRun(view, project, state, cx, runItem.id)));
  }
  const parts = [head, history];
  if (state.runId) parts.push(runDetail(view, t, project, ctx, state, name));
  return v_flex().gap(14).children(parts);
}

export default {
  id: "flows",
  icon: "workflow",
  label: "navFlows",
  strings: "flows",
  access: (view, project) => view.allows(project, "action:workflows:list"),
  count: () => null,

  async load(view, project, state, cx) {
    s(state);
    if (state.loading) return;
    if (state.pending.size) await pollPending(view, project, state, cx);
    if (Date.now() < state.until) return;
    state.until = Date.now() + 8000;
    await refresh(view, project, state, cx);
  },

  render(view, t, project, ctx) {
    const state = s(ctx.state);
    const search = view.field("flows.search", { placeholder: view.t("flows.search") });
    if (!state.searchHooked) { state.searchHooked = true; search.on("change", (_e, cx) => cx.notify()); }
    const items = state.items ?? [];
    const counts = groupCounts(items);
    const architect = (ctx.bots ?? []).some((bot) => bot.name === "Workflow Architect" && bot.id);
    const header = pageHeader(t, {
      eyebrow: `${view.t("environment")} · ${project.name}`,
      title: view.t("flows.title"),
      subtitle: view.t("flows.subtitle"),
      actions: [
        button(t, "flows-dagu", { label: view.t("flows.openDagu"), variant: "ghost", onClick: () => view.openUrl(project.urls.dagu) }),
        view.gated(t, "flows-new", { label: view.t("flows.new"), icon: "plus", variant: "violet", disabled: !ctx.online,
          tooltip: architect ? undefined : view.t("flows.noArchitect"),
          onClick: (_e, cx) => newFlow(view, project, ctx, cx) }, ctx.can("app:omb"), "app:omb"),
      ],
    });
    const page = v_flex().gap(14).child(header);
    if (state.error) {
      return page.child(card(t, "flows-error").p(16).gap(8)
        .child(div().text_size(13).text_color(t.muted).child(state.error === 403 || state.error === 401
          ? view.t("access.locked", { capability: "action:workflows:list" }) : view.t("dataUnavailable")))
        .child(h_flex().child(button(t, "flows-retry", { label: view.t("retry"), variant: "outline", onClick: (_e, cx) => { state.until = 0; state.error = undefined; cx.notify(); } }))));
    }
    if (!state.items) return page.child(div().text_size(13).text_color(t.muted).child(view.t("loadingData")));

    const status = [["all", "flows.filter.all"], ["running", "state.running"], ["completed", "state.completed"], ["failed", "state.failed"], ["never", "state.never"]];
    const schedule = [["all", "flows.filter.allSchedules"], ["scheduled", "flows.filter.scheduled"], ["manual", "flows.manual"]];
    const filters = v_flex().gap(8)
      .child(h_flex().gap(12).items_center().flex_wrap()
        .child(searchField(t, search, { width: 260 }))
        .child(tabsRow(t, "flows-groups", [
          { id: "all", label: view.t("flows.filter.all"), count: counts.all },
          { id: "project", label: view.t("flows.tab.project"), count: counts.project },
          { id: "ext", label: view.t("flows.tab.ext"), count: counts.ext },
          { id: "system", label: view.t("flows.tab.system"), count: counts.system },
        ], state.filters.group, (id, cx) => { state.filters.group = id; cx.notify(); })))
      .child(h_flex().gap(16).items_center().flex_wrap()
        .child(h_flex().gap(8).items_center().child(eyebrow(t, view.t("flows.col.status")))
          .child(tabsRow(t, "flows-status", status.map(([id, key]) => ({ id, label: view.t(key) })), state.filters.status, (id, cx) => { state.filters.status = id; cx.notify(); })))
        .child(h_flex().gap(8).items_center().child(eyebrow(t, view.t("flows.col.schedule")))
          .child(tabsRow(t, "flows-schedule", schedule.map(([id, key]) => ({ id, label: view.t(key) })), state.filters.schedule, (id, cx) => { state.filters.schedule = id; cx.notify(); }))));
    page.child(filters).child(listCard(view, t, project, ctx, state));
    const detail = state.selected ? detailCard(view, t, project, ctx, state) : null;
    if (detail) page.child(detail);
    return page;
  },

  modal(view, t, project, ctx) {
    const state = s(ctx.state);
    const open = state.modal;
    if (!open) return null;
    const close = (cx) => { view.dropFields("flows.param"); state.modal = null; cx.notify(); };
    const rows = open.defs.map((def) => {
      const hint = open.error?.name === def.name ? view.t(`flows.paramError.${open.error.reason}`) : def.description;
      let control;
      const choices = def.options ?? (def.type === "boolean" ? ["true", "false"] : null);
      if (choices) {
        const current = open.choices[def.name] ?? def.default ?? choices[0];
        control = tabsRow(t, `param-${def.name}`, choices.map((c) => ({ id: c, label: c })), current, (id, cx) => { open.choices[def.name] = id; cx.notify(); });
      } else {
        control = inputBox(t, view.field(`flows.param.${def.name}`, { value: def.default, masked: isSecretName(def.name) }));
      }
      return formRow(t, def.name, control, hint);
    });
    const submit = (_e, cx) => {
      const values = {};
      for (const def of open.defs) {
        const choices = def.options ?? (def.type === "boolean" ? ["true", "false"] : null);
        values[def.name] = choices ? (open.choices[def.name] ?? def.default ?? choices[0]) : view.field(`flows.param.${def.name}`).value();
      }
      const built = buildParams(open.defs, values);
      if (built.error) { open.error = built.error; cx.notify(); return; }
      const name = open.name;
      close(cx);
      start(view, project, state, cx, name, built.body);
    };
    return modal(t, {
      id: "flows-params", title: view.t("flows.paramsTitle", { name: open.name }), subtitle: view.t("flows.paramsSubtitle"),
      body: v_flex().gap(12).children(rows), width: 520, onClose: close,
      actions: [
        button(t, "flows-params-cancel", { label: view.t("cancel"), variant: "ghost", onClick: (_e, cx) => close(cx) }),
        button(t, "flows-params-run", { label: view.t("flows.run"), icon: "play", variant: "violet", onClick: submit }),
      ],
    });
  },
};
