// The bot editor of the Bots screen (board "EDITAR BOT"): Perfil, Instrucciones and Conectores. The
// bot's current native entry is read with `fyso-bot-architect OP=read`; "Revisar cambios" sends
// `OP=plan ACTION=update|create` with only the changed fields (BOT_B64) and the list's review dialog
// applies it (`OP=apply`). A bot opens as route arg "edit:<openmausbot id>" and a new one as "new".
import { div } from "gpui-kit";
import { h_flex, v_flex, TextareaState, Textarea } from "gpui-base";
import { badge, button, card, eyebrow, formRow, icon, inputBox, mascot, mono, rule, tabsRow } from "../ui.js";
import { botTint } from "../mascot.js";
import {
  NAME_MAX, SOUL_MAX_BYTES, SOUL_WARN_BYTES, accessFor, buildPatch, byteLength, lockOf, scopeServers, selectServer, soulFileLabel, validateForm,
} from "./bots-data.js";

const SECTIONS = ["role", "rules", "tone", "examples"];
const CAP = "workflow:fyso-bot-architect:run";

export function openEditor(view, cx, project, row) {
  view.navigate(cx, project, "bots", row ? `edit:${row.id}` : "new");
}

/** Engines of the last setup check; without one, the engines and models the roster already uses. */
function engineList(state, roster) {
  if (state.engines?.length) return { list: state.engines.map((e) => ({ id: e.id, label: e.label ?? e.id, ok: e.ok !== false, models: e.models ?? [] })), checked: true };
  const byId = new Map();
  for (const row of roster) {
    const slash = row.model.indexOf("/");
    if (slash < 0) continue;
    const id = row.model.slice(0, slash);
    const entry = byId.get(id) ?? { id, label: id, ok: true, models: [] };
    const model = row.model.slice(slash + 1);
    if (!entry.models.includes(model)) entry.models.push(model);
    byId.set(id, entry);
  }
  return { list: [...byId.values()], checked: false };
}

function resetForm(view, state, arg, original, row, runtimeLive, engines) {
  view.dropFields("bots.edit");
  state.form?.area?.release?.();
  const first = engines.list.find((e) => e.ok) ?? engines.list[0];
  const initial = {
    name: original?.name ?? "", title: original?.title ?? row?.title ?? "", team: original?.team ?? row?.team ?? "",
    engine: original?.engine || first?.id || "", model: original?.modelId || first?.models[0] || "",
    approval: original?.approval ?? "ask", soul: original?.soul.kind === "inline" ? original.soul.text : "", uses: original ? original.usesWorkflows : true,
  };
  state.form = { arg, initial, tab: "perfil", engine: initial.engine, model: initial.model, approval: initial.approval, uses: initial.uses, team: initial.team,
    scope: runtimeLive?.toolScope ?? original?.tools, scopeChanged: false, errors: {}, area: null, soul: initial.soul };
  view.field("bots.edit.name", { value: initial.name }).set_value(initial.name);
  view.field("bots.edit.title", { value: initial.title }).set_value(initial.title);
  view.field("bots.edit.model", { value: initial.model }).set_value(initial.model);
  return state.form;
}

const currentSoul = (form) => (form.area ? form.area.value() : form.soul);

/** The editor page for the route's bot, or an empty form for "new". */
export function renderEditor(view, t, project, ctx, host) {
  const { state, roster } = host;
  const arg = ctx.route.arg;
  const creating = arg === "new";
  const id = creating ? null : String(arg).slice(5);
  const row = roster.find((r) => r.id === id);
  const back = (cx) => { view.dropFields("bots.edit"); state.form?.area?.release?.(); state.form = null; state.native = null; host.back(cx); };
  const backButton = button(t, "edit-back", { label: `← ${view.t("back")}`, variant: "ghost", size: "xs", onClick: (_e, cx) => back(cx) });
  const header = (title, subtitle, actions = []) => h_flex().w_full().gap(16).items_end().justify_between()
    .child(v_flex().min_w(0).gap(4).child(backButton)
      .child(mono(div()).text_size(11).font_medium().text_color(t.muted).child(`${view.t("environment")} · ${project.name}`.toUpperCase()))
      .child(div().text_size(22).font_semibold().text_color(t.foreground).child(title))
      .when(Boolean(subtitle), (el) => el.child(div().text_size(13).text_color(t.muted).child(subtitle))))
    .child(h_flex().gap(8).flex_none().items_center().children(actions));
  const message = (text, retry) => v_flex().gap(14).child(header(view.t("edit.title")))
    .child(card(t, "edit-wait").p(16).gap(10).child(div().text_size(13).text_color(t.muted).child(text))
      .when(Boolean(retry), (el) => el.child(button(t, "edit-retry", { label: view.t("retry"), onClick: (_e, cx) => { state.native = null; cx.notify(); } }))));

  if (state.runtime.status !== "ok") return message(view.t(state.runtime.status === "error" ? "bots.loadError" : "loading", { what: "OpenMausBot", code: state.runtime.code || "—" }));
  if (!creating && !row) return message(view.t("edit.notFound"));
  if (!creating && !ctx.can(CAP)) return message(view.t("access.locked", { capability: CAP }));
  let original = null;
  if (!creating) {
    if (state.native?.id !== id || state.native.status === "loading") return message(view.t("edit.loadingBot"));
    if (state.native.status === "error") return message(`${view.t("edit.readFailed")} ${state.native.error ?? ""}`, true);
    original = state.native.entry;
  }
  const engines = engineList(state, roster);
  const form = state.form?.arg === arg ? state.form : resetForm(view, state, arg, original, row, row?.live, engines);
  const name = view.field("bots.edit.name"); const title = view.field("bots.edit.title"); const modelField = view.field("bots.edit.model");
  const canEdit = ctx.can(CAP);
  const lock = lockOf(row, "update");
  const deleteLock = lockOf(row, "delete");
  const bytes = byteLength(currentSoul(form));
  const soulOver = bytes > SOUL_MAX_BYTES;

  const ensureArea = () => {
    if (form.area) return;
    form.area = TextareaState.new({ placeholder: view.t(original?.soul.kind === "file" ? "edit.soulFilePlaceholder" : "edit.soulPlaceholder"), value: form.soul, rows: 16 });
    form.area.on("change", (_e, c) => c.notify());
  };

  const save = (cx) => {
    const values = { name: name.value(), title: title.value(), team: form.team, model: form.engine ? `${form.engine}/${form.model}` : form.model, soul: currentSoul(form),
      approval: form.approval, uses: form.uses, scope: form.scope, scopeChanged: form.scopeChanged, chief: row?.chief === true };
    const errors = validateForm({ ...values, model: values.model }, { roster, selfId: id, creating, original });
    form.errors = errors;
    if (Object.keys(errors).length) {
      form.tab = errors.soul && !errors.name && !errors.model && !errors.team ? "instrucciones" : "perfil";
      if (form.tab === "instrucciones") ensureArea();
      cx.notify();
      return;
    }
    const patch = buildPatch(values, original);
    if (!creating && Object.keys(patch).length === 0) { view.toast("edit.noChanges", "info"); return; }
    host.plan(cx, { action: creating ? "create" : "update", botId: id, patch, name: values.name.trim() });
  };

  const tabs = [
    { id: "perfil", label: view.t("edit.tab.perfil") },
    { id: "instrucciones", label: view.t("edit.tab.instrucciones") },
    { id: "conectores", label: view.t("edit.tab.conectores"), count: (form.uses ? 1 : 0) + scopeServers(form.scope).filter((s) => accessFor(form.scope, s) !== "none").length },
  ];
  const err = (key) => (form.errors[key] ? div().text_size(12).text_color(t.ansi1).child(`× ${view.t(form.errors[key], { max: NAME_MAX, extra: Math.max(0, bytes - SOUL_MAX_BYTES) })}`) : div());
  const body = v_flex().gap(14).p(16);
  if (lock) body.child(div().p(10).rounded(8).bg(`${t.working}1A`).text_size(12).text_color(t.foreground).child(view.t(`bots.lock.${lock}`)));

  if (form.tab === "perfil") {
    const known = engines.list.find((e) => e.id === form.engine)?.models ?? [];
    const models = form.model && !known.includes(form.model) ? [form.model, ...known] : known;
    const teams = [...new Set(roster.map((r) => r.team).filter(Boolean))];
    body.child(formRow(t, view.t("edit.name"), inputBox(t, name))).child(err("name"))
      .child(formRow(t, view.t("edit.role"), inputBox(t, title)));
    body.child(formRow(t, view.t("edit.team"), teams.length
        ? tabsRow(t, "edit-teams", [{ id: "", label: view.t("bots.team.none") }, ...teams.map((n) => ({ id: n, label: n }))], form.team, (tid, cx) => { form.team = tid; cx.notify(); })
        : div().text_size(12).text_color(t.muted).child(view.t("edit.noTeams")),
      view.t(form.errors.team ? "edit.teamLeave" : "edit.teamHint")))
      .child(formRow(t, view.t("edit.engine"), tabsRow(t, "edit-engine", engines.list.map((e) => ({ id: e.id, label: `${e.label}${e.ok ? "" : ` · ${view.t("edit.unauth")}`}` })), form.engine,
        (eid, cx) => {
          const next = engines.list.find((e) => e.id === eid);
          if (next?.ok === false) return;
          form.engine = eid;
          if (!next.models.includes(form.model)) { form.model = next.models[0] ?? ""; modelField.set_value(form.model); }
          cx.notify();
        }), engines.checked ? null : view.t("edit.enginesUnchecked")))
      .child(formRow(t, view.t("edit.model"), models.length
        ? tabsRow(t, "edit-model", models.map((m) => ({ id: m, label: m })), form.model, (mid, cx) => { form.model = mid; cx.notify(); })
        : inputBox(t, modelField)))
      .child(err("model"))
      .child(formRow(t, view.t("edit.approval"), tabsRow(t, "edit-approval", [{ id: "ask", label: view.t("bots.approval.ask") }, { id: "full", label: view.t("bots.approval.full") }], form.approval,
        (aid, cx) => { form.approval = aid; cx.notify(); }), view.t(form.approval === "full" ? "edit.approvalFullHint" : "edit.approvalAskHint")));
    if (original?.skills.length) body.child(div().text_size(11).text_color(t.muted).child(`${view.t("edit.skillsReadOnly")}: ${original.skills.map((s) => /([^/]+)\/SKILL\.md$/.exec(s)?.[1] ?? s).join(", ")}`));
  } else if (form.tab === "instrucciones") {
    body.child(h_flex().gap(6).items_center().flex_wrap()
      .children(SECTIONS.map((key) => button(t, `edit-sec-${key}`, { label: `+ ${view.t(`edit.section.${key}`)}`, size: "xs", variant: "outline", tooltip: view.t("edit.addSection"),
        onClick: (_e, cx) => {
          if (!form.area) return;
          const text = form.area.value();
          const lead = text && !text.endsWith("\n\n") ? (text.endsWith("\n") ? "\n" : "\n\n") : "";
          form.area.set_value(`${text}${lead}## ${view.t(`edit.section.${key}`)}\n`);
          form.area.focus();
          cx.notify();
        } }))))
      .child(form.area ? Textarea.new(form.area).w_full().h(300).text_size(13).text_color(t.foreground) : div())
      .child(h_flex().gap(8).items_center()
        .when(original?.soul.kind === "file", (el) => el.child(mono(div()).text_size(11).text_color(t.muted).truncate().child(`${view.t("edit.soulFile")}: ${soulFileLabel(original.soul.file)}`)))
        .child(div().flex_1())
        .child(mono(div()).text_size(11).text_color(soulOver ? t.ansi1 : bytes >= SOUL_WARN_BYTES ? t.ansi3 : t.muted)
          .child(view.t("edit.bytes", { used: view.n(bytes), max: view.n(SOUL_MAX_BYTES) }))))
      .child(err("soul"));
  } else {
    const rows = new Map();
    for (const s of state.serversNative ?? []) rows.set(s.name, { name: s.name, available: s.enabled !== false });
    for (const s of state.servers ?? []) if (!rows.has(s.name)) rows.set(s.name, { name: s.name, available: form.uses, needsProject: !form.uses });
    for (const n of scopeServers(form.scope)) if (!rows.has(n)) rows.set(n, { name: n, available: false });
    body.child(h_flex().gap(10).items_center().h(34)
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(13).font_medium().text_color(t.foreground).child(view.t("edit.uses")))
        .child(div().text_size(11).text_color(t.muted).child(view.t("edit.usesHint"))))
      .child(button(t, "edit-uses", { label: view.t(form.uses ? "edit.on" : "edit.off"), size: "xs", variant: form.uses ? "violet" : "outline", disabled: Boolean(original?.usesWorkflows),
        onClick: (_e, cx) => { form.uses = !form.uses; cx.notify(); } })))
      .child(rule(t)).child(eyebrow(t, view.t("edit.servers")));
    if (state.servers === null) body.child(div().text_size(12).text_color(t.muted).child(view.t("loading")));
    else if (!rows.size) body.child(div().text_size(12).text_color(t.muted).child(view.t("edit.noServers")));
    for (const r of [...rows.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      const level = accessFor(form.scope, r.name);
      body.child(h_flex().id(`srv-${r.name}`).gap(10).items_center().h(32)
        .child(icon("server", 14, t.muted))
        .child(mono(div()).flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(r.name))
        .child(badge(t, view.t(`edit.level.${level}`), level === "all" ? "success" : level === "some" ? "warning" : "neutral"))
        .when(r.needsProject, (el) => el.child(div().text_size(11).text_color(t.muted).child(view.t("edit.needsProject"))))
        .child(button(t, `srv-toggle-${r.name}`, { label: view.t(level === "none" ? "edit.allow" : "edit.remove"), size: "xs", variant: "outline", disabled: !r.available && level === "none",
          onClick: (_e, cx) => { form.scope = selectServer(form.scope, r.name, level === "none"); form.scopeChanged = true; cx.notify(); } })));
    }
    body.child(div().text_size(11).text_color(t.muted).child(view.t("edit.appsInPanel")));
  }

  const heading = original?.name || name.value().trim() || view.t("edit.newTitle");
  const actions = [];
  if (!creating) actions.push(view.gated(t, "edit-delete", { label: view.t("edit.delete"), variant: "outline", disabled: Boolean(deleteLock || lock),
    tooltip: deleteLock || lock ? view.t(`bots.lock.${deleteLock || lock}`) : undefined, onClick: (_e, cx) => host.confirmDelete(cx, id, row.name) }, canEdit, CAP));
  const foot = h_flex().w_full().px(16).py(12).gap(8).items_center().justify_end().border_t(1).border_color(t.border)
    .child(button(t, "edit-cancel", { label: view.t("cancel"), onClick: (_e, cx) => back(cx) }))
    .child(view.gated(t, "edit-save", { label: view.t("edit.review"), variant: "violet", disabled: Boolean(lock), onClick: (_e, cx) => save(cx) }, canEdit, CAP));

  return v_flex().gap(14)
    .child(header(heading, original?.title || title.value() || (creating ? view.t("edit.newHint") : null), actions))
    .child(card(t, "edit-card")
      .child(h_flex().w_full().px(16).py(12).gap(12).items_center()
        .child(mascot(t, view.mascotOf?.(heading), heading, 32, botTint(row?.live?.color)))
        .child(div().flex_1().min_w(0).text_size(13).text_color(t.muted).truncate().child(view.t("edit.tabTitle", { name: heading }))))
      .child(rule(t))
      .child(h_flex().px(16).py(10).child(tabsRow(t, "edit-tabs", tabs, form.tab, (tid, cx) => {
        if (tid === "instrucciones") ensureArea();
        if (tid === "conectores") host.loadServers(cx);
        form.tab = tid;
        cx.notify();
      })))
      .child(rule(t))
      .child(body)
      .child(foot));
}
