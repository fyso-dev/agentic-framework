// Projects v2 metadata rendered as native GPUI controls. No web view and no GitHub mutations.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, modal, mono, pageHeader, tabsRow, mascot, tone } from "../ui.js";
import { githubProject, service } from "../project.js";
import { itemHistories, currentStage, historySummary } from "../task-history.js";
import { boardColumnWidth, filteredBoard } from "./github-project-data.js";
import { refreshBoard, refreshTaskHistory } from "./github-project-state.js";

const columnColor = (t, color) => ({ GREEN: t.done, YELLOW: t.working, RED: t.blocked, BLUE: t.ansi4,
  PURPLE: t.ansi5, PINK: t.ansi5, ORANGE: t.working, GRAY: t.dim }[color] ?? t.dim);

async function load(view, project, state, cx, force = false) {
  await Promise.all([
    refreshBoard(state, () => githubProject(project), force),
    project?.id && project?.panelUrl ? refreshTaskHistory(state,
      () => service(project, "task-history", view.taskHistoryWorkflow ?? "canary-task"),
      JSON.stringify([project.id, project.panelUrl]), force) : null,
  ]);
  cx.notify();
}

function itemCard(view, t, item, ctx) {
  const state = ctx.state;
  const kind = item.type === "PullRequest" ? "PR" : item.type === "Issue" ? "Issue" : view.t("ghp.draft");
  const title = item.title ?? view.t("ghp.restricted");
  const history = itemHistories(state.histories, item);
  const latest = history.length ? history[history.length - 1] : null;
  return card(t, `github-item-${item.id}`).w_full().p(12).gap(8).flex_none().cursor_pointer()
    .hover((s) => s.border_color(t.accent))
    .on_click((_e, cx) => { state.selected = item.id; state.approvalMessage = null; state.approvalOverride = null; state.showDescription = false; state.showPrevious = false; cx.notify(); })
    .child(mono(div()).text_size(10).text_color(t.muted).truncate().child(`${item.repository ?? view.t("ghp.draft")} ${item.number ? `#${item.number}` : ""}`))
    .child(div().text_size(13).font_medium().text_color(t.foreground).child(title))
    .child(h_flex().gap(5).flex_wrap().items_center()
      .child(badge(t, kind, item.type === "PullRequest" ? "violet" : "neutral"))
      .when(!!item.state && item.state !== "OPEN", (el) => el.child(badge(t, item.state, "neutral")))
      .children(item.labels.slice(0, 2).map((label) => badge(t, label.name, "neutral")))
      .when(item.labels.length > 2, (el) => el.child(badge(t, `+${item.labels.length - 2}`, "neutral"))))
    .when(!!latest, (el) => {
      const row = currentStage(latest);
      if (!row) return el;
      const waiting = row.phase === "approval" && row.status === "waiting";
      const review = latest.rows.filter((r) => r.phase === "review" && r.status !== "recorded").at(-1);
      if (waiting) el.child(badge(t, view.t("history.awaitingYou"), "warning"));
      if (waiting && review?.verdict) el.child(verdictBadge(view, t, review));
      el.child(h_flex().gap(6).items_center()
        .when(!!row.botId, (line) => line.child(botAvatar(t, row, 18)))
        .child(div().text_size(12).text_color(waiting ? t.working : t.foreground)
          .child(view.t(row.status === "failed" ? "history.stoppedAt" : "history.now", {actor: waiting ? view.t("history.you") : actorName(view, row), phase: phaseName(view, row)}))));
      const phases = latest.rows.filter((r) => r.status !== "recorded");
      el.child(h_flex().gap(4).items_center().children(phases.map((r) => div().size(6).rounded_full()
        .bg(r.status === "succeeded" ? t.done : r.status === "failed" ? t.blocked : ["waiting", "running"].includes(r.status) ? t.working : t.dim)
        .tooltip(`${phaseName(view, r)} · ${view.t(`history.status.${r.status}`)}`)))
        .child(div().text_size(11).text_color(t.muted).child(view.t(`history.status.${latest.status}`))));
      return el;
    })
    .when(item.assignees.length > 0, (el) => el.child(div().text_size(11).text_color(t.muted)
      .child(item.assignees.map((person) => `@${person.login}`).join(" · "))));
}

function render(view, t, project, ctx) {
  const state = ctx.state, board = state.board;
  const refresh = (_e, cx) => { state.until = 0; cx.spawn(async (cx) => load(view, project, state, cx, true)); cx.notify(); };
  const root = v_flex().size_full().min_w(0).min_h(0).gap(12)
    .child(pageHeader(t, { eyebrow: view.t("githubProject.title"), title: board?.title ?? view.t("githubProject.tasks"),
      subtitle: view.t("ghp.native"), actions: [button(t, "github-refresh", { label: view.t("ghp.refresh"), icon: "rotate-ccw", variant: "secondary", size: "sm", disabled: state.loading, onClick: refresh })] }).flex_none());
  if (state.error) root.child(div().flex_none().rounded(8).p(12).bg(t.raised).text_size(13).text_color(t.muted)
    .child(view.t(state.stale ? "ghp.stale" : `ghp.error.${state.error}`)));
  if (!board) return root.child(div().text_size(13).text_color(t.muted).child(view.t(state.error ? "ghp.noData" : "ghp.loading")));
  const repositories = [...new Set(board.columns.flatMap((column) => column.items.map((item) => item.repository).filter(Boolean)))];
  const filter = repositories.includes(state.repository) ? state.repository : "all";
  root.child(h_flex().flex_none().gap(12).items_center().flex_wrap()
    .child(badge(t, view.t("ghp.cards", { count: board.count }), "info"))
    .child(div().text_size(11).text_color(t.muted).child(view.t("ghp.updated", { at: new Date(board.fetchedAt).toLocaleString(view.lang === "en" ? "en" : "es") })))
    .when(board.archived > 0, (el) => el.child(div().text_size(11).text_color(t.dim).child(view.t("ghp.archived", { count: board.archived })))));
  root.child(tabsRow(t, "github-repository", [{ id: "all", label: view.t("ghp.allRepos") }, ...repositories.map((id) => ({ id, label: id }))],
    filter, (id, cx) => { state.repository = id; cx.notify(); }).flex_none());
  if (board.truncated || board.view?.filter) root.child(div().text_size(12).text_color(t.working)
    .child(view.t(board.truncated ? "ghp.partialFields" : "ghp.filterNotice", { filter: board.view?.filter ?? "" })));
  const columns = filteredBoard(board, filter);
  const columnWidth = boardColumnWidth(ctx.width, columns.length);
  root.child(h_flex().id("github-native-board").w_full().flex_1().min_h(0).min_w(0).gap(12).items_start().overflow_x_scroll()
    .children(columns.map((column) => v_flex().id(`github-column-${column.id}`).w(columnWidth).h_full().flex_none().rounded(10)
      .border_1().border_color(t.border).bg(t.raised)
      .child(h_flex().h(42).px(12).gap(8).items_center().flex_none()
        .child(div().size(8).rounded_full().bg(columnColor(t, column.color)))
        .child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child(column.name ?? view.t("ghp.unassigned")))
        .child(mono(div()).text_size(11).text_color(t.muted).child(view.n(column.items.length))))
      .child(v_flex().id(`github-column-items-${column.id}`).flex_1().min_h(0).p(8).gap(8).overflow_y_scrollbar()
        .when(column.items.length === 0, (el) => el.child(div().p(10).text_size(12).text_color(t.dim).child(view.t("ghp.emptyColumn"))))
        .children(column.items.map((item) => itemCard(view, t, item, ctx)))))));
  return root;
}

function historyTime(value) {
  const date = new Date(value), pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const phaseName = (view, row) => {
  const key = `history.phase.${row.phase}`, label = view.t(key);
  return label === key ? row.phase : label;
};
const actorName = (view, row) => row.actor ?? view.t(`history.actor.${row.actorKind}`);
const botAvatar = (t, row, size) => mascot(t, row.mascotPath, row.actor ?? "?", size);
function verdictBadge(view, t, row) {
  return badge(t, view.t(`history.verdict.${row.verdict ?? "unknown"}`), row.verdict === "changes" ? "warning" : row.verdict === "accepted" ? "success" : "neutral");
}

function itemModal(view, t, project, ctx) {
  const state = ctx.state;
  const item = state.board?.columns.flatMap((column) => column.items).find((item) => item.id === state.selected);
  if (!item) return null;
  const close = (cx) => { state.selected = null; state.approvalOverride = null; cx.notify(); };
  const history = itemHistories(state.histories, item), latest = history.at(-1);
  const gate = latest?.rows.find((row) => row.phase === "approval" && row.status === "waiting");
  const review = latest?.rows.filter((row) => row.phase === "review" && row.status !== "recorded").at(-1);
  const body = v_flex().gap(14);
  const actions = [button(t, "github-copy-reference", {label: view.t("ghp.copyReference"), variant: "ghost", onClick: () => view.copy(JSON.stringify(item.correlation))})];
  const openThread = (row, run) => (_e, cx) => view.openWorkflowConversation?.(cx, {...row, taskId: run.taskId, bot: {id: row.botId, name: actorName(view, row)}});
  if (state.historyError) body.child(div().text_size(12).text_color(t.working).child(view.t("history.stale")));
  if (state.approvalMessage) body.child(div().text_size(12).text_color(t.working).child(view.t(state.approvalMessage)));
  if (gate) {
    const key = `${latest.runId}/${gate.approvalIteration}`;
    const decide = (decision, confirmed = false) => (_e, cx) => {
      if (state.approvalBusy || state.historyError) return;
      if (decision === "approve" && review?.verdict === "changes" && !confirmed) {
        state.approvalOverride = key; cx.notify(); return;
      }
      state.approvalBusy = gate.id; state.approvalMessage = null; state.approvalOverride = null; cx.notify();
      cx.spawn(async (cx) => {
        try {
          const answer = await service(project, "task-approval", view.taskHistoryWorkflow ?? "canary-task", latest.runId,
            JSON.stringify({decision, source: latest.source, iteration: gate.approvalIteration}));
          state.approvalMessage = answer?.ok ? "history.approvalSaved" : "history.approvalFailed";
          await load(view, project, state, cx, true);
        } catch { state.approvalMessage = "history.approvalFailed"; }
        finally { state.approvalBusy = null; cx.notify(); }
      });
    };
    const disabled = !!state.approvalBusy || !!state.historyError;
    const panel = v_flex().id("task-decision-panel").p(14).gap(8).rounded(8).border_1().border_color(t.working).bg(tone(t, "warning").bg)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t(review?.verdict === "changes" ? "history.changesTitle" : "history.awaitingYou")))
      .child(div().text_size(12).text_color(t.muted).child(view.t(review?.verdict === "changes" ? "history.changesHint" : "history.decisionHint")));
    if (gate.startedAt) panel.child(div().text_size(11).text_color(t.muted).child(view.t("history.since", {at: historyTime(gate.startedAt)})));
    if (review) {
      panel.child(h_flex().gap(8).items_center().child(botAvatar(t, review, 22))
        .child(div().text_size(13).text_color(t.foreground).child(actorName(view, review))).child(verdictBadge(view, t, review)));
      if (review.result) panel.child(div().text_size(12).text_color(t.foreground).child(historySummary(review.result, 320)));
      if (review.threadId && review.botId) panel.child(button(t, `decision-thread-${review.id}`, {label: view.t("history.openReview"), variant: "ghost", onClick: openThread(review, latest)}));
    }
    body.child(panel);
    if (state.approvalOverride === key) {
      actions.push(v_flex().gap(4).child(div().text_size(12).text_color(t.working).child(view.t("history.confirmOverride")))
        .child(h_flex().gap(6).child(button(t, `confirm-approve-${gate.id}`, {label: view.t("history.confirmApprove"), disabled, onClick: decide("approve", true)}))
          .child(button(t, "cancel-approval-override", {label: view.t("history.cancel"), variant: "ghost", onClick: (_e, cx) => {state.approvalOverride = null; cx.notify();}}))));
    } else {
      if (gate.canApprove) actions.push(button(t, `approve-${gate.id}`, {label: view.t(review?.verdict === "changes" ? "history.override" : "history.approve"), variant: review?.verdict === "changes" ? "secondary" : "solid", disabled, onClick: decide("approve")}));
      if (gate.canPushBack) actions.push(button(t, `pushback-${gate.id}`, {label: view.t("history.pushBack"), variant: review?.verdict === "changes" ? "solid" : "secondary", disabled, onClick: decide("push-back")}));
    }
  }
  body.child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("history.title")));
  if (!history.length) body.child(div().text_size(13).text_color(t.muted).child(view.t("history.empty")));
  const renderRow = (row, run, attemptCount = 1) => {
    const step = v_flex().id(`timeline-${row.id}`).p(row.actorKind === "workflow" ? 8 : 12).gap(6).rounded(8).border_1().border_color(row.status === "waiting" ? t.working : t.border);
    const heading = h_flex().gap(8).items_center().flex_wrap();
    if (row.botId) heading.child(botAvatar(t, row, 22));
    heading.child(div().flex_1().min_w(0).text_size(13).font_semibold().text_color(t.foreground).child(`${phaseName(view, row)} · ${actorName(view, row)}`));
    heading.child(badge(t, view.t(row.phase === "review" && row.status === "succeeded" ? "history.reviewDone" : `history.status.${row.status}`), row.status === "waiting" ? "warning" : row.status === "failed" ? "danger" : "neutral"));
    if (row.phase === "review" && row.status === "succeeded") heading.child(verdictBadge(view, t, row));
    step.child(heading);
    const times = [row.startedAt, row.finishedAt].filter(Boolean).map(historyTime).join(" → ");
    if (times) step.child(mono(div()).text_size(11).text_color(t.muted).child(times));
    if (attemptCount > 1) step.child(div().text_size(11).text_color(t.muted).child(view.t("history.attempt", {n: attemptCount, total: attemptCount})));
    if (row.error || row.result) step.child(div().text_size(12).text_color(t.muted).child(historySummary(row.error ?? row.result)));
    if (row.threadId && row.botId) step.child(button(t, `history-thread-${row.id}`, {label: view.t("history.open"), variant: "ghost", onClick: openThread(row, run)}));
    else if (row.actorKind === "agent" && row.status !== "not_started") step.child(div().text_size(11).text_color(t.dim)
      .child(view.t(row.conversationRecorded ? "history.conversationUnavailable" : "history.conversationMissing")));
    return step;
  };
  const renderRun = (run, current) => {
    const section = v_flex().gap(8).child(h_flex().gap(8).items_center()
      .child(div().flex_1().min_w(0).text_size(13).font_semibold().text_color(t.foreground)
        .child(current ? view.t("history.currentRun") : view.t("history.datedRun", {at: run.startedAt ? historyTime(run.startedAt) : view.t("history.unknownTime")})))
      .child(badge(t, view.t(`history.status.${run.status}`), run.status === "waiting" ? "warning" : "neutral")));
    for (const row of run.rows.filter((r) => r.status !== "recorded")) {
      const attempts = run.rows.filter((r) => r.phase === row.phase && r.status === "recorded");
      section.child(renderRow(row, run, attempts.length + 1));
      if (attempts.length) {
        const key = `${run.runId}/${row.phase}`;
        section.child(button(t, `attempts-${key}`, {label: view.t("history.previousAttempts", {count: attempts.length}), variant: "ghost",
          onClick: (_e, cx) => {state.expandedAttempts ??= {}; state.expandedAttempts[key] = !state.expandedAttempts[key]; cx.notify();}}));
        if (state.expandedAttempts?.[key]) attempts.forEach((attempt, index) => section.child(v_flex().pl(16).gap(4)
          .child(div().text_size(11).text_color(t.muted).child(view.t("history.attempt", {n: index + 1, total: attempts.length + 1})))
          .child(renderRow(attempt, run))));
      }
    }
    return section;
  };
  if (latest) body.child(renderRun(latest, true));
  if (history.length > 1) {
    body.child(button(t, "history-previous-runs", {label: view.t("history.previousRuns", {count: history.length - 1}), variant: "ghost",
      onClick: (_e, cx) => {state.showPrevious = !state.showPrevious; cx.notify();}}));
    if (state.showPrevious) history.slice(0, -1).reverse().forEach((run) => body.child(renderRun(run, false)));
  }
  body.child(button(t, "github-show-description", {label: view.t(state.showDescription ? "history.hideDescription" : "history.description"), variant: "ghost",
    onClick: (_e, cx) => {state.showDescription = !state.showDescription; cx.notify();}}));
  if (state.showDescription) body.child(div().text_size(12).text_color(t.muted).child(historySummary(item.body || view.t("ghp.noDescription"), 10000)));
  actions.push(button(t, "github-close-detail", {label: view.t("ghp.close"), variant: "ghost", onClick: (_e, cx) => close(cx)}));
  return modal(t, {id: "github-task-detail", width: 820, title: item.title ?? view.t("ghp.restricted"),
    subtitle: `${item.repository ?? view.t("ghp.draft")}${item.number ? ` #${item.number}` : ""}`, body, onClose: close, actions});
}

export default { id: "github-project", icon: "git-branch", label: "githubProject.tasks", nav: false, strings: "github-project",
  access: () => true, load, render, modal: itemModal };
