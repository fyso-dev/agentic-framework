// Skills de terceros: native screen of the Fyso shell (board PantallasRestantes, SKILLS DE TERCEROS).
// Same workflows as the panel's screens/Skills.tsx: fyso-skills-catalog (search, read a skill of a
// source, read an installed one) and fyso-skills-install (install pinned, update, scan, confirm,
// remove). A SKILL.md is third-party text: it is shown as plain text, never interpreted. Only a
// confirmed skill can be switched on per bot, in the bot's own profile.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, icon, mono, modal, pageHeader, rule, searchField } from "../ui.js";
import { banner, checkPill, columns, grid, plainText } from "./connectors.js";
import { okStatus, runAction, textLines } from "./connectors-data.js";
import { hitKey, licenseOf, localReading, parseInstalled, readerAction, readerParams, short, skillTone, toReview, updateReading } from "./skills-data.js";

const REFRESH_MS = 30000;

function init(s) {
  if (s.ready) return s;
  Object.assign(s, { ready: true, installed: null, installedError: false, loadingInstalled: false, search: { phase: "idle", data: null }, reader: null,
    removing: "", changing: "", results: {}, queryBound: false });
  return s;
}

async function loadInstalled(view, project, s, cx) {
  if (s.loadingInstalled) return;
  s.loadingInstalled = true;
  const answer = await view.api(project, "GET", "/config/skills.json");
  // A project updated in place has no file until the first skill change: that is an empty list.
  s.installed = answer.status === 404 ? [] : okStatus(answer) ? parseInstalled(answer.json) : null;
  s.installedError = s.installed === null;
  s.loadingInstalled = false;
  cx.notify();
}

function searchSkills(view, project, s, cx, query) {
  if (s.search.phase === "running") return;
  s.search = { phase: "running", data: s.search.data };
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const data = await runAction(view.dag(project), "fyso-skills-catalog", { QUERY: query.trim() }, "catalog", (ms) => cx.sleep(ms));
      s.search = data?.skills ? { phase: "ok", data } : { phase: "failed", data: null };
    } catch {
      s.search = { phase: "failed", data: null };
    }
    cx.notify();
  });
}

function readInto(view, project, s, cx, reader) {
  reader.phase = "loading";
  cx.spawn(async (cx) => {
    try {
      const data = await runAction(view.dag(project), "fyso-skills-catalog", readerParams(reader.reading), "catalog", (ms) => cx.sleep(ms));
      if (s.reader === reader) { reader.detail = data ?? null; reader.phase = data ? "ok" : "failed"; }
    } catch {
      if (s.reader === reader) reader.phase = "failed";
    }
    cx.notify();
  });
}

function openReader(view, project, s, cx, reading) {
  s.reader = { reading, phase: "loading", detail: null, change: "idle", result: null, read: false, license: false };
  cx.notify();
  readInto(view, project, s, cx, s.reader);
}

/** One change through fyso-skills-install; the installed list is re-read whatever the outcome. */
function runChange(view, project, s, cx, params, then) {
  const reader = s.reader;
  if (!reader || reader.change === "running") return;
  reader.change = "running";
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const result = await runAction(view.dag(project), "fyso-skills-install", params, "result", (ms) => cx.sleep(ms));
      reader.result = result ?? { op: params.OP };
      reader.change = "idle";
      if (then) then(result);
    } catch {
      reader.change = "failed";
    }
    s.until = 0;
    cx.notify();
  });
}

function cardChange(view, project, s, cx, name, params) {
  if (s.changing) return;
  s.changing = name;
  s.removing = "";
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      s.results[name] = await runAction(view.dag(project), "fyso-skills-install", params, "result", (ms) => cx.sleep(ms)) ?? null;
    } catch {
      s.results[name] = { failed: true };
    }
    s.changing = "";
    s.until = 0;
    cx.notify();
  });
}

function installedCard(view, t, project, ctx, skill) {
  const s = ctx.state, ready = skill.state === "ready", busy = s.changing === skill.name;
  const canRun = ctx.can("workflow:fyso-skills-install:run");
  const result = s.results[skill.name];
  const lic = licenseOf(skill);
  return card(t, `sk-card-${skill.name}`).child(v_flex().gap(8).p(14)
    .child(h_flex().gap(10).items_center()
      .child(icon("file-text", 18, t.ansi5))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).truncate().child(skill.name))
        .child(mono(div()).text_size(11).text_color(t.muted).truncate().child(skill.src)))
      .child(badge(t, view.t(`sk.state.${skill.state}`), skillTone(skill.state))))
    .when(Boolean(skill.description), (el) => el.child(div().text_size(12).text_color(t.muted).child(skill.description)))
    .child(h_flex().gap(6).flex_wrap()
      .child(mono(div()).px(6).h(18).flex().items_center().rounded(5).bg(t.raised).text_size(10).text_color(t.muted).child(short(skill.commit)))
      .child(div().px(6).h(18).flex().items_center().rounded(5).bg(t.raised).text_size(10).text_color(lic ? t.muted : t.working).child(lic ?? view.t("sk.noLicense")))
      .when(skill.bots.length > 0, (el) => el.child(div().px(6).h(18).flex().items_center().rounded(5).bg(t.selected).text_size(10).text_color(t.ansi5).child(view.t("sk.onFor", { count: skill.bots.length })))))
    .child(h_flex().gap(6).items_center()
      .child(button(t, `sk-read-${skill.name}`, { label: view.t(ready ? "sk.read" : "sk.review"), icon: "file-text", variant: ready ? "secondary" : "violet", size: "xs",
        onClick: (_e, cx) => openReader(view, project, s, cx, localReading(skill.name)) }))
      .child(div().flex_1())
      .child(view.gated(t, `sk-upd-${skill.name}`, { icon: "rotate-ccw", variant: "ghost", size: "xs", disabled: busy, tooltip: view.t("sk.updateTip"),
        onClick: (_e, cx) => openReader(view, project, s, cx, updateReading(skill)) }, ctx.can("workflow:fyso-skills-catalog:run"), "workflow:fyso-skills-catalog:run"))
      .child(s.removing === skill.name
        ? view.gated(t, `sk-rm-yes-${skill.name}`, { label: view.t("sk.removeConfirm"), variant: "destructive", size: "xs", disabled: busy,
          onClick: (_e, cx) => cardChange(view, project, s, cx, skill.name, { OP: "remove", NAME: skill.name }) }, canRun, "workflow:fyso-skills-install:run")
        : view.gated(t, `sk-rm-${skill.name}`, { icon: "x", label: view.t("sk.remove"), variant: "ghost", size: "xs", disabled: busy || skill.bots.length > 0,
          tooltip: skill.bots.length ? view.t("sk.removeBlocked") : undefined, onClick: (_e, cx) => { s.removing = skill.name; cx.notify(); } }, canRun, "workflow:fyso-skills-install:run")))
    .when(result && !result.failed && result.op === "update", (el) => el.child(div().text_size(12).text_color(t.ansi2).child(result.changed ? view.t("sk.updated", { commit: short(result.to) }) : view.t("sk.current"))))
    .when(Boolean(result?.failed), (el) => el.child(banner(t, view.t("sk.changeFailed"), "danger"))));
}

function hitCard(view, t, project, ctx, hit) {
  const s = ctx.state;
  const lic = licenseOf(hit);
  return card(t, `sk-hit-${hitKey(hit)}`).child(v_flex().gap(8).p(14)
    .child(h_flex().gap(10).items_center()
      .child(icon("file-text", 18, t.ansi5))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).truncate().child(hit.name))
        .child(mono(div()).text_size(11).text_color(t.muted).truncate().child(hit.src)))
      .when(hit.installed, (el) => el.child(badge(t, view.t(hit.update ? "sk.updateAvailable" : "sk.installed"), "success"))))
    .when(Boolean(hit.description), (el) => el.child(div().text_size(12).text_color(t.muted).child(hit.description)))
    .child(h_flex().gap(8).items_center().flex_wrap()
      .child(div().px(6).h(18).flex().items_center().rounded(5).bg(t.raised).text_size(10).text_color(t.muted).child(view.t(`sk.origin.${hit.origin === "directory" ? "directory" : "source"}`)))
      .when(Boolean(lic), (row) => row.child(div().px(6).h(18).flex().items_center().rounded(5).bg(t.raised).text_size(10).text_color(t.muted).child(lic)))
      .when(typeof hit.installs === "number", (row) => row.child(div().px(6).h(18).flex().items_center().rounded(5).bg(t.raised).text_size(10).text_color(t.muted).child(view.n(hit.installs))))
      .child(div().flex_1())
      .child(view.gated(t, `sk-hit-read-${hitKey(hit)}`, { label: view.t("sk.read"), icon: "file-text", variant: "secondary", size: "xs",
        onClick: (_e, cx) => openReader(view, project, s, cx, { kind: "source", hit }) }, ctx.can("workflow:fyso-skills-catalog:run"), "workflow:fyso-skills-catalog:run"))));
}

function render(view, t, project, ctx) {
  const s = init(ctx.state);
  const cols = columns(ctx.width);
  const query = view.field("sk.query", { placeholder: view.t("sk.search") });
  const canSearch = ctx.can("workflow:fyso-skills-catalog:run");
  const searching = s.search.phase === "running";
  const go = (cx) => searchSkills(view, project, s, cx, query.value());
  if (!s.queryBound) {
    s.queryBound = true;
    query.on("submit", (_e, cx) => { if (view.allows(project, "workflow:fyso-skills-catalog:run")) go(cx); });
  }
  const page = v_flex().w_full().gap(14);
  const pending = toReview(s.installed);
  page.child(pageHeader(t, { eyebrow: `${view.t("environment")} · ${project.name}`, title: view.t("navSkills"), subtitle: view.t("sk.subtitle"),
    actions: [button(t, "sk-refresh", { label: view.t("refresh"), icon: "rotate-ccw", variant: "secondary", size: "sm", disabled: s.loadingInstalled,
      onClick: (_e, cx) => { s.until = 0; loadInstalled(view, project, s, cx); } })] }));

  page.child(h_flex().gap(8).items_center().child(div().text_size(16).font_semibold().text_color(t.foreground).child(view.t("sk.installedTitle")))
    .when(s.installed !== null, (el) => el.child(mono(div()).text_size(12).text_color(t.muted).child(String(s.installed.length))))
    .when(pending > 0, (el) => el.child(badge(t, view.t("sk.toReview", { count: pending }), "warning"))));
  if (s.installedError) page.child(banner(t, view.t("dataUnavailable"), "danger"));
  else if (s.installed === null) page.child(div().text_size(12).text_color(t.muted).child(view.t("loadingData")));
  else if (!s.installed.length) page.child(div().text_size(13).text_color(t.muted).child(`${view.t("sk.emptyTitle")} ${view.t("sk.emptyHint")}`));
  else page.child(grid(s.installed.map((skill) => installedCard(view, t, project, ctx, skill)), cols));

  page.child(rule(t));
  page.child(h_flex().gap(8).items_center().child(div().text_size(16).font_semibold().text_color(t.foreground).child(view.t("sk.findTitle")))
    .when(s.search.data, (el) => el.child(mono(div()).text_size(12).text_color(t.muted).child(String(s.search.data.skills.length)))));
  page.child(h_flex().w_full().gap(8).items_center().child(searchField(t, query))
    .child(view.gated(t, "sk-search-go", { label: view.t(searching ? "sk.searching" : "sk.searchRun"), icon: "search", variant: "violet", size: "sm", disabled: searching,
      onClick: (_e, cx) => go(cx) }, canSearch, "workflow:fyso-skills-catalog:run")));
  page.child(div().text_size(12).text_color(t.muted).child(view.t("sk.searchHint")));
  if (s.search.phase === "failed") page.child(banner(t, view.t("sk.searchFailed"), "danger"));
  const data = s.search.data;
  for (const source of (data?.sources ?? []).filter((c) => c.error)) {
    page.child(banner(t, view.t("sk.sourceError", { name: String(source.source), error: String(source.error).slice(0, 160) }), "danger"));
  }
  if (data) {
    if (!data.skills.length) page.child(div().text_size(13).text_color(t.muted).child(view.t("sk.noMatch")));
    else page.child(grid(data.skills.map((hit) => hitCard(view, t, project, ctx, hit)), cols));
  }
  page.child(div().text_size(12).text_color(t.muted).child(view.t("sk.terminalNote")));
  return page;
}

function readerModal(view, t, project, ctx) {
  const s = ctx.state, r = s.reader;
  if (!r) return null;
  const close = (cx) => { s.reader = null; cx.notify(); };
  const reading = r.reading, detail = r.detail;
  const local = detail?.local, preview = detail?.preview;
  const shown = reading.kind === "local" ? local : preview;
  const busy = r.change === "running";
  const canInstall = ctx.can("workflow:fyso-skills-install:run");
  const title = reading.kind === "local" ? reading.name : reading.hit.name;
  const body = v_flex().gap(10);
  if (r.phase === "loading") body.child(div().text_size(13).text_color(t.muted).child(view.t("sk.reading")));
  if (r.phase === "failed") body.child(banner(t, view.t("sk.readFailed"), "danger"));
  if (shown) {
    const warnings = local?.scan?.warnings ?? [];
    const fact = (label, value, color) => h_flex().gap(10).items_start().child(div().w(84).flex_none().text_size(12).text_color(t.muted).child(label))
      .child(mono(div()).flex_1().min_w(0).text_size(12).text_color(color ?? t.foreground).child(value));
    body.child(div().text_size(13).text_color(t.foreground).child(shown.description ?? ""))
      .child(v_flex().gap(4).child(fact(view.t("sk.origin"), `${shown.src ?? ""}${shown.path ? ` · ${shown.path}` : ""}`))
        .child(fact(view.t("sk.commit"), shown.commit ?? ""))
        .child(fact(view.t("sk.license"), licenseOf(shown) ?? view.t("sk.noLicense"), licenseOf(shown) ? undefined : t.working)));
    if (shown.licenseText) {
      body.child(checkPill(t, "sk-license-toggle", r.license, view.t("sk.licenseText"), (cx) => { r.license = !r.license; cx.notify(); }));
      if (r.license) body.child(plainText(t, textLines(shown.licenseText, { maxLines: 120 }).lines));
    }
    if (local) {
      if (local.state === "modified") body.child(banner(t, view.t("sk.modified"), "danger"));
      else if (!local.scan) {
        body.child(banner(t, view.t("sk.scanMissing"), "warning", view.gated(t, "sk-scan", { label: view.t("sk.scanRun"), size: "xs", disabled: busy,
          onClick: (_e, cx) => runChange(view, project, s, cx, { OP: "scan", NAME: local.name }, () => { r.result = null; r.change = "idle"; readInto(view, project, s, cx, r); }) }, canInstall, "workflow:fyso-skills-install:run")));
      } else if (warnings.length) body.child(banner(t, `${view.t("sk.scanWarnings")} ${warnings.join(" · ")}`, "danger"));
      else body.child(h_flex().child(badge(t, view.t("sk.scanClean"), "success")));
    }
    const text = textLines(shown.skillMd);
    body.child(h_flex().gap(8).items_center().child(mono(div()).text_size(11).font_semibold().text_color(t.muted).child("SKILL.md"))
      .child(div().text_size(11).text_color(t.working).child(view.t("sk.untrusted"))))
      .child(v_flex().id("sk-md").max_h(300).overflow_y_scrollbar().child(plainText(t, text.lines)));
    if (text.truncated) body.child(div().text_size(11).text_color(t.muted).child(view.t("sk.truncated")));
    const extra = (shown.files ?? []).filter((f) => f !== "SKILL.md");
    if (extra.length) body.child(v_flex().gap(2).child(div().text_size(12).text_color(t.muted).child(view.t("sk.extraFiles", { count: extra.length })))
      .children(extra.slice(0, 30).map((f) => mono(div()).text_size(11).text_color(t.muted).truncate().child(String(f)))));
  }
  if (r.change === "failed") body.child(banner(t, view.t("sk.changeFailed"), "danger"));
  const done = r.result;
  if (done?.op === "add") body.child(banner(t, view.t("sk.added", { name: done.name }), "info"));
  if (done?.op === "update") body.child(banner(t, view.t("sk.updated", { commit: short(done.to) }), "info"));
  if (done?.op === "confirm") body.child(banner(t, view.t("sk.confirmed", { name: done.name }), "info"));
  const action = readerAction(reading, detail, done);
  const warningCount = local?.scan?.warnings?.length ?? 0;
  const actions = [];
  if (reading.kind === "source" && reading.hit.url) actions.push(button(t, "sk-dir", { label: view.t("sk.directoryPage"), icon: "arrow-right", variant: "ghost", size: "sm", onClick: () => view.openUrl(reading.hit.url) }));
  actions.push(button(t, "sk-close", { label: view.t("close"), variant: "ghost", size: "sm", onClick: (_e, cx) => close(cx) }));
  if (action === "installed") actions.push(badge(t, view.t("sk.installed"), "success"));
  if (action === "install" || action === "update") {
    actions.push(view.gated(t, "sk-apply", { label: view.t(action === "update" ? "sk.applyUpdate" : "sk.install"), icon: "save", variant: "violet", size: "sm", disabled: busy,
      onClick: (_e, cx) => runChange(view, project, s, cx, { OP: "apply-plan", PLAN_ID: detail?.planId ?? "" }) }, canInstall, "workflow:fyso-skills-install:run"));
  }
  if (action === "confirm") {
    actions.push(checkPill(t, "sk-iread", r.read, view.t("sk.iRead"), (cx) => { r.read = !r.read; cx.notify(); }));
    actions.push(view.gated(t, "sk-confirm", { label: view.t(warningCount ? "sk.confirmAnyway" : "sk.confirm"), icon: "check", variant: "violet", size: "sm", disabled: busy || !r.read,
      onClick: (_e, cx) => runChange(view, project, s, cx, { OP: "confirm", NAME: local.name, SHA256: local.sha256 }) }, canInstall, "workflow:fyso-skills-install:run"));
  }
  return modal(t, { id: "sk-reader", title, body, actions, width: 700, onClose: close });
}

export default {
  id: "skills",
  icon: "file-text",
  label: "navSkills",
  nav: false,
  strings: "skills",
  access: (view, project) => view.allows(project, "action:skills:list"),
  async load(view, project, state, cx) {
    const s = init(state);
    if (Date.now() < s.until) return;
    s.until = Date.now() + REFRESH_MS;
    loadInstalled(view, project, s, cx).catch(() => { s.loadingInstalled = false; });
  },
  render,
  modal: (view, t, project, ctx) => readerModal(view, t, project, { ...ctx, state: init(ctx.state) }),
};
