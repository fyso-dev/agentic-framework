// Extensiones: native screen of the Fyso shell (boards Extensiones, ExtensionDetalle; docs/herdr-shell.md).
// Everything comes from data and workflows that already exist, through the gateway with the person's
// session: /config/extensions.json, fyso-ext-catalog, fyso-ext-install (ID, MODE), fyso-ext-remove and
// fyso-update. No extension-specific code: any installed extension is listed, and its declared pages
// are entries of the sidebar (counter, attention, visibility) that open either its native Herdr view
// (slot C) or an embedded web pane.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, chip, icon, inputBox, formRow, modal, mono, pageHeader, searchField } from "../ui.js";
import { elapsed } from "../lib.js";
import { runAction } from "./connectors-data.js";
import { banner, columns, grid } from "./connectors.js";
import { syncExtensionViews } from "../project.js";
import {
  BADGE_PAGES, DAGS, attentionOf, badgeQuery, capabilityChips, countRuns, localized, matches, mergeCatalog, missingSecrets, pageEntries,
  parseExtensions, panelPageUrl, updateLine, validSource,
} from "./extensions-data.js";

const REFRESH_MS = 30000;
const ok = (answer) => Number.isInteger(answer?.status) && answer.status >= 200 && answer.status < 300;
const initial = (text) => Array.from(String(text ?? "?"))[0]?.toUpperCase() ?? "?";

// ---- shared state (read by the sidebar and every page) -----------------------------------------

const states = new Map();

/** The environment's extensions as the sidebar and the pages see them. */
export function extState(project) {
  let state = states.get(project.id);
  if (!state) {
    state = { list: null, error: false, visibility: {}, badges: {}, views: {}, until: 0, busy: false, lifecycle: null, framework: null };
    states.set(project.id, state);
  }
  return state;
}

export const installedCount = (project) => extState(project).list?.length ?? null;

/** Sidebar entries (one per visible page the person may open) with counters. */
export function sidebarEntries(view, project) {
  const state = extState(project);
  return pageEntries(state.list ?? [], state, (capability) => view.allows(project, capability));
}

export function attention(view, project) {
  return attentionOf(sidebarEntries(view, project));
}

async function readBadge(view, project, badge) {
  const runs = [];
  let cursor = "";
  for (let page = 0; page < BADGE_PAGES; page += 1) {
    const answer = await view.api(project, "GET", badgeQuery(badge, cursor), { timeout: 8000 });
    if (!ok(answer)) throw new Error("dagu");
    runs.push(...(answer.json?.dagRuns ?? []));
    cursor = answer.json?.nextCursor ?? "";
    if (!cursor) break;
  }
  return countRuns(runs, badge);
}

/** Re-reads the list, the counters, the visibility answers and syncs the Herdr views (every 30 s). */
export async function refresh(view, project, cx, force = false) {
  const state = extState(project);
  if (state.busy || (!force && Date.now() < state.until)) return;
  state.busy = true;
  try {
    const answer = await view.api(project, "GET", "/config/extensions.json", { timeout: 10000 });
    if (!ok(answer)) {
      state.error = state.list === null;
      return;
    }
    state.list = parseExtensions(answer.json);
    state.error = false;
    const visibility = {}, badges = {};
    await Promise.all(state.list.flatMap((ext) => ext.pages.map(async (page) => {
      const key = `${ext.id}/${page.id}`;
      if (page.visible && view.allows(project, `page:extension:${ext.id}`)) {
        const result = await view.api(project, "GET", page.visible.url, { timeout: 8000 }).catch(() => ({ status: 0 }));
        visibility[key] = ok(result) && result.json?.[page.visible.field] === true;
      }
      if (page.badge && view.allows(project, `page:extension:${ext.id}`)) {
        const counted = await readBadge(view, project, page.badge).catch(() => null);
        if (counted) badges[key] = counted;
      }
    })));
    state.visibility = visibility;
    state.badges = badges;
    // Slot C: copy the declared views into the app home (changes only when their content changed).
    const synced = await syncExtensionViews(project);
    if (synced) state.views = Object.fromEntries(synced.views.map((item) => [`${item.ext}/${item.page}`, item.mod]));
  } finally {
    state.busy = false;
    state.until = Date.now() + REFRESH_MS;
    cx?.notify();
  }
}

// ---- opening a page ------------------------------------------------------------------------------

/** Opens an extension page: its native Herdr view as a tab (slot C), else the in-place stub. */
export async function openExtensionPage(view, cx, project, entry) {
  if (!view.allows(project, `page:extension:${entry.ext}`)) return view.lockedNotice(`page:extension:${entry.ext}`);
  const name = localized(view.lang, entry.name, entry.name_i18n);
  if (entry.herdr) {
    const state = extState(project);
    let mod = state.views[entry.key];
    if (!mod) {
      await refresh(view, project, cx, true);
      mod = state.views[entry.key];
    }
    if (mod) return view.openExtensionView(cx, project, { mod, name, ext: entry.ext, page: entry.page });
  }
  return view.openEmbeddedPage(cx, project, {
    url: panelPageUrl(project.urls?.panel ?? project.panelUrl, entry.ext, entry.page),
    name, key: `page:${entry.key}`,
  });
}

// ---- lifecycle ---------------------------------------------------------------------------------

/** One lifecycle change at a time, as in the panel: install, update, remove, framework update. */
export function lifecycle(view, project, cx, { dag, params, key, target, mode }) {
  const state = extState(project);
  if (state.lifecycle?.phase === "running") return;
  state.lifecycle = { phase: "running", target, mode, startedAt: Date.now() };
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const result = await runAction(view.dag(project), dag, params, key, (ms) => cx.sleep(ms), { maxPolls: 1200 });
      state.lifecycle = { phase: "ok", target, mode, result };
    } catch (error) {
      state.lifecycle = { phase: "failed", target, mode, error: String(error?.run?.error ?? "").slice(0, 300) };
    }
    // A run can change files and still fail later: read the list again whatever the outcome.
    await refresh(view, project, cx, true).catch(() => null);
    if (state.lifecycle.phase === "ok" && dag !== DAGS.update) loadCatalog(view, project, view.pageState("extensions"), cx).catch(() => null);
    cx.notify();
  });
}

const busy = (project) => extState(project).lifecycle?.phase === "running";

// ---- catalog and framework -----------------------------------------------------------------------

function init(s) {
  if (s.ready) return s;
  Object.assign(s, { ready: true, catalog: null, catalogLoading: false, catalogRefreshing: false, catalogError: null, project: null, modal: null, until: 0 });
  return s;
}

/** The last catalog read (the panel's `loadLast`): newest run's `catalog` output. */
async function loadCatalog(view, project, s, cx) {
  init(s);
  if (s.catalogLoading) return;
  s.catalogLoading = true;
  try {
    const dag = view.dag(project);
    const last = await dag.last(DAGS.catalog);
    if (last && String(last.status).toLowerCase() === "succeeded") {
      const outputs = await dag.outputs(DAGS.catalog, last.id);
      const raw = outputs.catalog ?? outputs.CATALOG;
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      s.catalogRaw = parsed;
      s.catalogAt = last.finishedAt;
    }
  } catch { /* keep the previous one */ }
  s.catalogLoading = false;
  cx?.notify();
}

async function refreshCatalog(view, project, s, cx) {
  init(s);
  if (s.catalogRefreshing) return;
  s.catalogRefreshing = true;
  s.catalogError = null;
  cx.notify();
  try {
    s.catalogRaw = await runAction(view.dag(project), DAGS.catalog, {}, "catalog", (ms) => cx.sleep(ms), { maxPolls: 600 });
    s.catalogAt = new Date().toISOString();
  } catch {
    s.catalogError = "failed";
  }
  s.catalogRefreshing = false;
  cx.notify();
}

async function loadFramework(view, project, s, cx) {
  const answer = await view.api(project, "GET", "/config/project.json", { timeout: 8000 });
  if (ok(answer)) extState(project).framework = answer.json?.framework ?? null;
  cx?.notify();
}

// ---- drawing -----------------------------------------------------------------------------------

export function displayName(view, ext, entry) {
  return entry ? localized(view.lang, entry.name, entry.name_i18n) : ext.id.replace(/^./, (c) => c.toUpperCase());
}

function agoText(view, iso) {
  const e = elapsed(iso);
  return e ? view.t(e.key, { count: e.count }) : null;
}

const CAP_ICON = { pages: "file-text", workflows: "workflow", mcp: "server", skills: "bot", apps: "home" };

function chips(view, t, ext) {
  return h_flex().gap(6).flex_wrap().children(capabilityChips(ext).map(({ key, count }) =>
    h_flex().h(22).px(8).gap(5).items_center().rounded(6).bg(t.raised).border_1().border_color(t.input)
      .child(icon(CAP_ICON[key], 12, t.muted))
      .child(div().text_size(11).text_color(t.muted).child(view.t(`ext.cap.${key}`, { count })))));
}

function installedCard(view, t, project, ext, entry, market) {
  const missing = missingSecrets(ext);
  const name = displayName(view, ext, entry);
  const pageEntriesOf = sidebarEntries(view, project).filter((e) => e.ext === ext.id);
  const canConfigure = view.allows(project, `action:extension:${ext.id}:configure`);
  const life = extState(project).lifecycle;
  const updating = life?.phase === "running" && life.target === ext.id;
  const canInstall = view.allows(project, `workflow:${DAGS.install}:run`);
  const head = h_flex().gap(10).items_start()
    .child(chip(t, initial(name), 34))
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).truncate().child(name))
      .child(mono(div()).text_size(11).text_color(t.muted).truncate().child(ext.src || "—")))
    .child(missing.length ? badge(t, view.t("ext.missing", { count: missing.length }), "warning") : badge(t, view.t("ext.ready"), "success"));
  const actions = h_flex().gap(8).items_center().flex_wrap()
    .child(mono(div()).text_size(11).text_color(t.muted).child(ext.version ?? view.t("ext.noVersion")));
  actions.child(div().flex_1());
  if (missing.length) {
    actions.child(canConfigure
      ? button(t, `ext-configure-${ext.id}`, { label: view.t("ext.configure"), variant: "violet", size: "sm", onClick: (_e, cx) => view.navigate(cx, project, "extension", ext.id) })
      : button(t, `ext-configure-${ext.id}`, { label: view.t("ext.configure"), variant: "secondary", size: "sm", disabled: true, leading: icon("lock", 12, t.muted),
        tooltip: view.t("access.locked", { capability: `action:extension:${ext.id}:configure` }) }));
  } else if (pageEntriesOf.length) {
    actions.child(button(t, `ext-open-${ext.id}`, { label: view.t("ext.open"), variant: "violet", size: "sm",
      onClick: (_e, cx) => (pageEntriesOf.length === 1 ? openExtensionPage(view, cx, project, pageEntriesOf[0]) : view.navigate(cx, project, "extension", ext.id)) }));
  }
  actions.child(button(t, `ext-detail-${ext.id}`, { label: view.t("ext.detail"), variant: "secondary", size: "sm", onClick: (_e, cx) => view.navigate(cx, project, "extension", ext.id) }));
  const body = v_flex().gap(10).p(14).child(head).child(chips(view, t, ext)).child(actions);
  if (entry?.update) {
    const control = updating ? badge(t, view.t("ext.updating"), "info", true)
      : button(t, `ext-update-${ext.id}`, { label: view.t("ext.updateTo", { version: entry.latest }), icon: "download", variant: "violet", size: "sm",
        disabled: market.busy || !canInstall, leading: canInstall ? undefined : icon("lock", 12, t.muted),
        tooltip: canInstall ? undefined : view.t("access.locked", { capability: `workflow:${DAGS.install}:run` }),
        onClick: (_e, cx) => lifecycle(view, project, cx, { dag: DAGS.install, params: { ID: ext.id, MODE: "update" }, key: "result", target: ext.id, mode: "update" }) });
    body.child(h_flex().gap(10).items_center().px(10).py(8).rounded(8).bg(`${t.working}14`).border_1().border_color(`${t.working}44`)
      .child(div().flex_1().text_size(12).text_color(t.foreground).child(view.t("ext.newVersion", { version: entry.latest })))
      .child(control));
  }
  const outcome = lifecycleLine(view, t, project, ext.id);
  if (outcome) body.child(outcome);
  return card(t, `ext-${ext.id}`).child(body);
}

function lifecycleLine(view, t, project, id) {
  const life = extState(project).lifecycle;
  if (!life || life.target !== id || life.phase === "running") return null;
  if (life.phase === "failed") return banner(t, life.error ? view.t("ext.lifecycleFailedWith", { error: life.error }) : view.t("ext.lifecycleFailed"), "danger");
  const out = life.result ?? {};
  const text = life.mode === "remove" ? view.t("ext.removed", { id: out.id ?? id, commit: out.commit ?? "" })
    : out.changed === false ? view.t("ext.upToDate", { id: out.id ?? id, version: out.version ?? "" })
      : view.t("ext.installedDone", { id: out.id ?? id, version: out.version ?? "", commit: out.commit ?? "" });
  return div().text_size(12).text_color(t.muted).child(text);
}

function catalogCard(view, t, project, entry, market) {
  const name = localized(view.lang, entry.name, entry.name_i18n);
  const description = localized(view.lang, entry.description, entry.description_i18n);
  const life = extState(project).lifecycle;
  const installing = life?.phase === "running" && life.target === entry.id;
  const canInstall = view.allows(project, `workflow:${DAGS.install}:run`);
  const version = entry.latest ?? entry.version;
  let control;
  if (installing) control = badge(t, view.t("ext.installing", { version: entry.latest ?? "" }), "info", true);
  else if (entry.error) control = badge(t, view.t("ext.versionsUnavailable"), "neutral");
  else if (!entry.latest) control = badge(t, view.t("ext.noTags"), "neutral");
  else if (entry.installed && !entry.update) control = badge(t, view.t("ext.installedShort"), "success");
  else control = button(t, `ext-install-${entry.id}`, { label: view.t("ext.install"), icon: "plus", variant: "violet", size: "sm",
    disabled: market.busy || !canInstall, leading: canInstall ? undefined : icon("lock", 12, t.muted),
    tooltip: canInstall ? view.t("ext.commitTip") : view.t("access.locked", { capability: `workflow:${DAGS.install}:run` }),
    onClick: (_e, cx) => lifecycle(view, project, cx, { dag: DAGS.install, params: { ID: entry.id, MODE: entry.installed ? "update" : "add" }, key: "result", target: entry.id, mode: entry.installed ? "update" : "add" }) });
  const body = v_flex().gap(10).p(14)
    .child(h_flex().gap(10).items_start().child(chip(t, initial(name), 34))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).truncate().child(name))
        .child(div().text_size(12).text_color(t.muted).child(description))))
    .when(entry.tags.length > 0, (el) => el.child(h_flex().gap(6).flex_wrap().children(entry.tags.map((tag) =>
      div().h(20).px(8).flex().items_center().rounded_full().bg(t.raised).text_size(11).text_color(t.muted).child(tag)))))
    .when(Boolean(entry.error), (el) => el.child(banner(t, entry.errorCode === "githubAccess" ? view.t("ext.githubAccess") : entry.error, "danger")))
    .child(h_flex().gap(8).items_center()
      .when(Boolean(version), (row) => row.child(mono(div()).text_size(11).text_color(t.muted).child(version)))
      .child(div().flex_1())
      .when(Boolean(entry.homepage), (row) => row.child(button(t, `ext-site-${entry.id}`, { icon: "external-link", variant: "ghost", size: "xs", tooltip: view.t("ext.site"), onClick: () => view.openUrl(entry.homepage) })))
      .child(control));
  const outcome = lifecycleLine(view, t, project, entry.id);
  if (outcome) body.child(outcome);
  return card(t, `ext-market-${entry.id}`).child(body);
}

function frameworkCard(view, t, project, s) {
  const fw = extState(project).framework;
  const life = extState(project).lifecycle;
  const updating = life?.phase === "running" && life.target === "framework";
  const can = view.allows(project, `workflow:${DAGS.update}:run`);
  const ref = view.field("ext.fw.ref", { value: "main" });
  const line = life?.target === "framework" && life.phase === "ok" ? updateLine(life.result) : null;
  return card(t, "ext-framework").child(v_flex().gap(10).p(14)
    .child(h_flex().gap(10).items_center().child(chip(t, "F", 34))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("ext.framework")))
        .child(mono(div()).text_size(11).text_color(t.muted).truncate().child(fw?.src ?? "—")))
      .child(mono(div()).text_size(11).text_color(t.muted).child(fw?.commit ? String(fw.commit).slice(0, 7) : view.t("ext.noVersion"))))
    .child(h_flex().gap(8).items_center()
      .child(div().text_size(12).text_color(t.muted).child(view.t("ext.frameworkRef")))
      .child(div().w(160).child(inputBox(t, ref, { height: 28 })))
      .child(div().flex_1())
      .child(updating ? badge(t, view.t("ext.updating"), "info", true)
        : button(t, "ext-framework-update", { label: view.t("ext.frameworkUpdate"), variant: "secondary", size: "sm", disabled: busy(project) || !can,
          leading: can ? undefined : icon("lock", 12, t.muted), tooltip: can ? undefined : view.t("access.locked", { capability: `workflow:${DAGS.update}:run` }),
          onClick: (_e, cx) => lifecycle(view, project, cx, { dag: DAGS.update, params: { REF: ref.value().trim(), SRC: "" }, key: "result", target: "framework", mode: "update" }) })))
    .when(Boolean(line), (el) => el.child(div().text_size(12).text_color(t.muted).child(view.t(`ext.framework.${line.key}`, line))))
    .when(life?.target === "framework" && life.phase === "failed", (el) => el.child(banner(t, view.t("ext.lifecycleFailed"), "danger"))));
}

function render(view, t, project, ctx) {
  const s = init(ctx.state);
  const state = extState(project);
  const market = { busy: busy(project) };
  const cols = columns(ctx.width, 340);
  const page = v_flex().w_full().gap(16);
  page.child(pageHeader(t, { eyebrow: `${view.t("environment")} · ${project.name}`, title: view.t("navExtensions"), subtitle: view.t("ext.subtitle"),
    actions: [button(t, "ext-from-repo", { label: view.t("ext.fromRepo"), icon: "plus", variant: "secondary", size: "sm",
      disabled: !ctx.shell, leading: ctx.shell ? undefined : icon("lock", 12, t.muted),
      tooltip: ctx.shell ? undefined : view.t("access.locked", { capability: "framework:shell" }),
      onClick: (_e, cx) => { s.modal = { kind: "repo" }; view.field("ext.repo", { placeholder: "gh:org/repo" }).set_value(""); cx.notify(); } })] }));

  // Installed
  const installed = state.list ?? [];
  const byId = new Map((s.catalog?.entries ?? []).map((e) => [e.id, e]));
  page.child(v_flex().gap(8)
    .child(h_flex().gap(8).items_baseline()
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child(view.t("ext.installedTitle")))
      .child(div().text_size(12).text_color(t.muted).child(view.t("ext.installedCount", { count: installed.length })))));
  if (state.list === null) page.child(div().text_size(12).text_color(t.muted).child(state.error ? view.t("ext.loadError") : view.t("loadingData")));
  else if (installed.length === 0) page.child(div().text_size(13).text_color(t.muted).child(view.t("ext.empty")));
  else page.child(grid(installed.map((ext) => installedCard(view, t, project, ext, byId.get(ext.id), market)), cols));

  // Catalog
  s.catalog = mergeCatalog(s.catalogRaw, installed);
  const query = view.field("ext.query", { placeholder: view.t("ext.search") });
  const available = (s.catalog?.entries ?? []).filter((e) => !e.installed);
  const shown = available.filter((e) => matches(e, query.value()));
  const names = s.catalog?.catalogs.map((c) => c.name).join(", ");
  const canCatalog = view.allows(project, `workflow:${DAGS.catalog}:run`);
  page.child(h_flex().w_full().gap(10).items_center()
    .child(v_flex().gap(2)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child(view.t("ext.catalogTitle")))
      .child(div().text_size(12).text_color(t.muted).child(s.catalog
        ? view.t("ext.catalogMeta", { names: names || "—", ago: agoText(view, s.catalogAt ?? s.catalog.collectedAt) ?? "—" }) : view.t("ext.catalogNever"))))
    .child(div().flex_1())
    .child(searchField(t, query, { width: 240 }))
    .child(button(t, "ext-catalog-refresh", { label: s.catalogRefreshing ? view.t("ext.refreshing") : view.t("ext.refreshCatalog"), icon: "rotate-ccw", variant: "secondary", size: "sm",
      disabled: s.catalogRefreshing || !canCatalog, leading: canCatalog ? undefined : icon("lock", 12, t.muted),
      tooltip: canCatalog ? undefined : view.t("access.locked", { capability: `workflow:${DAGS.catalog}:run` }),
      onClick: (_e, cx) => refreshCatalog(view, project, s, cx) })));
  if (s.catalogError) page.child(banner(t, view.t("ext.catalogFailed"), "danger"));
  for (const c of s.catalog?.catalogs.filter((c) => c.error) ?? []) {
    page.child(banner(t, view.t("ext.catalogError", { name: c.name, error: c.errorCode === "githubAccess" ? view.t("ext.githubAccess") : c.error }), "danger",
      button(t, "ext-catalog-retry", { label: view.t("retry"), variant: "secondary", size: "xs", onClick: (_e, cx) => refreshCatalog(view, project, s, cx) })));
  }
  if (!s.catalog) { /* the header already says it was never read */ }
  else if (available.length === 0) page.child(div().text_size(12).text_color(t.muted).child(view.t(s.catalog.entries.length ? "ext.allInstalled" : "ext.catalogEmpty")));
  else if (shown.length === 0) page.child(div().text_size(12).text_color(t.muted).child(view.t("ext.noMatch")));
  else page.child(grid(shown.map((entry) => catalogCard(view, t, project, entry, market)), cols));

  // Framework
  page.child(div().text_size(15).font_semibold().text_color(t.foreground).child(view.t("ext.framework")));
  page.child(div().max_w(560).child(frameworkCard(view, t, project, s)));
  return page;
}

function modalLayer(view, t, project, ctx) {
  const s = ctx.state;
  if (s.modal?.kind !== "repo") return null;
  const field = view.field("ext.repo", { placeholder: "gh:org/repo" });
  const source = validSource(field.value());
  const command = source ? `mise run ext:add ${source}` : null;
  return modal(t, { id: "ext-repo", title: view.t("ext.repoTitle"), subtitle: view.t("ext.repoSubtitle"), width: 520,
    body: v_flex().gap(12).child(formRow(t, view.t("ext.repoSource"), inputBox(t, field), view.t("ext.repoHint")))
      .child(source ? mono(div()).text_size(12).text_color(t.muted).child(command) : div().text_size(12).text_color(t.dim).child(view.t("ext.repoInvalid"))),
    actions: [
      button(t, "ext-repo-cancel", { label: view.t("cancel"), variant: "ghost", size: "sm", onClick: (_e, cx) => { s.modal = null; cx.notify(); } }),
      button(t, "ext-repo-run", { label: view.t("ext.repoRun"), icon: "terminal", variant: "violet", size: "sm", disabled: !source,
        onClick: (_e, cx) => {
          s.modal = null;
          view.shellTab(cx, project, view.t("ext.repoTab"), ["sh", "-c", 'mise run ext:add "$0"; printf "\\n%s " "$1"; IFS= read -r _', source, view.t("closeTab")]);
          cx.notify();
        } })],
    onClose: (cx) => { s.modal = null; cx.notify(); } });
}

export default {
  id: "extensions",
  icon: "puzzle",
  label: "navExtensions",
  strings: "extensions",
  access: (view, project) => view.allows(project, "page:panel:apps"),
  count: (_view, project) => installedCount(project),
  async load(view, project, state, cx) {
    const s = init(state);
    if (Date.now() >= s.until) {
      s.until = Date.now() + REFRESH_MS;
      await refresh(view, project, cx, true).catch(() => null);
      await Promise.all([loadCatalog(view, project, s, cx), loadFramework(view, project, s, cx)]).catch(() => null);
    }
  },
  // The sidebar's extension entries and counters stay current while any page is shown.
  background: (view, project, cx) => refresh(view, project, cx),
  render,
  modal: modalLayer,
};
