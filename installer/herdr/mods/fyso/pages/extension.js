// Extension detail (board ExtensionDetalle): one installed extension, generic for any extension.
// Pages (native view or browser), workflows (run, last result), secrets (masked form through the
// gateway), MCP servers, skills, processes, apps, department templates and removal. Route arg: the
// extension id. Nothing here knows an extension by name.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, chip, dot, formRow, icon, inputBox, modal, mono, pageHeader } from "../ui.js";
import { elapsed, workflowStatus } from "../lib.js";
import { processLogTab } from "../project.js";
import { banner } from "./connectors.js";
import { okStatus } from "./connectors-data.js";
import { hostOf, safeUrl, secretValues, secretsOutcome } from "./setup-data.js";
import { DAGS, localized, missingSecrets, panelPageUrl } from "./extensions-data.js";
import { displayName, extState, lifecycle, openExtensionPage, refresh, sidebarEntries } from "./extensions.js";

const RUN_MS = 3000;
const TONE = { running: "info", completed: "success", partial: "warning", failed: "danger", unknown: "neutral", never: "neutral" };
const FORM = "ext.secret";

function init(s, id) {
  if (s.ready && s.id === id) return s;
  for (const key of Object.keys(s)) delete s[key];
  Object.assign(s, { ready: true, id, runs: new Map(), starting: new Set(), apps: null, modal: null, form: { busy: false, message: "", failed: false }, until: 0 });
  return s;
}

const extOf = (project, id) => extState(project).list?.find((ext) => ext.id === id) ?? null;
const catalogEntry = (view, id) => view.pageState("extensions").catalog?.entries.find((entry) => entry.id === id) ?? null;

async function loadRuns(view, project, s, ext, cx) {
  const dag = view.dag(project);
  await Promise.all(ext.workflows.map(async (name) => {
    if (s.starting.has(name)) return;
    try { s.runs.set(name, await dag.last(name)); } catch { s.runs.set(name, { unavailable: true }); }
  }));
  const answer = ext.apps.length ? await view.api(project, "GET", "/config/apps.json", { timeout: 8000 }) : null;
  if (answer && okStatus(answer) && Array.isArray(answer.json)) s.apps = answer.json.filter((app) => ext.apps.includes(app.id));
  cx?.notify();
}

function startWorkflow(view, project, s, name, cx) {
  if (s.starting.has(name)) return;
  s.starting.add(name);
  s.runs.set(name, { status: "queued" });
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const dag = view.dag(project);
      const id = await dag.start(name);
      for (let poll = 0; poll < 600; poll += 1) {
        const run = await dag.run(name, id);
        s.runs.set(name, run);
        cx.notify();
        if (workflowStatus(run.status) !== "running") break;
        await cx.sleep(Math.min(1500, 300 + poll * 150));
      }
    } catch {
      s.runs.set(name, { unavailable: true });
      view.toast("workflowStartFailed", "error");
    }
    s.starting.delete(name);
    cx.notify();
  });
}

function section(view, t, title, subtitle, body, trailing) {
  return v_flex().gap(8)
    .child(h_flex().gap(10).items_baseline()
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child(title))
      .when(Boolean(subtitle), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(subtitle)))
      .when(Boolean(trailing), (el) => el.child(trailing)))
    .child(body);
}

function rowBox(t, id) {
  return h_flex().id(id).w_full().min_h(46).px(14).py(8).gap(12).items_center();
}

function list(t, rows) {
  const box = v_flex().w_full().rounded(10).border_1().border_color(t.border).bg(t.surface).overflow_hidden();
  rows.forEach((row, index) => box.child(index > 0 ? v_flex().border_t(1).border_color(t.border).child(row) : row));
  return box;
}

function pagesSection(view, t, project, ext) {
  const entries = sidebarEntries(view, project).filter((entry) => entry.ext === ext.id);
  const rows = ext.pages.map((page) => {
    const entry = entries.find((e) => e.page === page.id);
    const name = localized(view.lang, page.name, page.name_i18n);
    const native = Boolean(page.herdr);
    const hidden = page.visible && !entry;
    const note = hidden ? view.t("extd.pageConditional", { field: page.visible.field })
      : page.visible ? view.t("extd.pageConditionalShown", { field: page.visible.field }) : `pages/${page.id}.yaml`;
    return rowBox(t, `extd-page-${page.id}`)
      .child(chip(t, Array.from(name)[0]?.toUpperCase() ?? "?", 28))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child(name))
        .child(mono(div()).text_size(11).text_color(t.muted).truncate().child(note)))
      .child(badge(t, view.t(native ? "extd.pageNative" : "extd.pageBrowser"), native ? "violet" : "neutral"))
      .child(entry || (page.visible && !hidden) ? button(t, `extd-open-${page.id}`, { label: view.t("ext.open"), variant: "secondary", size: "xs",
        onClick: (_e, cx) => openExtensionPage(view, cx, project, entry ?? { key: `${ext.id}/${page.id}`, ext: ext.id, page: page.id, name: page.name, name_i18n: page.name_i18n, herdr: page.herdr }) })
        : button(t, `extd-open-${page.id}`, { label: view.t("ext.open"), variant: "secondary", size: "xs", disabled: true,
          leading: icon("lock", 12, t.muted), tooltip: hidden ? view.t("extd.pageHiddenTip") : view.t("access.locked", { capability: `page:extension:${ext.id}` }) }));
  });
  return section(view, t, view.t("extd.pages"), view.t("extd.pagesHint", { count: ext.pages.length }), list(t, rows));
}

function workflowRow(view, t, project, s, name) {
  const run = s.runs.get(name);
  const status = run?.unavailable ? "unknown" : workflowStatus(run?.status);
  const running = status === "running";
  const can = view.allows(project, `workflow:${name}:run`);
  const when = run?.finishedAt ?? run?.startedAt;
  const ago = when ? elapsed(when) : null;
  return rowBox(t, `extd-flow-${name}`)
    .child(mono(div()).flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(name))
    .child(badge(t, view.t(`state.${status}`), TONE[status] ?? "neutral", running))
    .child(div().w(84).flex_none().text_size(11).text_color(t.muted).child(running ? view.t("state.running") : ago ? view.t(ago.key, { count: ago.count }) : "—"))
    .child(can ? button(t, `extd-run-${name}`, { label: view.t("extd.run"), icon: "play", variant: "secondary", size: "xs", disabled: running,
      onClick: (_e, cx) => startWorkflow(view, project, s, name, cx) })
      : button(t, `extd-run-${name}`, { label: view.t("extd.run"), variant: "secondary", size: "xs", disabled: true, leading: icon("lock", 12, t.muted),
        tooltip: view.t("access.locked", { capability: `workflow:${name}:run` }) }));
}

function secretsSection(view, t, project, s, ext) {
  const canConfigure = view.allows(project, `action:extension:${ext.id}:configure`);
  const rows = ext.secrets.map((secret) => {
    const description = secret.description_i18n ? localized(view.lang, secret.description, secret.description_i18n) : secret.description;
    const state = secret.set ? view.t("extd.secretSet") : secret.required ? view.t("extd.secretMissing") : view.t("extd.secretOptional");
    return rowBox(t, `extd-secret-${secret.name}`)
      .child(icon(secret.set ? "lock" : "circle", 14, secret.set ? t.done : secret.required ? t.working : t.dim))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(mono(div()).text_size(12).font_semibold().text_color(t.foreground).truncate().child(secret.name))
        .child(div().text_size(11).text_color(t.muted).truncate().child(description ? `${description} · ${state}` : state)));
  });
  const trailing = button(t, "extd-secrets-change", { label: view.t("setup.ext.change"), variant: "secondary", size: "xs", disabled: !canConfigure,
    leading: canConfigure ? undefined : icon("lock", 12, t.muted),
    tooltip: canConfigure ? undefined : view.t("access.locked", { capability: `action:extension:${ext.id}:configure` }),
    onClick: (_e, cx) => { s.modal = { kind: "secrets" }; s.form = { busy: false, message: "", failed: false }; cx.notify(); } });
  const body = v_flex().gap(8).child(list(t, rows));
  if (s.form.message && !s.modal) body.child(banner(t, view.t(`setup.ext.${s.form.message}`), s.form.failed ? "danger" : "info"));
  return section(view, t, view.t("extd.config"), view.t("extd.configHint"), body, trailing);
}

function saveSecrets(view, project, s, ext, cx) {
  if (s.form.busy) return;
  const typed = {};
  for (const secret of ext.secrets) typed[secret.name] = view.field(`${FORM}.${ext.id}.${secret.name}`, { masked: true }).value();
  const values = secretValues(ext.secrets, typed);
  if (!Object.keys(values).length) return;
  // Values leave the fields before the request and are never shown back.
  for (const secret of ext.secrets) view.field(`${FORM}.${ext.id}.${secret.name}`, { masked: true }).set_value("");
  s.form.busy = true;
  s.form.message = "";
  cx.notify();
  cx.spawn(async (cx) => {
    const answer = await view.api(project, "POST", `/api/extensions/${encodeURIComponent(ext.id)}/secrets`, { body: { values } });
    const outcome = secretsOutcome(answer);
    s.form = { busy: false, message: outcome.key, failed: outcome.failed };
    if (okStatus(answer)) {
      if (!outcome.failed) s.modal = null;
      await refresh(view, project, cx, true).catch(() => null);
    }
    cx.notify();
  });
}

function secretsModal(view, t, project, s, ext) {
  const links = [...new Set(ext.secrets.map((secret) => safeUrl(secret.url)).filter(Boolean))];
  const body = v_flex().gap(12);
  for (const url of links) {
    body.child(button(t, `extd-keys-${hostOf(url)}`, { label: view.t("setup.ext.openKeys", { host: hostOf(url) }), icon: "external-link", variant: "secondary", size: "sm", onClick: () => view.openUrl(url) }));
  }
  for (const secret of ext.secrets) {
    const description = secret.description_i18n ? localized(view.lang, secret.description, secret.description_i18n) : secret.description;
    const field = view.field(`${FORM}.${ext.id}.${secret.name}`, { masked: true, placeholder: secret.set ? view.t("setup.ext.keep") : "" });
    body.child(formRow(t, `${secret.name}${secret.required ? "" : ` · ${view.t("setup.ext.optional")}`}`, inputBox(t, field), description));
  }
  body.child(div().text_size(11).text_color(t.muted).child(view.t("setup.ext.private")));
  if (s.form.message) body.child(banner(t, view.t(`setup.ext.${s.form.message}`), s.form.failed ? "danger" : "info"));
  const close = (cx) => { for (const secret of ext.secrets) view.field(`${FORM}.${ext.id}.${secret.name}`, { masked: true }).set_value(""); s.modal = null; cx.notify(); };
  return modal(t, { id: "extd-secrets", title: view.t("extd.configTitle", { name: displayName(view, ext, catalogEntry(view, ext.id)) }), width: 520, body,
    actions: [
      button(t, "extd-secrets-cancel", { label: view.t("cancel"), variant: "ghost", size: "sm", onClick: (_e, cx) => close(cx) }),
      button(t, "extd-secrets-save", { label: s.form.busy ? view.t("setup.ext.saving") : view.t("setup.ext.save"), variant: "violet", size: "sm", disabled: s.form.busy,
        onClick: (_e, cx) => saveSecrets(view, project, s, ext, cx) })],
    onClose: close });
}

function removeModal(view, t, project, s, ext) {
  const name = displayName(view, ext, catalogEntry(view, ext.id));
  return modal(t, { id: "extd-remove", title: view.t("extd.removeTitle", { name }), subtitle: view.t("extd.removeHint", { id: ext.id }), width: 460,
    body: div().text_size(13).text_color(t.muted).child(view.t("extd.removeBody")),
    actions: [
      button(t, "extd-remove-no", { label: view.t("cancel"), variant: "ghost", size: "sm", onClick: (_e, cx) => { s.modal = null; cx.notify(); } }),
      button(t, "extd-remove-yes", { label: view.t("extd.remove"), icon: "trash", variant: "destructive", size: "sm",
        onClick: (_e, cx) => {
          s.modal = null;
          lifecycle(view, project, cx, { dag: DAGS.remove, params: { ID: ext.id }, key: "result", target: ext.id, mode: "remove" });
          view.navigate(cx, project, "extensions");
        } })],
    onClose: (cx) => { s.modal = null; cx.notify(); } });
}

function render(view, t, project, ctx) {
  const id = ctx.route.arg;
  const s = init(ctx.state, id);
  const ext = extOf(project, id);
  const back = button(t, "extd-back", { label: `← ${view.t("ext.list")}`, variant: "ghost", size: "xs", onClick: (_e, cx) => view.navigate(cx, project, "extensions") });
  if (!ext) {
    return v_flex().w_full().gap(14).child(pageHeader(t, { eyebrow: `${view.t("environment")} · ${project.name}`, title: id, back }))
      .child(div().text_size(13).text_color(t.muted).child(extState(project).list === null ? view.t("loadingData") : view.t("extd.notInstalled")));
  }
  const entry = catalogEntry(view, id);
  const name = displayName(view, ext, entry);
  const missing = missingSecrets(ext);
  const page = v_flex().w_full().gap(18);
  const meta = [ext.src, entry ? view.t("extd.catalogName", { name: entry.catalog }) : null,
    entry ? view.t(entry.update ? "extd.updateAvailable" : "extd.current") : null].filter(Boolean).join(" · ");
  page.child(pageHeader(t, { eyebrow: `${view.t("navExtensions")} · ${id}`.toUpperCase(), title: `${name}${ext.version ? `  ${ext.version}` : ""}`,
    subtitle: entry ? localized(view.lang, entry.description, entry.description_i18n) : undefined, back,
    actions: entry?.homepage ? [button(t, "extd-site", { label: view.t("extd.site"), icon: "external-link", variant: "secondary", size: "sm", onClick: () => view.openUrl(entry.homepage) })] : [] }));
  page.child(mono(div()).text_size(11).text_color(t.muted).child(meta));
  if (missing.length) page.child(banner(t, view.t("ext.missing", { count: missing.length }), "warning"));
  const life = extState(project).lifecycle;
  if (life?.target === id && life.phase === "failed") page.child(banner(t, view.t("ext.lifecycleFailed"), "danger"));

  if (ext.pages.length) page.child(pagesSection(view, t, project, ext));
  if (ext.workflows.length) {
    page.child(section(view, t, view.t("extd.flows"), view.t("extd.flowsHint", { count: ext.workflows.length, id }), list(t, ext.workflows.map((name) => workflowRow(view, t, project, s, name)))));
  }
  if (ext.secrets.length) page.child(secretsSection(view, t, project, s, ext));
  if (ext.mcpServers.length) {
    page.child(section(view, t, view.t("extd.mcp"), view.t("extd.mcpHint"), list(t, ext.mcpServers.map((server) => rowBox(t, `extd-mcp-${server}`)
      .child(icon("server", 14, t.muted)).child(mono(div()).flex_1().text_size(12).text_color(t.foreground).child(server)).child(badge(t, view.t("extd.inProject"), "success"))))));
  }
  if (ext.skills.length) {
    page.child(section(view, t, view.t("extd.skills"), view.t("extd.skillsHint"), list(t, ext.skills.map((skill) => rowBox(t, `extd-skill-${skill}`)
      .child(icon("bot", 14, t.muted)).child(mono(div()).flex_1().text_size(12).text_color(t.foreground).child(skill))))));
  }
  const processes = (project.processes ?? []).filter((p) => typeof p?.name === "string" && p.name.startsWith(`ext-${id}-`));
  if (processes.length) {
    page.child(section(view, t, view.t("extd.processes"), null, list(t, processes.map((p) => rowBox(t, `extd-proc-${p.name}`)
      .child(dot(p.status === "Running" ? t.done : t.dim, 8)).child(mono(div()).flex_1().text_size(12).text_color(t.foreground).child(p.name))
      .child(button(t, `extd-logs-${p.name}`, { label: view.t("extd.logs"), variant: "ghost", size: "xs", disabled: !ctx.shell,
        onClick: (_e, cx) => view.openTab(cx, project, `${view.t("logs")} · ${p.name}`, processLogTab(project, p.name, view.t("actionUnavailable"))) }))))));
  }
  if (s.apps?.length) {
    page.child(section(view, t, view.t("extd.apps"), null, list(t, s.apps.map((app) => rowBox(t, `extd-app-${app.id}`)
      .child(v_flex().flex_1().min_w(0).gap(1).child(div().text_size(13).font_semibold().text_color(t.foreground).child(localized(view.lang, app.name, app.name_i18n)))
        .child(div().text_size(11).text_color(t.muted).child(localized(view.lang, app.description, app.description_i18n))))
      .child(button(t, `extd-app-open-${app.id}`, { label: view.t("ext.open"), icon: "external-link", variant: "secondary", size: "xs", onClick: (_e, cx) => view.openEmbeddedPage(cx, project, { url: app.url, name: localized(view.lang, app.name, app.name_i18n) || app.id, key: `app:${ext.id}:${app.id}` }) }))))));
  }
  if (ext.teams.length) {
    page.child(section(view, t, view.t("extd.teams"), view.t("extd.teamsHint"), list(t, ext.teams.map((slug) => rowBox(t, `extd-team-${slug}`)
      .child(icon("bot", 14, t.muted)).child(mono(div()).flex_1().text_size(12).text_color(t.foreground).child(slug))))));
  }
  const canRemove = view.allows(project, `workflow:${DAGS.remove}:run`);
  page.child(card(t, "extd-remove").child(h_flex().gap(12).p(14).items_center()
    .child(v_flex().flex_1().min_w(0).gap(2).child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("extd.removeCard")))
      .child(div().text_size(12).text_color(t.muted).child(view.t("extd.removeCardHint", { id }))))
    .child(button(t, "extd-remove-open", { label: view.t("extd.remove"), icon: "trash", variant: "outline", size: "sm", disabled: !canRemove || life?.phase === "running",
      leading: canRemove ? undefined : icon("lock", 12, t.muted), tooltip: canRemove ? undefined : view.t("access.locked", { capability: `workflow:${DAGS.remove}:run` }),
      onClick: (_e, cx) => { s.modal = { kind: "remove" }; cx.notify(); } }))));
  return page;
}

export default {
  id: "extension",
  icon: "puzzle",
  label: "navExtensions",
  nav: false,
  strings: "extensions",
  access: (view, project) => view.allows(project, "page:panel:apps"),
  async load(view, project, state, cx) {
    const s = init(state, view.routeOf(project.id).arg);
    const current = extOf(project, s.id);
    if (!current) return;
    // Running workflows are followed by their own loop; the rest is read on the page's cadence.
    if (Date.now() >= s.until && s.starting.size === 0) {
      s.until = Date.now() + RUN_MS * 5;
      await loadRuns(view, project, s, current, cx);
    }
  },
  render,
  modal(view, t, project, ctx) {
    const s = ctx.state;
    const ext = extOf(project, ctx.route.arg);
    if (!ext || !s.modal) return null;
    return s.modal.kind === "secrets" ? secretsModal(view, t, project, s, ext) : removeModal(view, t, project, s, ext);
  },
};
