// Consumo: native screen of the Fyso shell (board ConsumoVista; the panel's Observability screen).
// One file, GET /config/observability.json through the gateway (action:observability:read), written
// by fyso-observability. Only real data is drawn: an absent value is "—", an absent file an empty state.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, cardHead, dot, eyebrow, icon, mono, pageHeader, rule, tabsRow } from "../ui.js";
import { elapsed } from "../lib.js";
import { finished } from "../dag.js";
import {
  PERIODS, USD_KEYS, accountGroups, accounts, alertKey, amount, compact, dayLabel, filterRows, formatUsd, groups, parseObservation, recentTraces, stacks,
  stale, tokensOf, total, uncoveredSubscription, uniqueValues, usdOf, windowDays,
} from "./usage-data.js";

const FILE = "/config/observability.json";
const WORKFLOW = "fyso-observability";
const BAR_HEIGHT = 168;
const PALETTE = ["ansi5", "ansi4", "ansi2", "ansi3", "ansi6", "accent"];

function s(state) {
  state.period ??= "month";
  state.metric ??= "turns";
  state.bot ??= "";
  state.model ??= "";
  return state;
}

async function fetchFile(view, project, state) {
  const answer = await view.api(project, "GET", FILE);
  state.status = answer.status;
  if (answer.status >= 200 && answer.status < 300) {
    state.data = parseObservation(answer.json);
    state.failed = state.data === null;
  } else if (answer.status === 404) {
    state.data = null;
    state.failed = false;
  } else {
    state.failed = true;
  }
  state.loaded = true;
}

function refresh(view, project, state, cx) {
  if (state.refreshing) return;
  state.refreshing = true;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const dag = view.dag(project);
      const id = await dag.start(WORKFLOW);
      for (let i = 0; i < 80; i += 1) {
        await cx.sleep(1500);
        const run = await dag.run(WORKFLOW, id).catch(() => null);
        if (run && finished(run.status)) break;
      }
      await fetchFile(view, project, state);
    } catch (error) {
      view.toast(error?.status === 403 ? "usage.refreshDenied" : "usage.refreshFailed", "error");
    }
    state.refreshing = false;
    state.until = 0;
    cx.notify();
  });
}

function engineLabel(view, id) {
  return !id || id === "unknown" ? view.t("usage.unknown") : id;
}

function stat(t, id, label, value, sub) {
  return card(t, id).flex_1().min_w(150).p(14).gap(4)
    .child(eyebrow(t, label))
    .child(mono(div()).text_size(20).font_semibold().text_color(value === "—" ? t.dim : t.foreground).truncate().child(value))
    .child(div().text_size(11).text_color(t.muted).truncate().child(sub ?? " "));
}

function notice(t, view, id, text, tone) {
  return h_flex().id(id).p(12).gap(10).items_start().rounded(8).bg(t.raised).border_1().border_color(t.border)
    .child(icon(tone === "warn" ? "triangle-alert" : "info", 14, tone === "warn" ? t.ansi3 : t.muted))
    .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(text));
}

function chartCard(view, t, state, days, rows, colors) {
  const lang = view.lang;
  const stack = stacks(days, rows, state.metric);
  const colorOf = (bot) => colors.get(bot) ?? t.muted;
  const value = (n) => (state.metric === "usd" ? formatUsd(n, lang) : view.n(Math.round(n * 10000) / 10000));
  const metrics = ["turns", "tokens", "usd"].map((id) => ({ id, label: view.t(`usage.metric.${id}`) }));
  const head = cardHead(t, view.t(`usage.chart.${state.metric}`), stack.max > 0 ? view.t("usage.chart.max", { value: state.metric === "usd" ? formatUsd(stack.max, lang) : compact(stack.max, lang) }) : null,
    tabsRow(t, "usage-metric", metrics, state.metric, (id, cx) => { state.metric = id; cx.notify(); }));
  const every = days.length > 16 ? Math.ceil(days.length / 8) : 1;
  const bars = h_flex().h(BAR_HEIGHT).gap(days.length > 20 ? 3 : 8).items_end();
  const labels = h_flex().gap(days.length > 20 ? 3 : 8).items_start();
  stack.columns.forEach((column, index) => {
    const column_ = v_flex().id(`usage-bar-${column.day}`).flex_1().min_w(6).h_full().justify_end().items_center();
    if (column.total > 0) {
      const tip = `${dayLabel(column.day, lang)} · ${column.segments.map((segment) => `${segment.bot}: ${value(segment.value)}`).join(" · ")}`;
      const stackEl = v_flex().id(`usage-stack-${column.day}`).w_full().max_w(44).rounded_t(3).overflow_hidden().tooltip(tip);
      // The tallest layer sits on top: render in reverse so the first bot is at the bottom.
      for (const segment of [...column.segments].reverse()) {
        stackEl.child(div().w_full().h(Math.max(2, Math.round(segment.value / stack.max * BAR_HEIGHT))).bg(colorOf(segment.bot)));
      }
      column_.child(stackEl);
    } else {
      column_.child(div().w_full().max_w(44).h(3).rounded(2).bg(t.raised));
    }
    bars.child(column_);
    labels.child(div().flex_1().min_w(6).flex().justify_center().text_size(10).text_color(t.muted)
      .child(index % every === 0 ? dayLabel(column.day, lang) : ""));
  });
  const legend = h_flex().gap(14).flex_wrap().items_center()
    .children(stack.bots.map((bot) => h_flex().gap(6).items_center().child(dot(colorOf(bot), 8))
      .child(div().text_size(11).text_color(t.muted).child(bot))));
  const note = state.metric === "tokens" ? view.t("usage.tokenNote") : state.metric === "usd" ? view.t("usage.costNote") : null;
  const body = v_flex().px(16).pb(14).gap(10).child(bars).child(labels)
    .when(stack.bots.length > 0, (el) => el.child(legend))
    .when(stack.max === 0, (el) => el.child(div().text_size(12).text_color(t.muted).child(view.t("usage.empty"))))
    .when(Boolean(note), (el) => el.child(div().text_size(11).text_color(t.muted).child(note)));
  return card(t, "usage-chart").child(head).child(body);
}

function planCard(view, t, data, now, subscription = data.subscription) {
  const lang = view.lang;
  const plan = accounts(subscription);
  const card_ = card(t, "usage-plan").child(cardHead(t, view.t("usage.plan.title"), view.t("usage.plan.sub")));
  const body = v_flex().px(16).pb(14).gap(12);
  if (data.sources.subscription === "unavailable") body.child(div().text_size(12).text_color(t.muted).child(view.t("usage.plan.unavailable")));
  else if (!plan.known.length && !plan.unknown.length) body.child(div().text_size(12).text_color(t.muted).child(view.t("usage.plan.none")));
  const windowRow = (name, w) => {
    const used = Number.isFinite(w?.usedPercent) ? w.usedPercent : null;
    const level = used === null ? "unknown" : used >= 90 ? "danger" : used >= 70 ? "warn" : "ok";
    const fill = { danger: t.blocked, warn: t.working, ok: t.accent, unknown: t.raised }[level];
    const reset = w?.resetsAt ? elapsedUntil(view, w.resetsAt, now) : null;
    return v_flex().flex_1().min_w(180).gap(4)
      .child(h_flex().justify_between().items_center()
        .child(div().text_size(12).text_color(t.muted).child(view.t(`usage.plan.${name}`)))
        .child(mono(div()).text_size(14).font_semibold().text_color(used === null ? t.dim : t.foreground).child(used === null ? "—" : `${amount(used, lang)} %`)))
      .child(div().h(6).w_full().rounded_full().bg(t.raised).overflow_hidden().child(div().h(6).bg(fill)
        .w(`${Math.max(0, Math.min(100, used ?? 0))}%`)))
      .child(div().text_size(11).text_color(t.muted).child(reset ?? view.t("usage.plan.noReset")));
  };
  for (const account of plan.known) {
    body.child(v_flex().gap(8)
      .child(h_flex().gap(8).items_center().child(eyebrow(t, engineLabel(view, account.engine)))
        .when(Boolean(account.plan), (el) => el.child(badge(t, account.plan, "violet"))))
      .child(h_flex().gap(16).flex_wrap().child(windowRow("fiveHour", account.fiveHour)).child(windowRow("weekly", account.weekly))));
  }
  if (plan.unknown.length) {
    body.child(div().text_size(11).text_color(t.muted).child(view.t("usage.plan.unknownAccounts", { engines: plan.unknown.map((a) => engineLabel(view, a.engine)).join(", ") })));
  }
  if (plan.known.length || plan.unknown.length) body.child(div().text_size(11).text_color(t.dim).child(view.t("usage.plan.unknownNote")));
  return card_.child(body);
}

const STATUS_TONE = { active: "success", backup: "neutral", overCap: "danger", signedOut: "warning", unknown: "neutral" };
const LEVEL_FILL = (t) => ({ over: t.blocked, danger: t.blocked, warn: t.working, ok: t.accent, unknown: t.raised });

/** A meter with the account's cap as a vertical mark; the numbers are always written out beside it. */
function capMeter(t, id, used, cap, level, max = 100) {
  const pct = (v) => `${Math.max(0, Math.min(100, (v ?? 0) / max * 100))}%`;
  return div().id(id).relative().h(8).w_full().rounded_full().bg(t.raised).overflow_hidden()
    .child(div().h(8).bg(LEVEL_FILL(t)[level]).w(pct(used)))
    .when(Number.isFinite(cap) && cap > 0 && cap < max, (el) => el.child(div().absolute().top(0).left(pct(cap)).w(2).h(8).bg(t.foreground)));
}

/** The account pool: one block per engine in routing order, the active account first. */
function accountsCard(view, t, data, now) {
  const lang = view.lang;
  const card_ = card(t, "usage-accounts").child(cardHead(t, view.t("usage.accounts.title"), view.t("usage.accounts.sub")));
  const body = v_flex().px(16).pb(14).gap(14);
  for (const group of accountGroups(data)) {
    const engine = engineLabel(view, group.engine);
    const block = v_flex().gap(8).child(h_flex().gap(8).items_center().child(eyebrow(t, engine))
      .when(group.allOverCap, (el) => el.child(badge(t, view.t("usage.accounts.allOverCap"), "danger"))));
    if (group.allOverCap) block.child(div().text_size(11).text_color(t.ansi1).child(view.t("usage.accounts.allOverCapNote", { engine })));
    for (const a of group.accounts) {
      const head = h_flex().gap(8).flex_wrap().items_center()
        .child(mono(div()).text_size(13).font_semibold().text_color(t.foreground).child(a.id))
        .child(badge(t, view.t(`usage.account.status.${a.status}`), STATUS_TONE[a.status] ?? "neutral"))
        .when(Boolean(a.origin), (el) => el.child(badge(t, view.t(`usage.account.origin.${a.origin}`), a.origin === "biz" ? "violet" : "info")))
        .when(Boolean(a.kind), (el) => el.child(badge(t, view.t(`usage.account.kind.${a.kind}`), "neutral")))
        .child(div().text_size(11).text_color(t.muted).child(a.priority === null ? view.t("usage.account.noPriority") : view.t("usage.account.priority", { value: amount(a.priority, lang) })));
      const meters = h_flex().gap(16).flex_wrap();
      for (const w of a.windows) {
        const reset = w.resetsAt ? elapsedUntil(view, w.resetsAt, now) : null;
        meters.child(v_flex().flex_1().min_w(180).gap(4)
          .child(h_flex().justify_between().items_center()
            .child(div().text_size(12).text_color(t.muted).child(view.t(`usage.plan.${w.name}`)))
            .child(mono(div()).text_size(13).font_semibold().text_color(w.used === null ? t.dim : w.level === "over" ? t.ansi1 : t.foreground)
              .child(`${w.used === null ? "—" : `${amount(w.used, lang)} %`} · ${w.cap === null ? view.t("usage.account.noCap") : view.t("usage.account.cap", { value: amount(w.cap, lang) })}`)))
          .child(capMeter(t, `usage-acct-${a.id}-${w.name}`, w.used, w.cap, w.level))
          .child(div().text_size(11).text_color(t.muted).child(reset ?? view.t("usage.plan.noReset"))));
      }
      if (a.budget) {
        const b = a.budget;
        meters.child(v_flex().flex_1().min_w(180).gap(4)
          .child(h_flex().justify_between().items_center()
            .child(div().text_size(12).text_color(t.muted).child(view.t("usage.account.budget")))
            .child(mono(div()).text_size(13).font_semibold().text_color(b.used === null ? t.dim : b.level === "over" ? t.ansi1 : t.foreground)
              .child(b.cap === null ? formatUsd(b.used, lang) : `${formatUsd(b.used, lang)} ${view.t("usage.account.budgetOf", { limit: formatUsd(b.cap, lang) })}`)))
          .when(b.cap !== null, (el) => el.child(capMeter(t, `usage-acct-${a.id}-usd`, b.used, null, b.level, b.cap)))
          .when(b.cap === null, (el) => el.child(div().text_size(11).text_color(t.ansi3).child(view.t("usage.account.noBudget")))));
      }
      const u = a.usage;
      const month = u ? view.t("usage.account.month", { turns: amount(u.turns, lang), tokens: amount(tokensOf(u), lang), usd: formatUsd(usdOf(u), lang) }) : view.t("usage.account.monthNone");
      block.child(v_flex().id(`usage-acct-${a.id}`).gap(10).p(12).rounded(8).border_1()
        .border_color(a.status === "overCap" ? t.blocked : a.status === "signedOut" ? t.working : a.status === "active" ? t.done : t.border)
        .child(head).when(a.windows.length > 0 || Boolean(a.budget), (el) => el.child(meters))
        .child(div().text_size(11).text_color(t.muted).child(month)));
    }
    body.child(block);
  }
  body.child(div().text_size(11).text_color(t.dim).child(view.t("usage.accounts.note")));
  return card_.child(body);
}

/** "se reinicia en 3 h" from a future stamp; the stamp's day otherwise. */
function elapsedUntil(view, iso, now) {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  const ahead = Math.round((at - now) / 60000);
  if (ahead <= 0) return view.t("usage.plan.resetsNow");
  const when = ahead < 60 ? view.t("usage.in.minutes", { count: ahead }) : ahead < 1440 ? view.t("usage.in.hours", { count: Math.floor(ahead / 60) })
    : view.t("usage.in.days", { count: Math.floor(ahead / 1440) });
  return view.t("usage.plan.resets", { when });
}

function tableCard(view, t, rows, wide) {
  const lang = view.lang;
  const list = groups(rows);
  const cols = { model: 150, engine: 90, turns: 64, input: 96, output: 88, usd: 96 };
  const card_ = card(t, "usage-table").child(cardHead(t, view.t("usage.table.title")));
  card_.child(h_flex().h(30).px(16).gap(12).items_center().border_t(1).border_color(t.border)
    .child(eyebrow(t, view.t("usage.col.agent")).flex_1().min_w(0))
    .when(wide, (el) => el.child(eyebrow(t, view.t("usage.col.model")).w(cols.model).flex_none()).child(eyebrow(t, view.t("usage.col.engine")).w(cols.engine).flex_none()))
    .child(eyebrow(t, view.t("usage.col.turns")).w(cols.turns).flex_none())
    .child(eyebrow(t, view.t("usage.col.input")).w(cols.input).flex_none())
    .child(eyebrow(t, view.t("usage.col.output")).w(cols.output).flex_none())
    .child(eyebrow(t, view.t("usage.col.usd")).w(cols.usd).flex_none()));
  if (!list.length) card_.child(div().px(16).py(12).text_size(12).text_color(t.muted).border_t(1).border_color(t.border).child(view.t("usage.empty")));
  list.forEach((g, i) => {
    card_.child(h_flex().id(`usage-row-${i}`).min_h(36).px(16).py(4).gap(12).items_center().border_t(1).border_color(t.border)
      .child(div().flex_1().min_w(0).text_size(12).font_medium().text_color(t.foreground).truncate().child(g.bot))
      .when(wide, (el) => el.child(mono(div()).w(cols.model).flex_none().text_size(11).text_color(t.muted).truncate().child(g.model === "unknown" ? view.t("usage.unknown") : g.model))
        .child(div().w(cols.engine).flex_none().text_size(11).text_color(t.muted).truncate().child(engineLabel(view, g.engine))))
      .child(mono(div()).w(cols.turns).flex_none().text_size(11).text_color(t.foreground).child(amount(g.turns, lang)))
      .child(mono(div()).w(cols.input).flex_none().text_size(11).text_color(t.foreground).child(amount(g.input, lang)))
      .child(mono(div()).w(cols.output).flex_none().text_size(11).text_color(t.foreground).child(amount(g.output, lang)))
      .child(mono(div()).w(cols.usd).flex_none().text_size(11).text_color(t.foreground).child(usdOf(g) === null ? "—" : formatUsd(usdOf(g), lang).replace("USD ", ""))));
  });
  return card_;
}

function conversationsCard(view, t, data, days, bot, now) {
  const lang = view.lang;
  const traces = recentTraces(data.traces, days, bot).slice(0, 8);
  const card_ = card(t, "usage-conversations").child(cardHead(t, view.t("usage.conversations")));
  if (!traces.length) return card_.child(div().px(16).pb(12).text_size(12).text_color(t.muted).child(view.t("usage.empty")));
  for (const trace of traces) {
    const names = (trace.bots ?? []).map((b) => b.name).join(", ") || "—";
    const ago = elapsed(new Date(trace.startedAt).toISOString(), now);
    const tokens = tokensOf(trace.usage);
    const parts = [trace.running ? view.t("usage.running") : `${Math.max(0, Math.round((trace.durationMs ?? 0) / 1000))} s`];
    if (Number.isFinite(trace.steps)) parts.push(view.t("usage.conv.steps", { count: trace.steps }));
    if (Number.isFinite(trace.tools)) parts.push(view.t("usage.conv.tools", { count: trace.tools }));
    if (trace.errors > 0) parts.push(view.t("usage.conv.errors", { count: trace.errors }));
    card_.child(h_flex().id(`usage-trace-${trace.id}`).min_h(42).px(16).py(6).gap(12).items_center().border_t(1).border_color(t.border)
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(12).font_medium().text_color(t.foreground).truncate().child(`${names} · ${ago ? view.t(ago.key, { count: ago.count }) : "—"}`))
        .child(div().text_size(11).text_color(trace.errors > 0 ? t.ansi1 : t.muted).truncate().child(parts.join(" · "))))
      .child(mono(div()).flex_none().text_size(11).text_color(t.muted).child(tokens === null ? "—" : view.t("usage.conv.tokens", { count: tokens }))));
  }
  return card_;
}

export default {
  id: "usage",
  icon: "bar-chart",
  label: "navUsage",
  strings: "usage",
  access: (view, project) => view.allows(project, "page:panel:observability"),
  count: () => null,

  async load(view, project, state, cx) {
    s(state);
    if (state.refreshing || Date.now() < (state.until ?? 0)) return;
    if (!view.allows(project, "action:observability:read")) { state.denied = true; state.loaded = true; cx.notify(); return; }
    state.denied = false;
    state.until = Date.now() + 15000;
    await fetchFile(view, project, state);
    cx.notify();
  },

  render(view, t, project, ctx) {
    const state = s(ctx.state);
    const lang = view.lang;
    const now = Date.now();
    const runnable = ctx.can(`workflow:${WORKFLOW}:run`);
    const periods = PERIODS.map((id) => ({ id, label: view.t(`usage.period.${id}`) }));
    const page = v_flex().gap(14).child(pageHeader(t, {
      eyebrow: `${view.t("environment")} · ${project.name}`,
      title: view.t("usage.title"),
      subtitle: view.t("usage.subtitle"),
      actions: [
        tabsRow(t, "usage-period", periods, state.period, (id, cx) => { state.period = id; cx.notify(); }),
        view.gated(t, "usage-refresh", { label: state.refreshing ? view.t("usage.refreshing") : view.t("usage.refresh"), icon: "rotate-ccw", variant: "outline",
          disabled: !ctx.online || state.refreshing, onClick: (_e, cx) => refresh(view, project, state, cx) }, runnable, `workflow:${WORKFLOW}:run`),
      ],
    }));
    if (state.denied) return page.child(notice(t, view, "usage-denied", view.t("access.locked", { capability: "action:observability:read" })));
    if (!state.loaded) return page.child(div().text_size(13).text_color(t.muted).child(view.t("loadingData")));
    if (state.failed) {
      return page.child(card(t, "usage-error").p(16).gap(8)
        .child(div().text_size(13).text_color(t.muted).child(state.status === 403 || state.status === 401 ? view.t("access.locked", { capability: "action:observability:read" }) : view.t("usage.loadError")))
        .child(h_flex().child(button(t, "usage-retry", { label: view.t("retry"), variant: "outline", onClick: (_e, cx) => { state.until = 0; state.loaded = false; cx.notify(); } }))));
    }
    const data = state.data;
    if (!data) return page.child(notice(t, view, "usage-none", view.t("usage.noFile")));

    const days = windowDays(data, state.period);
    const rows = filterRows(data.daily, days, { bot: state.bot, model: state.model });
    const totals = total(rows);
    const hasData = rows.length > 0;
    const ago = data.collectedAt ? elapsed(data.collectedAt, now) : null;
    const status = h_flex().gap(10).flex_wrap().items_center()
      .child(div().text_size(12).text_color(t.muted).child(view.t("usage.window", { from: dayLabel(days[0] ?? data.from, lang), to: dayLabel(days[days.length - 1] ?? data.to, lang) })))
      .when(Boolean(ago), (el) => el.child(div().text_size(12).text_color(t.muted).child(view.t("usage.updated", { when: view.t(ago.key, { count: ago.count }) }))))
      .when(stale(data.collectedAt, now), (el) => el.child(badge(t, view.t("usage.stale"), "warning")));
    for (const [source, value] of Object.entries(data.sources)) {
      if (source === "runs" || value === "ok") continue;
      status.child(badge(t, `${view.t(`usage.source.${source}`)}: ${view.t(`usage.sourceState.${value}`)}`, value === "unavailable" ? "danger" : "neutral"));
    }
    page.child(status);
    if (data.warnings.length || Object.values(data.sources).some((v) => !["ok", "empty"].includes(v))) {
      page.child(notice(t, view, "usage-partial", `${view.t("usage.partial")} ${data.warnings.map((w) => view.t(`usage.warning.${w}`)).filter(Boolean).join(" · ")}`.trim(), "warn"));
    }

    // Filters apply to the numbers, the chart and the table, as in the panel.
    const bots = uniqueValues(data.daily, "bot");
    const models = uniqueValues(data.daily, "model");
    const pill = (list, current, key, label) => h_flex().gap(8).items_center().flex_wrap().child(eyebrow(t, label))
      .child(tabsRow(t, `usage-${key}`, [{ id: "", label: view.t("usage.filter.all") }, ...list.map((id) => ({ id, label: id === "unknown" ? view.t("usage.unknown") : id }))],
        current, (id, cx) => { state[key] = id; cx.notify(); }));
    if (bots.length > 1 || models.length > 1) {
      page.child(v_flex().gap(6)
        .when(bots.length > 1, (el) => el.child(pill(bots, state.bot, "bot", view.t("usage.filter.bot"))))
        .when(models.length > 1, (el) => el.child(pill(models, state.model, "model", view.t("usage.filter.model")))));
    }

    const equiv = totals.subscriptionEquivalentUsd;
    const sumTokens = tokensOf(totals);
    page.child(h_flex().gap(12).flex_wrap().items_stretch()
      .child(stat(t, "usage-turns", view.t("usage.stat.turns"), hasData ? amount(totals.turns, lang) : "—"))
      .child(stat(t, "usage-tokens", view.t("usage.stat.tokens"), amount(sumTokens, lang), sumTokens === null ? null : view.t("usage.stat.tokensSub")))
      .child(stat(t, "usage-cache", view.t("usage.stat.cache"), amount(totals.cachedInput, lang)))
      .child(stat(t, "usage-equiv", view.t("usage.stat.equiv"), formatUsd(equiv, lang), equiv === null ? null : view.t("usage.stat.equivSub")))
      .child(stat(t, "usage-api", view.t("usage.stat.api"), formatUsd(totals.apiReportedUsd, lang), totals.apiReportedUsd === null ? view.t("usage.stat.apiNone") : null)));
    if (totals.missingCost > 0 || totals.missingTokens > 0) {
      page.child(div().text_size(11).text_color(t.ansi3).child(`${view.t("usage.coverage", { count: totals.missingCost })} · ${view.t("usage.missingTokens", { count: totals.missingTokens })}`));
    }

    const colors = new Map();
    uniqueValues(data.daily, "bot").forEach((bot, i) => colors.set(bot, t[PALETTE[i % PALETTE.length]]));
    // Colour by overall rank so the biggest bot keeps the first colour across periods.
    const ranked = stacks(windowDays(data, "month"), data.daily, "turns").bots;
    ranked.forEach((bot, i) => colors.set(bot, t[PALETTE[i % PALETTE.length]]));
    page.child(chartCard(view, t, state, days, rows, colors));
    if (state.metric === "usd" && data.pricing?.checkedAt) page.child(div().text_size(11).text_color(t.muted).child(view.t("usage.pricing", { date: data.pricing.checkedAt, unknown: view.t("usage.unknown") })));

    // With an account pool the accounts block replaces the plain windows; engines outside the pool keep them.
    if (data.accounts.length) {
      page.child(accountsCard(view, t, data, now));
      const rest = uncoveredSubscription(data.subscription, data.accounts);
      if (rest.length) page.child(planCard(view, t, data, now, rest));
    } else {
      page.child(planCard(view, t, data, now));
    }
    page.child(tableCard(view, t, rows, ctx.wide));

    const costs = card(t, "usage-costs").child(cardHead(t, view.t("usage.costs")));
    costs.child(h_flex().px(16).pb(14).gap(18).flex_wrap()
      .children(USD_KEYS.map((key) => v_flex().gap(2).child(eyebrow(t, view.t(`usage.${key}`)))
        .child(mono(div()).text_size(13).font_semibold().text_color(totals[key] === null ? t.dim : t.foreground).child(formatUsd(totals[key], lang))))));
    page.child(costs);

    page.child(conversationsCard(view, t, data, days, state.bot, now));

    const alerts = card(t, "usage-alerts").child(cardHead(t, view.t("usage.alerts")));
    if (!data.alerts.length) alerts.child(div().px(16).pb(12).text_size(12).text_color(t.muted).child(view.t("usage.noAlerts")));
    data.alerts.forEach((alert, i) => {
      const text = view.t(`usage.alert.${alertKey(alert)}`, { value: amount(alert.value, lang), limit: amount(alert.limit, lang), engine: engineLabel(view, alert.engine), account: alert.account ?? "",
        window: alert.window === "weekly" ? view.t("usage.plan.weekly") : alert.window === "fiveHour" ? view.t("usage.plan.fiveHour") : "" });
      alerts.child(h_flex().id(`usage-alert-${i}`).min_h(34).px(16).py(6).gap(10).items_center().border_t(1).border_color(t.border)
        .child(icon("triangle-alert", 13, t.ansi3))
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(text || alert.kind)));
    });
    alerts.child(rule(t)).child(div().px(16).py(10).text_size(11).text_color(t.muted).child(view.t("usage.alertNote")));
    page.child(alerts);
    return page;
  },
};
