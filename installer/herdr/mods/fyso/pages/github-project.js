// Projects v2 metadata rendered as native GPUI controls. No web view and no GitHub mutations.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, modal, mono, pageHeader, tabsRow } from "../ui.js";
import { githubProject } from "../project.js";
import { boardColumnWidth, filteredBoard } from "./github-project-data.js";
import { refreshBoard } from "./github-project-state.js";

const columnColor = (t, color) => ({ GREEN: t.done, YELLOW: t.working, RED: t.blocked, BLUE: t.ansi4,
  PURPLE: t.ansi5, PINK: t.ansi5, ORANGE: t.working, GRAY: t.dim }[color] ?? t.dim);

async function load(view, project, state, cx, force = false) {
  await refreshBoard(state, () => githubProject(project), force);
  cx.notify();
}

function itemCard(view, t, item, ctx) {
  const state = ctx.state;
  const kind = item.type === "PullRequest" ? "PR" : item.type === "Issue" ? "Issue" : view.t("ghp.draft");
  const title = item.title ?? view.t("ghp.restricted");
  return card(t, `github-item-${item.id}`).w_full().p(12).gap(8).flex_none().cursor_pointer()
    .hover((s) => s.border_color(t.accent))
    .on_click((_e, cx) => { state.selected = item.id; cx.notify(); })
    .child(mono(div()).text_size(10).text_color(t.muted).truncate().child(`${item.repository ?? view.t("ghp.draft")} ${item.number ? `#${item.number}` : ""}`))
    .child(div().text_size(13).font_medium().text_color(t.foreground).child(title))
    .child(h_flex().gap(5).flex_wrap().items_center()
      .child(badge(t, kind, item.type === "PullRequest" ? "violet" : "neutral"))
      .when(!!item.state && item.state !== "OPEN", (el) => el.child(badge(t, item.state, "neutral")))
      .children(item.labels.map((label) => badge(t, label.name, "neutral"))))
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

function itemModal(view, t, project, ctx) {
  const state = ctx.state;
  const item = state.board?.columns.flatMap((column) => column.items).find((item) => item.id === state.selected);
  if (!item) return null;
  const close = (cx) => { state.selected = null; cx.notify(); };
  const body = v_flex().gap(12)
    .child(div().text_size(13).text_color(t.foreground).child(item.body || view.t("ghp.noDescription")))
    .when(item.assignees.length > 0, (el) => el.child(div().text_size(12).text_color(t.muted).child(`${view.t("ghp.assignees")}: ${item.assignees.map((a) => `@${a.login}`).join(", ")}`)))
    .when(item.linkedPullRequests.length > 0, (el) => el.child(v_flex().gap(4)
      .child(div().text_size(12).font_semibold().text_color(t.foreground).child(view.t("ghp.linkedPrs")))
      .children(item.linkedPullRequests.map((pr) => div().text_size(12).text_color(t.muted).child(`${pr.repository?.nameWithOwner ?? ""} #${pr.number} · ${pr.title}`)))))
    .child(div().text_size(12).font_semibold().text_color(t.foreground).child(view.t("ghp.fields")))
    .children(item.fieldValues.filter((field) => field.name || field.text || field.number !== undefined || field.date || field.title)
      .map((field) => div().text_size(12).text_color(t.muted).child(`${field.field?.name ?? ""}: ${field.name ?? field.text ?? field.number ?? field.date ?? field.title}`)));
  return modal(t, { id: "github-task-detail", width: 780, title: item.title ?? view.t("ghp.restricted"),
    subtitle: `${item.repository ?? view.t("ghp.draft")}${item.number ? ` #${item.number}` : ""}`, body, onClose: close,
    actions: [button(t, "github-copy-reference", { label: view.t("ghp.copyReference"), variant: "secondary", onClick: () => view.copy(JSON.stringify(item.correlation)) }),
      button(t, "github-close-detail", { label: view.t("ghp.close"), variant: "secondary", onClick: (_e, cx) => close(cx) })] });
}

export default { id: "github-project", icon: "git-branch", label: "githubProject.tasks", nav: false, strings: "github-project",
  access: () => true, load, render, modal: itemModal };
