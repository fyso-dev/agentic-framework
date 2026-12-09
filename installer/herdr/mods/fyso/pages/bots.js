// Bots: native screen of the Fyso shell. The list is the live OpenMausBot roster (`/api/omb/bots`) with
// the version column from `/config/bot-versioning.json`; every change is a plan and an apply of the
// framework's `fyso-bot-architect` workflow (the operation behind the fyso_bot_plan/fyso_bot_apply tools),
// reviewed in a dialog first. No team.yaml is read or written here.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, icon, mascot, modal, mono, pageHeader, rule, searchField, tabsRow } from "../ui.js";
import { botTint } from "../mascot.js";
import { finished } from "../dag.js";
import {
  base64Utf8, botActivity, botRoster, filterRows, groupByTeam, liveState, lockOf, nativeBot, parseOutput, planMarker, scopeServers,
  soulFileLabel, splitModel, stateCounts, versionStatus, warningText,
} from "./bots-data.js";
import { renderEditor, openEditor } from "./bots-edit.js";

const POLL_MS = 5000;
const META_MS = 60000;
const ARCHITECT = "fyso-bot-architect";
const CAP = "workflow:fyso-bot-architect:run";

// ---- state -----------------------------------------------------------------------------------

function init(state) {
  if (!state.ready) {
    Object.assign(state, {
      ready: true, runtime: { status: "loading" }, versioning: { status: "loading" }, engines: null, observation: null,
      servers: null, serversNative: null, serversLoading: false, filters: { query: "", state: "all", team: "all", engine: "all" },
      selected: null, modal: null, review: null, importing: null, loading: false, metaUntil: 0, token: 0, form: null, native: null,
    });
  }
  return state;
}

const okJson = (answer) => answer.status >= 200 && answer.status < 300;

async function refresh(view, project, state, cx, force) {
  if (state.loading) return;
  state.loading = true;
  try {
    const [runtime, versioning] = await Promise.all([view.api(project, "GET", "/api/omb/bots"), view.api(project, "GET", "/config/bot-versioning.json")]);
    const before = JSON.stringify([state.runtime, state.versioning]);
    state.runtime = okJson(runtime) && Array.isArray(runtime.json?.bots) ? { status: "ok", bots: runtime.json.bots } : { status: "error", code: runtime.status };
    state.versioning = okJson(versioning) && versioning.json ? { status: "ok", data: versioning.json } : { status: "error", code: versioning.status };
    if (force || before !== JSON.stringify([state.runtime, state.versioning])) cx.notify();
  } finally { state.loading = false; }
  if (Date.now() >= state.metaUntil) { state.metaUntil = Date.now() + META_MS; void loadMeta(view, project, state, cx); }
}

/** Engines of the last setup check and the observability snapshot (activity of a bot). */
async function loadMeta(view, project, state, cx) {
  const can = state.can ?? (() => false);
  if (can("action:observability:read")) {
    const observation = await view.api(project, "GET", "/config/observability.json");
    state.observation = okJson(observation) && observation.json ? observation.json : null;
  }
  try {
    const dag = view.dag(project);
    const last = await dag.last("fyso-setup-check");
    if (last && (last.status === "succeeded" || last.status === "partially_succeeded")) {
      const outputs = await dag.outputs("fyso-setup-check", last.id);
      const check = parseOutput(outputs.check ?? outputs.CHECK);
      state.engines = Array.isArray(check?.engines) ? check.engines : null;
    }
  } catch { /* models fall back to the ones the roster already uses */ }
  cx.notify();
}

/** MCP servers a bot could use: the project's native OpenMausBot servers and the portable project ones. */
async function loadServers(view, project, state, cx) {
  if (state.serversLoading || state.servers) return;
  state.serversLoading = true;
  const native = await view.api(project, "GET", "/api/omb/mcp/servers");
  state.serversNative = okJson(native) && Array.isArray(native.json?.servers) ? native.json.servers.map((s) => ({ name: s.name, enabled: s.enabled })) : [];
  state.servers = [];
  cx.notify();
  if (state.can?.(CAP)) {
    const result = await runAction(view, project, cx, ARCHITECT, { OP: "connections" }, "RESULT");
    state.servers = result.ok && Array.isArray(result.output?.servers)
      ? result.output.servers.filter((s) => s.portable && !(s.sources ?? []).includes("project/omb-mcp.json")).map((s) => ({ name: s.name })) : [];
  }
  state.serversLoading = false;
  cx.notify();
}

// ---- running a workflow and following it (the panel's useDaguAction) -------------------------

/** Starts `name`, follows it to the end and reads its output `key`. Resolves {ok, output, error}. */
async function runAction(view, project, cx, name, params, key, isCurrent = () => true) {
  const dag = view.dag(project);
  let id;
  try { id = await dag.start(name, params); } catch (error) { return { ok: false, error: error.status ? `HTTP ${error.status}` : String(error.message ?? error) }; }
  for (let attempt = 0; ; attempt += 1) {
    if (!isCurrent()) return { ok: false, cancelled: true };
    let run;
    try { run = await dag.run(name, id); } catch { run = null; }
    if (run && finished(run.status)) {
      if (run.status !== "succeeded") return { ok: false, error: run.error ?? run.status };
      try {
        const outputs = await dag.outputs(name, id);
        return { ok: true, output: parseOutput(outputs[key] ?? outputs[key.toLowerCase()]) };
      } catch (error) { return { ok: false, error: error.status ? `HTTP ${error.status}` : "outputs" }; }
    }
    await cx.sleep(Math.min(1200, Math.round(200 * 1.5 ** attempt)));
  }
}

/** `OP=read` of one bot: its native entry for the editor. */
export function readBot(view, project, state, cx, id) {
  if (state.native?.id === id) return;
  state.native = { id, status: "loading" };
  cx.spawn(async (cx) => {
    const result = await runAction(view, project, cx, ARCHITECT, { OP: "read", BOT_ID: id }, "RESULT", () => state.native?.id === id);
    if (state.native?.id !== id) return;
    state.native = result.ok && result.output?.bot ? { id, status: "ok", entry: nativeBot(result.output.bot), revision: result.output.revision, mcpServers: result.output.mcpServers }
      : { id, status: "error", error: result.error ?? "read" };
    cx.notify();
  });
}

// ---- plan, review and apply (OP=plan, then OP=apply with the returned PLAN_ID) ---------------

function startPlan(view, cx, project, state, { action, botId, patch, name }) {
  const token = ++state.token;
  state.modal = { kind: "review" };
  state.review = { phase: "planning", action, name };
  cx.notify();
  cx.spawn(async (cx) => {
    const params = { OP: "plan", ACTION: action, BOT_ID: botId ?? "", BOT_B64: patch ? base64Utf8(JSON.stringify(patch)) : "" };
    const result = await runAction(view, project, cx, ARCHITECT, params, "RESULT", () => token === state.token);
    if (result.cancelled || token !== state.token) return;
    state.review = result.ok && result.output?.planId ? { phase: "ready", action, name, planId: result.output.planId, plan: result.output.preview ?? {}, request: { action, botId, patch, name } }
      : { phase: "planFailed", action, name, error: result.error, request: { action, botId, patch, name } };
    cx.notify();
  });
}

function applyReview(view, cx, project, state) {
  const token = ++state.token;
  const review = state.review;
  state.review = { ...review, phase: "applying" };
  cx.notify();
  cx.spawn(async (cx) => {
    const result = await runAction(view, project, cx, ARCHITECT, { OP: "apply", PLAN_ID: review.planId }, "RESULT");
    if (token !== state.token && !result.ok) return;
    if (result.ok) {
      state.review = { ...review, phase: "done", result: result.output ?? {} };
      state.native = null;
      await refresh(view, project, state, cx, true);
    } else state.review = { ...review, phase: "applyFailed", error: result.error };
    cx.notify();
  });
}

function closeModal(view, project, state, cx) {
  const done = state.review?.phase === "done";
  state.token += 1;
  state.modal = null;
  state.review = null;
  if (done && state.form) { view.dropFields("bots.edit"); state.form.area?.release?.(); state.form = null; view.navigate(cx, project, "bots"); }
  cx.notify();
}

function reviewModal(view, t, project, state, can) {
  const review = state.review ?? { phase: "planning" };
  const plan = review.plan ?? {};
  const total = (plan.created ?? 0) + (plan.changed ?? 0) + (plan.deleted ?? 0);
  const busy = review.phase === "applying" || review.phase === "planning";
  const body = v_flex().gap(10);
  const markerTone = { "+": t.ansi2, "-": t.ansi1, "~": t.ansi3, "·": t.muted };
  const failure = (title, error) => v_flex().gap(4).p(12).rounded(8).bg(`${t.blocked}1A`)
    .child(div().text_size(13).font_semibold().text_color(t.ansi1).child(`× ${title}`))
    .when(Boolean(error), (el) => el.child(mono(div()).text_size(12).text_color(t.foreground).child(String(error))));
  if (review.phase === "planning") body.child(div().py(16).text_size(13).text_color(t.muted).child(view.t("bots.preview.planning")));
  else if (review.phase === "planFailed") body.child(failure(view.t("bots.preview.planFailed"), review.error));
  else if (review.phase === "done") {
    body.child(v_flex().gap(6).py(10).items_center()
      .child(div().text_size(18).font_semibold().text_color(t.foreground).child(`✓ ${view.t("bots.preview.doneTitle")}`))
      .child(div().text_size(13).text_color(t.muted).child(view.t("bots.preview.doneSnapshot")))
      .when(Boolean(review.result?.commit), (el) => el.child(mono(div()).text_size(12).text_color(t.muted).child(String(review.result.commit).slice(0, 12)))));
  } else if (review.phase === "ready" && total === 0 && !(plan.plan ?? []).length) {
    body.child(v_flex().gap(4).py(14).items_center()
      .child(div().text_size(16).font_semibold().text_color(t.foreground).child(view.t("bots.preview.emptyTitle")))
      .child(div().text_size(13).text_color(t.muted).child(view.t("bots.preview.emptyBody"))));
  } else {
    const counts = [["created", plan.created], ["changed", plan.changed], ["deleted", plan.deleted]].filter(([, n]) => n > 0)
      .map(([k, n]) => view.t(`bots.preview.${k}`, { count: n })).join(", ");
    body.child(h_flex().gap(8).items_center().child(div().text_size(13).font_semibold().text_color(t.foreground).child(view.t("bots.preview.plan")))
      .child(div().text_size(13).text_color(t.muted).child(counts)));
    body.child(v_flex().gap(2).p(10).rounded(8).bg(t.raised)
      .children((plan.plan ?? []).map((line, i) => {
        const mark = planMarker(String(line));
        return h_flex().id(`plan-${i}`).gap(8).items_start()
          .child(mono(div()).w(14).flex_none().text_size(12).font_semibold().text_color(markerTone[mark]).child(mark === "-" ? "−" : mark))
          .child(mono(div()).flex_1().min_w(0).text_size(12).text_color(t.foreground).child(String(line)));
      })));
    if ((plan.warnings ?? []).length) {
      body.child(v_flex().gap(4).p(10).rounded(8).bg(`${t.working}1A`)
        .child(div().text_size(12).font_semibold().text_color(t.ansi3).child(view.t("bots.preview.warnings")))
        .children(plan.warnings.map((w, i) => mono(div()).id(`warn-${i}`).text_size(12).text_color(t.foreground).child(warningText(w)))));
    }
    if (review.action === "delete") body.child(div().p(10).rounded(8).bg(`${t.working}1A`).text_size(12).text_color(t.foreground).child(view.t("bots.preview.deleteHistoryWarning")));
    body.child(div().text_size(12).text_color(t.muted).child(view.t("bots.preview.snapshotNote")));
    if (review.phase === "applyFailed") body.child(failure(view.t("bots.preview.failedTitle"), review.error));
  }
  const actions = [];
  if (review.phase === "done") actions.push(button(t, "rv-close", { label: view.t("close"), variant: "solid", onClick: (_e, cx) => closeModal(view, project, state, cx) }));
  else {
    actions.push(button(t, "rv-cancel", { label: view.t("cancel"), disabled: review.phase === "applying", onClick: (_e, cx) => closeModal(view, project, state, cx) }));
    if (review.phase === "planFailed") actions.push(button(t, "rv-retry", { label: view.t("retry"), variant: "solid", onClick: (_e, cx) => startPlan(view, cx, project, state, review.request) }));
    else actions.push(view.gated(t, "rv-apply", { label: view.t(review.phase === "applying" ? "bots.preview.applying" : review.phase === "applyFailed" ? "retry" : "bots.preview.apply"),
      variant: review.action === "delete" ? "destructive" : "violet", disabled: review.phase === "planning" || (review.phase === "ready" && total === 0 && !(plan.plan ?? []).length) || review.phase === "applying",
      onClick: (_e, cx) => (review.phase === "applyFailed" ? startPlan(view, cx, project, state, review.request) : applyReview(view, cx, project, state)) }, can(CAP), CAP));
  }
  return modal(t, { id: "bots-review", title: view.t("bots.preview.title", { name: review.name ?? "" }), subtitle: view.t("bots.preview.subtitle"),
    body, actions, width: 600, onClose: (cx) => { if (!busy) closeModal(view, project, state, cx); } });
}

function deleteModal(view, t, project, state) {
  const m = state.modal;
  const close = (_e, cx) => { state.modal = null; cx.notify(); };
  return modal(t, { id: "bots-confirm", title: view.t("edit.deleteTitle", { name: m.name }), width: 440,
    body: div().text_size(13).text_color(t.muted).child(view.t("edit.deleteBody")),
    actions: [button(t, "cf-cancel", { label: view.t("cancel"), onClick: close }),
      button(t, "cf-ok", { label: view.t("edit.delete"), variant: "destructive", onClick: (_e, cx) => startPlan(view, cx, project, state, { action: "delete", botId: m.id, name: m.name }) })],
    onClose: (cx) => { state.modal = null; cx.notify(); } });
}

function importBot(view, cx, project, state, row) {
  state.importing = row.id;
  cx.notify();
  cx.spawn(async (cx) => {
    const result = await runAction(view, project, cx, ARCHITECT, { OP: "import", BOT_ID: row.id }, "RESULT");
    state.importing = null;
    view.toast(result.ok ? "bots.imported" : "bots.importFailed", result.ok ? "success" : "error", { name: row.name });
    state.metaUntil = 0;
    await refresh(view, project, state, cx, true);
    cx.notify();
  });
}

// ---- list ------------------------------------------------------------------------------------

function versionBadge(view, t, row, inventory) {
  const version = versionStatus(row, inventory);
  return badge(t, view.t(`bots.version.${version}`), version === "native" ? "warning" : version === "project" ? "success" : "neutral");
}

function listCard(view, t, project, ctx, state, groups, shown) {
  const rowH = ctx.compact ? 40 : 50;
  const wide = ctx.wide;
  const inventory = state.versioning.status === "ok" ? state.versioning.data : undefined;
  const col = (label, w) => mono(div()).w(w).flex_none().text_size(10).font_semibold().text_color(t.dim).child(label.toUpperCase());
  const head = h_flex().w_full().h(30).px(16).gap(12).items_center().flex_none()
    .child(mono(div()).flex_1().min_w(0).text_size(10).font_semibold().text_color(t.dim).child(view.t("bots.col.bot").toUpperCase()))
    .when(wide, (el) => el.child(col(view.t("bots.col.model"), 160)))
    .child(col(view.t("bots.col.state"), 150)).child(col(view.t("bots.col.version"), 150));
  const list = card(t, "bots-list").flex_1().min_w(0).child(head);
  const grouped = groups.some((g) => g.team);
  let n = 0;
  for (const group of groups) {
    const visible = group.rows.filter((r) => shown.has(r));
    if (grouped && visible.length) {
      list.child(h_flex().px(16).py(6).gap(8).items_center().border_t(1).border_color(t.border).bg(t.raised)
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child(group.team || view.t("bots.team.none")))
        .child(mono(div()).text_size(11).text_color(t.muted).child(String(group.rows.length))));
    }
    for (const row of visible) {
      n += 1;
      const current = state.selected === row.key;
      list.child(h_flex().id(`bot-row-${n}`).h(rowH).px(16).gap(12).flex_none().items_center().border_t(1).border_color(t.border)
        .bg(current ? t.selected : "#00000000").cursor_pointer().hover((s) => s.bg(current ? t.selected : t.hover))
        .on_click((_e, cx) => { state.selected = row.key; cx.notify(); })
        .child(h_flex().flex_1().min_w(0).gap(10).items_center()
          .child(mascot(t, view.mascotOf?.(row.name), row.name, 26, botTint(row.live?.color)))
          .child(v_flex().min_w(0).gap(1)
            .child(div().text_size(13).font_medium().text_color(t.foreground).truncate().child(row.name))
            .when(Boolean(row.title), (el) => el.child(div().text_size(11).text_color(t.muted).truncate().child(row.title)))))
        .when(wide, (el) => el.child(mono(div()).w(160).flex_none().text_size(11).text_color(t.muted).truncate().child(splitModel(row.model).modelId || "—")))
        .child(div().w(150).flex_none().child(view.botBadge(t, { state: liveState(row.live) })))
        .child(div().w(150).flex_none().child(versionBadge(view, t, row, inventory))));
    }
  }
  return list;
}

function detailCard(view, t, project, ctx, state, row) {
  const box = card(t, "bots-detail").flex_none().p(16).gap(12);
  if (ctx.wide) box.w(340);
  if (!row) return box.child(div().text_size(13).text_color(t.muted).child(view.t("bots.detail.none")));
  const can = ctx.can;
  const kv = (label, value, monoText) => h_flex().gap(10).items_start()
    .child(div().w(96).flex_none().text_size(12).text_color(t.muted).child(label))
    .child((monoText ? mono(div()) : div()).flex_1().min_w(0).text_size(12).text_color(t.foreground).child(value));
  box.child(h_flex().gap(10).items_center()
    .child(mascot(t, view.mascotOf?.(row.name), row.name, 36, botTint(row.live?.color)))
    .child(v_flex().min_w(0).gap(2)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).truncate().child(row.name))
      .child(div().text_size(12).text_color(t.muted).truncate().child(row.title || (row.chief ? "Chief of Staff" : "—")))));
  if (row.live?.description && row.live.description !== row.title) box.child(div().text_size(12).text_color(t.muted).child(String(row.live.description)));
  const { engine, modelId } = splitModel(row.model);
  const servers = scopeServers(row.live?.toolScope);
  box.child(rule(t))
    .child(kv(view.t("bots.detail.engine"), (state.engines ?? []).find((e) => e.id === engine)?.label ?? (engine || "—")))
    .child(kv(view.t("bots.detail.model"), modelId || "—", true))
    .child(kv(view.t("bots.detail.connectors"), servers.length ? servers.join(", ") : "—"));
  const activity = botActivity(state.observation, { name: row.name, id: row.id });
  if (activity) {
    box.child(kv(view.t("bots.detail.activity"), view.t("bots.detail.activityLine", { conversations: view.n(activity.conversations), tools: view.n(activity.tools), failed: view.n(activity.failed) })
      + (activity.usd === null ? "" : ` · $${activity.usd.toFixed(2)}`)));
  }
  const lock = lockOf(row, "update");
  const actions = h_flex().gap(8).flex_wrap();
  actions.child(view.gated(t, "bot-chat", { label: view.t("message"), icon: "message", variant: "violet", disabled: !ctx.online,
    onClick: (_e, cx) => view.openBotChat(cx, project, { id: row.id, name: row.name }) }, can("app:omb"), "app:omb"));
  actions.child(view.gated(t, "bot-edit", { label: view.t("bots.edit"), disabled: Boolean(lock), tooltip: lock ? view.t(`bots.lock.${lock}`) : undefined,
    onClick: (_e, cx) => openEditor(view, cx, project, row) }, can(CAP), CAP));
  const inventory = state.versioning.status === "ok" ? state.versioning.data : undefined;
  const version = versionStatus(row, inventory);
  if (version === "native" || version === "snapshot") {
    const dirty = inventory?.projectDirty;
    actions.child(view.gated(t, "bot-import", { label: view.t(state.importing === row.id ? "bots.importing" : "bots.import"), icon: "arrow-right",
      disabled: Boolean(dirty) || state.importing !== null, onClick: (_e, cx) => importBot(view, cx, project, state, row) }, can(CAP), CAP));
  }
  box.child(actions);
  if (lock) box.child(div().text_size(12).text_color(t.muted).child(view.t(`bots.lock.${lock}`)));
  if (version === "native" || version === "snapshot") box.child(div().text_size(12).text_color(t.muted).child(view.t("bots.importHint")));
  if (inventory?.projectDirty && (version === "native" || version === "snapshot")) box.child(div().text_size(12).text_color(t.muted).child(view.t("bots.importDirtyHint")));
  return box;
}

function cycle(options, current) {
  const at = options.findIndex((o) => o.id === current);
  return options[(at + 1) % options.length].id;
}

function listView(view, t, project, ctx, state) {
  const can = ctx.can;
  const roster = botRoster(state.runtime.status === "ok" ? state.runtime.bots : []);
  const groups = groupByTeam(roster);
  const filters = state.filters;
  const query = view.field("bots.search", { placeholder: view.t("bots.search") });
  filters.query = query.value();
  const shownRows = filterRows(roster, filters);
  const shown = new Set(shownRows);
  const counts = stateCounts(roster);
  if (!roster.some((r) => r.key === state.selected)) state.selected = roster[0]?.key ?? null;
  const selected = roster.find((r) => r.key === state.selected);
  const chief = roster.find((r) => r.chief);
  const subtitle = roster.length ? `${view.t("bots.sub", { count: roster.length })}${chief ? ` · ${view.t("chiefIs", { name: chief.name })}` : ""}` : view.t("bots.subtitle");
  const architect = roster.find((r) => /^bot architect$/i.test(r.name));
  const root = v_flex().gap(14);

  root.child(pageHeader(t, {
    eyebrow: `${view.t("environment")} · ${project.name}`, title: view.t("navBots"), subtitle,
    actions: [
      view.gated(t, "bots-manage", { label: view.t("bots.manage"), icon: "message", size: "md", disabled: !architect || !ctx.online, tooltip: architect ? undefined : view.t("bots.noArchitect"),
        onClick: (_e, cx) => view.openBotChat(cx, project, { id: architect.id, name: architect.name }) }, can("app:omb"), "app:omb"),
      view.gated(t, "bots-add", { label: view.t("bots.add"), icon: "plus", variant: "violet", size: "md", disabled: state.runtime.status !== "ok",
        onClick: (_e, cx) => openEditor(view, cx, project, null) }, can(CAP), CAP),
    ],
  }));
  if (state.runtime.status === "error") {
    root.child(h_flex().w_full().p(12).gap(12).items_center().rounded(10).bg(`${t.blocked}1A`).border_1().border_color(`${t.blocked}55`)
      .child(div().flex_1().text_size(13).text_color(t.foreground).child(view.t("bots.loadError", { what: "OpenMausBot", code: state.runtime.code || "—" })))
      .child(button(t, "bots-retry", { label: view.t("retry"), onClick: (_e, cx) => { state.until = 0; void refresh(view, project, state, cx, true); } })));
  }
  if (state.versioning.status === "error") root.child(div().p(12).rounded(10).bg(`${t.working}1A`).text_size(13).text_color(t.foreground).child(view.t("bots.versionUnavailable")));

  const teamOptions = [{ id: "all", label: view.t("bots.filter.all") }, ...groups.filter((g) => g.team).map((g) => ({ id: g.team, label: g.team }))];
  const engines = [...new Set(roster.map((r) => splitModel(r.model).engine).filter(Boolean))];
  const engineOptions = [{ id: "all", label: view.t("bots.filter.all") }, ...engines.map((id) => ({ id, label: (state.engines ?? []).find((e) => e.id === id)?.label ?? id }))];
  const labelOf = (options, id) => options.find((o) => o.id === id)?.label ?? view.t("bots.filter.all");
  const cycleButton = (id, caption, options, key) => button(t, id, { label: `${caption}: ${labelOf(options, filters[key])}`, variant: "outline", size: "sm",
    onClick: (_e, cx) => { filters[key] = cycle(options, filters[key]); cx.notify(); } });
  root.child(h_flex().w_full().gap(10).items_center().flex_wrap()
    .child(searchField(t, query, { width: 260 }))
    .child(tabsRow(t, "bots-state", [
      { id: "all", label: view.t("bots.filter.all"), count: counts.all }, { id: "blocked", label: view.t("bots.filter.blocked"), count: counts.blocked },
      { id: "working", label: view.t("bots.filter.working"), count: counts.working }, { id: "idle", label: view.t("bots.filter.idle"), count: counts.idle },
    ], filters.state, (id, cx) => { filters.state = id; cx.notify(); }))
    .when(teamOptions.length > 1, (el) => el.child(cycleButton("bots-team-filter", view.t("bots.filter.team"), teamOptions, "team")))
    .when(engineOptions.length > 2, (el) => el.child(cycleButton("bots-engine-filter", view.t("bots.filter.engine"), engineOptions, "engine"))));

  if (state.runtime.status === "loading") {
    root.child(card(t, "bots-loading").p(16).child(div().text_size(13).text_color(t.muted).child(view.t("loading"))));
  } else if (!roster.length) {
    root.child(card(t, "bots-empty").p(24).gap(6).items_center()
      .child(icon("bot", 22, t.muted))
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("bots.emptyTitle")))
      .child(div().text_size(12).text_color(t.muted).child(view.t("bots.emptyBody"))));
  } else {
    const list = listCard(view, t, project, ctx, state, groups, shown);
    if (!shownRows.length) list.child(div().px(16).py(14).text_size(12).text_color(t.muted).child(view.t("bots.noMatches")));
    const detail = detailCard(view, t, project, ctx, state, selected);
    root.child(ctx.wide ? h_flex().w_full().gap(14).items_start().child(list).child(detail) : v_flex().w_full().gap(14).child(list).child(detail));
  }
  root.child(div().text_size(11).text_color(t.muted).child(view.t("bots.footer", { count: roster.length })));
  return root;
}

export default {
  id: "bots",
  icon: "bot",
  label: "navBots",
  strings: "bots",
  access: (view, project) => view.allows(project, "page:panel:bots"),
  async load(view, project, state, cx) {
    init(state);
    // The editor needs the bot's native entry (OP=read), asked once per bot while its route is shown.
    const route = view.routeOf?.(project.id);
    if (route?.id === "bots" && typeof route.arg === "string" && route.arg.startsWith("edit:") && state.can?.(CAP)) readBot(view, project, state, cx, route.arg.slice(5));
    if (Date.now() < state.until) return;
    state.until = Date.now() + POLL_MS;
    await refresh(view, project, state, cx, false);
  },
  render(view, t, project, ctx) {
    const state = init(ctx.state);
    state.can = ctx.can;
    const arg = ctx.route.arg;
    if (typeof arg === "string" && (arg === "new" || arg.startsWith("edit:"))) {
      const roster = botRoster(state.runtime.status === "ok" ? state.runtime.bots : []);
      return renderEditor(view, t, project, ctx, { state, roster,
        back: (cx) => view.navigate(cx, project, "bots"),
        read: (cx, id) => readBot(view, project, state, cx, id),
        loadServers: (cx) => void loadServers(view, project, state, cx),
        plan: (cx, request) => startPlan(view, cx, project, state, request),
        confirmDelete: (cx, id, name) => { state.modal = { kind: "delete", id, name }; cx.notify(); } });
    }
    if (state.form) { view.dropFields("bots.edit"); state.form.area?.release?.(); state.form = null; state.native = null; }
    return listView(view, t, project, ctx, state);
  },
  modal(view, t, project, ctx) {
    const state = ctx.state;
    if (!state.ready || !state.modal) return null;
    return state.modal.kind === "review" ? reviewModal(view, t, project, state, ctx.can) : deleteModal(view, t, project, state);
  },
};
