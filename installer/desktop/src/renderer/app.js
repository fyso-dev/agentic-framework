// @ts-check
// The window: the environment list and its actions. Plain JS (the renderer is a browser
// page, so nothing strips TypeScript types here); tsc checks it through these JSDoc types.
import { currentStep, steps, installGuide } from "./onboarding.js";
// @ts-expect-error served by main.ts's app:// handler from node_modules/i18next
import i18nextModule from "./vendor/i18next.js";

/** @typedef {import("../shared/api.ts").Snapshot} Snapshot */
/** @typedef {import("../shared/api.ts").EnvironmentView} EnvironmentView */
/** @typedef {import("../shared/api.ts").ActionKind} ActionKind */
/** @typedef {import("../shared/api.ts").CreateView} CreateView */
/** @typedef {import("../shared/api.ts").CreateError} CreateError */
/** @typedef {import("../shared/api.ts").Stage} Stage */
/** @typedef {import("../shared/api.ts").BizView} BizView */
/** @typedef {import("../shared/api.ts").PasswordCopy} PasswordCopy */
/** @typedef {import("../shared/api.ts").EnginesView} EnginesView */
/** @typedef {import("../shared/api.ts").EngineState} EngineState */
/** @typedef {import("../shared/api.ts").CreateForm["engine"]} Engine */
/** @typedef {import("../shared/api.ts").FixView} FixView */

/** @type {import("i18next").i18n} */
const i18next = i18nextModule;
const fyso = window.fyso;
const PORT_BLOCK = 20;

const texts = await fyso.texts();
await i18next.init({ lng: texts.lng, fallbackLng: "es", resources: texts.resources, interpolation: { escapeValue: false, defaultVariables: texts.defaults } });
const t = i18next.t.bind(i18next);
const theme = byId("theme");
const languages = byId("language");
const dark = window.matchMedia("(prefers-color-scheme: dark)");
function labelTheme() {
  theme.title = t(dark.matches ? "header.toLight" : "header.toDark");
  theme.setAttribute("aria-label", theme.title);
}
dark.addEventListener("change", labelTheme);

function translateWindow() {
  labelTheme();
  languages.setAttribute("aria-label", t("header.language"));
  for (const option of languages.querySelectorAll("button")) {
    option.setAttribute("aria-pressed", String(option.lang === i18next.language));
  }
  document.documentElement.lang = i18next.language;
  document.title = t("app.title");
  for (const element of document.querySelectorAll("[data-i18n]")) {
    element.textContent = t(/** @type {string} */ (element.getAttribute("data-i18n")));
  }
}
translateWindow();

const list = /** @type {HTMLElement} */ (document.getElementById("list"));
const notice = /** @type {HTMLElement} */ (document.getElementById("notice"));
const newView = /** @type {HTMLElement} */ (document.getElementById("new-view"));

/** @param {string} id */
function byId(id) {
  return /** @type {HTMLElement} */ (document.getElementById(id));
}

/** @type {"list" | "new"} */
let currentView = "list";
/** @type {CreateView | null} */
let createView = null;
/** @type {BizView} */
let bizView = { kind: "idle" };
/**
 * Where "New environment" is: the choice, the local form, or bringing one from Fyso Business.
 * @type {"choice" | "local" | "biz"}
 */
let step = "choice";
/**
 * The engine step comes before the form (D100): false until the person continued from it.
 * Leaving "New environment" or going back to the choice asks again.
 */
let engineChosen = false;
/** @type {EnginesView | null} */
let enginesView = null;
/** @type {Engine | null} */
let enginePick = null;
const ENGINE_ORDER = /** @type {const} */ (["claude", "codex", "pi"]);
/** @param {"list" | "new"} view */
function show(view) {
  // A fresh creation starts at the CLI. Never interrupt a pending install or a Biz callback.
  if (view === "new" && currentView !== "new" && createView?.kind === "form" && bizView.kind === "idle") {
    step = "choice";
    engineChosen = false;
  }
  // A sign-in or a choice under way (the app was brought back to it): show that, not the choice.
  if (view === "new" && bizView.kind !== "idle") {
    step = "biz";
    engineChosen = true;
  }
  if (view === "new" && currentView !== "new") askEngines();
  currentView = view;
  if (view === "list") resumePassword.value = "";
  showGuide(view === "new" && createView?.kind === "running");
  // "New environment" opens this view; while it is open the button would lead nowhere.
  byId("new").hidden = view === "new";
  list.hidden = view !== "list";
  newView.hidden = view !== "new";
  renderNew();
  renderPending();
}

/** Which part of "New environment" shows. An install in progress always wins. */
function renderNew() {
  const installing = createView !== null && createView.kind !== "form";
  const bizForm = step === "biz" && bizView.kind === "chosen";
  const details = step === "local" || bizForm;
  const active = currentStep(createView, engineChosen, details);
  const engineStep = active === "cli";
  byId("new-choice").hidden = installing || engineStep || step !== "choice";
  byId("biz-flow").hidden = installing || engineStep || step !== "biz" || bizForm;
  local.hidden = !installing && !engineStep && !details;
  byId("engine-step").hidden = !engineStep;
  form.toggleAttribute("data-engine-step", engineStep);
  if (createView?.kind === "form") form.hidden = engineStep || !details;
  const back = byId("back-choice");
  back.hidden = installing || engineStep;
  back.textContent = t(step === "choice" ? "wizard.change_cli" : "choice.back");
  const progress = byId("wizard-steps");
  const complete = createView?.kind === "done";
  for (const [index, name] of steps.entries()) {
    const item = progress.children[index];
    if (!item) continue;
    item.classList.toggle("complete", complete || index < steps.indexOf(active));
    if (!complete && name === active) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  }
  const summary = byId("wizard-cli");
  summary.hidden = installing || engineStep || details || !enginePick;
  if (!summary.hidden) summary.textContent = t("wizard.chosen", { engine: t(`engine.${enginePick}`) });
  const repair = byId("create-fix");
  // A failed Biz start can return to sign-in after its single-use grant was consumed.
  const bizError = !installing && step === "biz" && !bizForm && !engineStep && bizView.kind === "idle";
  const slot = bizError ? byId("biz-repair-slot") : local;
  if (repair.parentElement !== slot) slot.append(repair);
  if (createView?.kind === "form") repair.hidden = !createView.fix || engineStep || step === "choice";
  renderEngines();
  byId("create-lead").hidden = bizForm;
  // A Fyso Business environment always gets a generated password: no choice there.
  byId("create-password-choice").hidden = bizForm;
  if (bizForm) choosePassword(false);
  const banner = byId("create-biz-project");
  banner.hidden = !bizForm || installing;
  if (bizView.kind === "chosen") {
    const organization = bizView.organizationName ?? bizView.organization;
    byId("create-biz-project-text").textContent = bizView.project
      ? t("biz.chosen", { project: bizView.project.name, organization })
      : t("biz.chosen_org", { organization });
    byId("create-biz-back").textContent = t(bizView.project ? "biz.other_project" : "biz.back");
  }
}

/**
 * @param {string} reason
 * @param {string | null} message Biz's own words: then retrying will not help, and the window says so.
 */
function bizReason(reason, message) {
  if (message) return t("biz.reason_said");
  const known = ["unreachable", "oauth_not_supported", "registration_failed", "timeout", "denied", "invalid_callback", "token_failed", "refused", "tool_error", "unexpected_response", "invalid_origin"];
  return t(`biz.reason_${known.includes(reason) ? reason : "unexpected_response"}`);
}

/**
 * @param {string} id
 * @param {string | null} message
 */
function bizSaid(id, message) {
  const said = byId(id);
  said.hidden = !message;
  said.textContent = message ? t("biz.said", { message }) : "";
}

/** @type {readonly EnvironmentView[]} */
let environments = [];
/** @type {Snapshot | null} */
let lastSnapshot = null;
/**
 * What "Copy password" last did for each environment, shown on its card for a while.
 * @type {Map<string, PasswordCopy>}
 */
const copies = new Map();
const COPY_NOTE_MS = 10_000;

/** @param {Extract<BizView, { kind: "organization" }>} view */
function renderOrganization(view) {
  const organization = view.organizationName ?? view.organization;
  byId("biz-org-title").textContent = t("biz.org_title", { organization });
  byId("biz-org-access").textContent = view.admin ? t("biz.org_admin", { organization }) : t("biz.org_departments");
  byId("biz-departments").replaceChildren(
    ...view.departments.map((d) => el("li", { "data-department-id": d.id }, el("strong", {}, d.name), ...(d.role ? [el("small", {}, t("biz.role", { role: d.role }))] : []))),
  );
  byId("biz-org-session").textContent = t("biz.org_session", { slug: view.organization });
  const twice = environments.find((e) => e.organization?.slug === view.organization);
  byId("biz-org-twice").hidden = !twice;
  byId("biz-org-twice").textContent = twice ? t("biz.org_twice", { name: twice.name }) : "";
  byId("biz-bring").textContent = t("biz.bring", { organization });
}

/** @param {BizView} view */
function renderBiz(view) {
  const was = bizView.kind;
  bizView = view;
  byId("biz-flow").setAttribute("data-biz", view.kind);
  for (const part of document.querySelectorAll("[data-biz-view]")) /** @type {HTMLElement} */ (part).hidden = part.getAttribute("data-biz-view") !== view.kind;
  if (view.kind === "signing-in") {
    const dev = byId("biz-dev");
    dev.hidden = !view.dev;
    dev.textContent = view.dev ? t("biz.dev", { url: view.bizUrl }) : "";
  }
  if (view.kind === "organization") renderOrganization(view);
  if (view.kind === "no-access") {
    byId("biz-no-access-title").textContent = view.organization ? t("biz.no_access", { organization: view.organization }) : t("biz.no_access_any");
    bizSaid("biz-no-access-said", view.message);
  }
  if (view.kind === "projects") {
    byId("biz-projects-title").textContent = t("biz.projects", { organization: view.organization });
    byId("biz-projects").replaceChildren(
      ...view.projects.map((p) => {
        const b = el("button", { type: "button", "data-project-id": p.id }, el("strong", {}, p.name));
        const details = [p.level ? t("biz.level", { level: p.level }) : "", p.teams.length ? t("biz.teams", { teams: p.teams.join(", ") }) : ""].filter(Boolean);
        if (details.length) b.append(el("small", {}, details.join(" · ")));
        b.addEventListener("click", () => void fyso.biz({ kind: "pick", projectId: p.id }));
        return el("li", {}, b);
      }),
    );
  }
  if (view.kind === "empty") {
    byId("biz-empty-title").textContent = t("biz.empty", { organization: view.organization });
    byId("biz-empty-help").textContent = t("biz.empty_help", { organization: view.organization });
  }
  if (view.kind === "failed") {
    byId("biz-failed-reason").textContent = bizReason(view.reason, view.message);
    bizSaid("biz-failed-said", view.message);
  }
  if (view.kind === "chosen" && was !== "chosen") {
    defaultName = false;
    field("name").value = view.project?.name ?? view.organizationName ?? view.organization;
  }
  if (view.kind === "idle") renderBizError();
  renderNew();
}

/** A Biz install that failed before creating anything is told where the person is. */
function renderBizError() {
  const box = byId("biz-create-error");
  const error = createView?.kind === "form" && createView.error && createView.error.kind !== "invalid" ? createView.error : null;
  box.hidden = error === null;
  box.replaceChildren(...(error ? errorText(error).map((line) => el("p", {}, line)) : []));
}

/**
 * @param {string} tag
 * @param {Record<string, string>} attrs
 * @param {(Node | string)[]} children
 */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/**
 * @param {ActionKind} kind
 * @param {string} id
 * @param {string} label
 * @param {boolean} enabled
 * @param {string} look small soft by default; "ghost" or "danger-text" (design system buttons)
 */
function button(kind, id, label, enabled, look = "") {
  const b = el("button", { type: "button", class: `small ${look}`.trim(), "data-action": kind });
  b.textContent = label;
  /** @type {HTMLButtonElement} */ (b).disabled = !enabled;
  b.addEventListener("click", () => void fyso.act(kind, id));
  return b;
}

/** @param {EnvironmentView} e */
function row(e) {
  const heading = el("div", { class: "heading" }, el("h2", { title: e.name }, e.name));
  const meta = el(
    "p",
    { class: "meta" },
    el("span", { class: `state state-${e.state}`, "data-state": e.state }, t(`state.${e.state}`)),
    el("span", { class: "sep" }, " · "),
    el("span", { class: "origin" }, e.organization ? t("origin.biz_org", { organization: e.organization.name ?? e.organization.slug }) : t(`origin.${e.origin}`)),
    el("span", { class: "sep" }, " · "),
    el("span", { class: "ports" }, t("list.port", { first: e.port, last: e.port + PORT_BLOCK - 1 })),
  );
  const actions = el(
    "div",
    { class: "actions" },
    e.can.stop ? button("stop", e.id, t("action.stop"), true) : button("start", e.id, t("action.start"), e.can.start),
    button("open-panel", e.id, t("action.open_panel"), e.can.openPanel),
    // Signing in with Fyso Business, the local password is an emergency key, not offered (D99).
    ...(e.signIn === "password" ? [button("copy-password", e.id, t("action.copy_password"), e.state !== "missing", "ghost")] : []),
    button("open-folder", e.id, t("action.open_folder"), true, "ghost"),
    button("remove", e.id, t("action.remove"), e.can.remove, "danger-text"),
  );
  const item = el("article", { class: "environment", "data-env-id": e.id }, el("div", { class: "env-main" }, heading, meta), actions);
  if (e.access && e.access !== "unknown") {
    const lost = e.access === "no-access" || e.access === "revoked";
    item.append(el("p", { class: lost ? "access lost" : "access", "data-access": e.access, role: lost ? "alert" : "status" }, t(`access.${e.access}`)));
  }
  if (e.state === "failed") item.append(el("p", { class: "hint" }, e.miseMissing ? t("state.mise_missing_hint") : t("state.failed_hint", { log: e.log })));
  if (e.state === "missing") item.append(el("p", { class: "hint is-warn" }, t("state.missing_hint", { folder: e.folder })));
  if (e.claude) item.append(claudeNote(e));
  const copy = copies.get(e.id);
  if (copy) item.append(el("p", { class: copy.kind === "copied" ? "hint" : "hint is-warn", "data-copy": copy.kind, role: "status" }, copyText(copy)));
  return item;
}

/**
 * D100: the environment's bots use Claude and cannot reach a login, or it holds the token but its
 * framework is too old to hand it over.
 * @param {EnvironmentView} e
 */
function claudeNote(e) {
  const note = el("p", { class: "hint is-warn claude-note", "data-claude": String(e.claude), role: "status" }, el("span", {}, t(e.claude === "needs-update" ? "claude.card_needs_update" : "claude.card_not_connected")));
  if (e.claude === "not-connected") {
    const busy = enginesView?.claude.kind === "signing-in" || enginesView?.claude.kind === "saving";
    const b = el("button", { type: "button", class: "small", "data-action": "connect-claude" }, t("engines.connect_claude"));
    /** @type {HTMLButtonElement} */ (b).disabled = busy;
    b.addEventListener("click", () => void fyso.engines({ kind: "connect", from: "card" }));
    note.append(b);
  }
  return note;
}

/** @param {PasswordCopy} copy */
function copyText(copy) {
  switch (copy.kind) {
    case "copied":
      return t("password.copied", { user: copy.user, seconds: copy.clearSeconds });
    case "not-stored":
      return t("password.not_stored", { user: copy.user });
    case "shared":
      return t("password.shared");
    case "failed":
      return t("password.failed");
  }
}

/** @param {Snapshot} snapshot */
function render(snapshot) {
  lastSnapshot = snapshot;
  environments = snapshot.environments;
  notice.hidden = snapshot.traySupported && !snapshot.error;
  notice.textContent = snapshot.error ? `${t("error.registry")} ${snapshot.error}` : t("tray.unavailable");
  notice.className = `notice alert ${snapshot.error ? "is-down" : "is-warn"}`;
  renderSummary(snapshot.environments);
  const rows = snapshot.environments.map(row);
  const empty = el("div", { class: "empty card" }, el("span", { class: "empty-icon", "aria-hidden": "true" }, "+"), el("h2", {}, t("list.empty_title")), el("p", {}, t("list.empty_help")));
  list.replaceChildren(...(rows.length ? rows : [empty]));
  list.setAttribute("data-ready", "true");
  renderDone();
}

/**
 * The top bar's state summary: quiet while all is well, a warning pill for what needs attention.
 * @param {readonly EnvironmentView[]} all
 */
function renderSummary(all) {
  const running = all.filter((e) => e.state === "running").length;
  const attention = all.filter((e) => e.state === "failed" || e.state === "missing" || e.access === "no-access" || e.access === "revoked").length;
  const summary = byId("summary");
  summary.hidden = all.length === 0;
  summary.textContent = t("list.summary", { running, total: all.length });
  summary.setAttribute("data-running", String(running > 0));
  const pill = byId("attention");
  pill.hidden = attention === 0;
  pill.textContent = t("list.attention", { count: attention });
}

// --- Creating a local environment ---

const local = byId("create-local");
const { showGuide, translateGuide } = installGuide(byId("wizard-team"), t);
const form = /** @type {HTMLFormElement} */ (byId("create-form"));
const resumePassword = /** @type {HTMLInputElement} */ (byId("create-resume-password"));
const field = (/** @type {string} */ name) => /** @type {HTMLInputElement} */ (form.elements.namedItem(name));
field("name").value = t("create.default_name");
let defaultName = true;
field("name").addEventListener("input", () => { defaultName = false; });
field("port").placeholder = t("create.port_auto");
const passwordChoice = /** @type {HTMLInputElement} */ (byId("create-choose-password"));

/**
 * "I'd rather choose my password": shows the field. Unticked, the field is emptied, so a password
 * typed and then given up on is never sent.
 * @param {boolean} chosen
 */
function choosePassword(chosen) {
  passwordChoice.checked = chosen;
  byId("create-password-field").hidden = !chosen;
  byId("create-password-auto").hidden = chosen;
  if (!chosen) field("chosen-password").value = "";
}
passwordChoice.addEventListener("change", () => {
  choosePassword(passwordChoice.checked);
  if (passwordChoice.checked) field("chosen-password").focus();
});
/** @type {number | null} */
let elapsedTimer = null;

/** @param {CreateError} error */
function errorText(error) {
  switch (error.kind) {
    case "invalid":
      return [t("create.invalid"), ...error.fields.map((f) => t(`create.invalid_${f}`))];
    case "prerequisites": {
      // macOS: the app opens Apple's installer itself (cltActions); the text says what happens.
      const clt = error.fix === "darwin" && error.missing.includes("clt");
      const fix = clt ? t(error.cltInstallStarted ? "create.clt_started" : "create.clt_offer") : t(`create.prerequisites_fix_${error.fix}`);
      return [t("create.prerequisites"), ...error.missing.map((m) => t(`create.missing_${m}`)), fix];
    }
    case "resources":
      return [t("create.resources")];
    case "biz-expired":
      return [t("create.biz_expired")];
    case "failed":
      // A full disk (#239) says which drive to free; any other failure keeps the generic text.
      if (error.cause?.kind === "no-space") return [t("create.no_space", { folder: error.cause.folder }), t("create.log", { log: error.log })];
      return [t("create.failed"), ...(error.message ? [error.message] : []), t("create.log", { log: error.log })];
  }
}

/**
 * The buttons under a macOS preflight that lacks the Command Line Tools: open Apple's installer,
 * then "It finished", which sends the form again so the preflight checks again.
 * @param {CreateError} error
 */
function cltActions(error) {
  if (error.kind !== "prerequisites" || error.fix !== "darwin" || !error.missing.includes("clt")) return [];
  const install = el("button", { type: "button", id: "clt-install", class: error.cltInstallStarted ? "ghost" : "primary" });
  install.textContent = t(error.cltInstallStarted ? "create.clt_reopen" : "create.clt_install");
  install.addEventListener("click", () => void fyso.create({ kind: "install-clt" }));
  if (!error.cltInstallStarted) return [el("div", { class: "actions" }, install)];
  const done = el("button", { type: "button", id: "clt-done", class: "primary" });
  done.textContent = t("create.clt_done");
  done.addEventListener("click", () => form.requestSubmit());
  return [el("div", { class: "actions" }, done, install)];
}

/** @param {readonly string[]} tail */
function renderTail(tail) {
  byId("create-details").hidden = tail.length === 0;
  byId("create-tail").textContent = tail.join("\n");
}

/** @param {string} step */
function failedAction(step) {
  if (step.startsWith("tool_")) return t("create.recovery_tools");
  switch (step) {
    case "generate": return t("create.recovery_project");
    case "trust": return t("create.recovery_prepare");
    case "web_auth":
    case "setup": return t("stage.configuring");
    case "git": return t("create.recovery_save");
    case "start": return t("stage.starting");
    default: return t("create.recovery_setup");
  }
}

/** @param {CreateView} view */
function renderCreate(view) {
  const previous = createView;
  createView = view;
  if (view.kind !== "partial" || previous?.kind !== "partial" || previous.folder !== view.folder) resumePassword.value = "";
  showGuide(view.kind === "running" && currentView === "new");
  local.setAttribute("data-create", view.kind);
  for (const [id, kind] of [["create-form", "form"], ["create-running", "running"], ["create-done", "done"], ["create-partial", "partial"]]) {
    byId(/** @type {string} */ (id)).hidden = view.kind !== kind;
  }
  // An install that ended or was removed asks for the engine again next time.
  if (view.kind === "done") engineChosen = false;
  if (view.kind === "form" && previous?.kind === "partial") {
    step = "choice";
    engineChosen = false;
  }
  if (elapsedTimer !== null) clearInterval(elapsedTimer);
  elapsedTimer = null;
  if (view.kind === "form") {
    byId("create-folder").textContent = view.folder;
    const dev = byId("create-dev-source");
    dev.hidden = view.devSource === null;
    dev.textContent = view.devSource ? t("create.dev_source", { source: view.devSource }) : "";
    const error = byId("create-error");
    error.hidden = view.error === null;
    error.replaceChildren(...(view.error ? [...errorText(view.error).map((line) => el("p", {}, line)), ...cltActions(view.error)] : []));
    if (view.error) error.setAttribute("data-error", view.error.kind);
    else error.removeAttribute("data-error");
    renderTail([]);
  }
  if (view.kind === "running") {
    if (previous?.kind !== "running") window.scrollTo(0, 0);
    choosePassword(false); // install.py has it; the window keeps no copy
    byId("create-running-title").textContent = t("create.running", { name: view.name });
    const at = view.stages.indexOf(view.stage);
    if (previous?.kind !== "running" || previous.stage !== view.stage || !byId("wizard-progress").textContent) {
      byId("wizard-progress").replaceChildren(
        t("wizard.progress", { current: at + 1, total: view.stages.length }),
        el("span", { class: "stage-announcement" }, ` · ${t(`stage.${view.stage}`)}`),
        ...view.stages.map((_, i) => el("span", { class: "stage-segment", "aria-hidden": "true", "data-state": i < at ? "past" : i === at ? "now" : "next" })),
      );
    }
    byId("create-stages").replaceChildren(
      ...view.stages.map((stage, i) => el("li", { class: i < at ? "past" : i === at ? "now" : "next", "data-stage": stage }, t(`stage.${stage}`))),
    );
    const tick = () => (byId("create-elapsed").textContent = t("create.elapsed", { seconds: Math.round((Date.now() - view.startedAt) / 1000) }));
    tick();
    elapsedTimer = window.setInterval(tick, 1000);
    byId("create-target").textContent = view.folder ? t("create.target", { folder: view.folder }) : "";
    const runtime = byId("create-runtime-progress");
    runtime.hidden = !view.runtime;
    runtime.dataset.phase = view.runtime?.kind ?? "";
    if (view.runtime?.kind === "downloading") {
      const { received, total } = view.runtime;
      const mb = (received / 1_000_000).toFixed(1);
      runtime.textContent = total ? t("runtime.download_progress", {
        received: mb, total: (total / 1_000_000).toFixed(1), percent: Math.min(100, Math.floor(100 * received / total)),
      }) : t("runtime.download_bytes", { received: mb });
    } else {
      runtime.textContent = view.runtime ? t(`runtime.${view.runtime.kind}`) : "";
    }
    const cancel = /** @type {HTMLButtonElement} */ (byId("create-cancel"));
    cancel.textContent = t(view.cancelling ? "create.cancelling" : "create.cancel");
    cancel.disabled = view.cancelling;
    cancel.toggleAttribute("data-busy", view.cancelling);
    renderTail(view.tail);
  }
  if (view.kind === "done") {
    byId("create-done-title").textContent = t("create.done", { name: view.name });
    renderDone();
    renderTail([]);
  }
  if (view.kind === "partial") {
    byId("create-partial-title").textContent = t(`create.partial_${view.reason}`, { name: view.name });
    const workflow = view.phase === "workflow";
    const what = workflow && view.canResume ? "create.partial_workflow_resumable" :
      view.bizIncomplete ? (view.canResume ? "create.partial_biz_incomplete" : "create.partial_biz_removable") :
      view.canResume ? "create.partial_resumable" : "create.partial_removable";
    byId("create-partial-what").textContent = t(what, { folder: view.folder });
    const message = byId("create-partial-message");
    const detail = [
      ...(view.missing ?? []).map((key) => t(`create.missing_${key}`)),
      !view.missing && view.failedStep ? t("create.failed_step", { step: failedAction(view.failedStep) }) : "",
      workflow ? "" : view.message ?? "",
    ].filter(Boolean).join(" ");
    message.hidden = detail === "";
    message.textContent = detail;
    const checks = byId("create-partial-checks");
    checks.hidden = view.checks.length === 0;
    checks.querySelector("ul")?.replaceChildren(...view.checks.map((check) => el("li", {}, check)));
    byId("create-partial-log").textContent = t("create.log", { log: view.log });
    const resume = /** @type {HTMLButtonElement} */ (byId("create-resume"));
    resume.hidden = !view.canResume;
    resume.textContent = t(view.busy === "resuming" ? "create.resuming" : "create.resume");
    const remove = /** @type {HTMLButtonElement} */ (byId("create-remove"));
    remove.textContent = t(view.busy === "removing" ? "create.removing" : "create.remove");
    resume.disabled = remove.disabled = view.busy !== null;
    const needsPassword = view.canResume && view.requiresPassword === true;
    byId("create-resume-password-field").hidden = !needsPassword;
    resumePassword.required = needsPassword;
    resumePassword.disabled = !needsPassword || view.busy !== null || view.fix?.run.kind === "running";
    resumePassword.setCustomValidity("");
    if (resumePassword.disabled) resumePassword.value = "";
    resume.toggleAttribute("data-busy", view.busy === "resuming");
    remove.toggleAttribute("data-busy", view.busy === "removing");
    renderTail(view.tail);
  }
  renderFix(view.kind === "form" || view.kind === "partial" ? (view.fix ?? null) : null, view.kind === "partial" && view.canResume);
  renderBizError();
  renderNew();
  renderPending();
}

/**
 * "Que lo arregle <engine>" (D109) under a failed create: the button (or why it is not offered),
 * the agent's lines while it works, then its report (redacted by the app) and how to publish it.
 * @param {FixView | null} fix
 * @param {boolean} canResume
 */
function renderFix(fix, canResume) {
  const box = byId("create-fix");
  /** @type {HTMLButtonElement} */ (byId("create-submit")).disabled = fix?.run.kind === "running";
  box.hidden = fix === null;
  if (!fix) return;
  const engine = t(`engine.${fix.engine}`);
  const run = fix.run;
  box.setAttribute("data-fix", run.kind);
  const partial = createView?.kind === "partial";
  const preflight = createView?.kind === "form" && createView.error?.kind === "prerequisites";
  byId("fix-recheck").hidden = !fix.unavailable || fix.unavailable === "checking" || fix.unavailable === "wsl" || run.kind === "running";
  byId("fix-lead").textContent = t(partial ? "fix.lead" : preflight ? "wizard.preflight" : "fix.lead_no_folder", { engine });
  byId("fix-lead").hidden = run.kind !== "idle" || fix.unavailable !== null;
  const hint = byId("fix-hint");
  hint.hidden = fix.unavailable === null;
  hint.setAttribute("data-unavailable", fix.unavailable ?? "");
  hint.textContent = fix.unavailable ? t(`fix.unavailable_${fix.unavailable.replace(/-/g, "_")}`, { engine }) : "";
  const start = /** @type {HTMLButtonElement} */ (byId("fix-start"));
  start.hidden = fix.unavailable !== null || run.kind === "running";
  start.textContent = t(run.kind === "idle" ? "fix.start" : "fix.again", { engine });
  start.className = run.kind === "done" ? "ghost" : "primary";
  const cancel = /** @type {HTMLButtonElement} */ (byId("fix-cancel"));
  cancel.hidden = run.kind !== "running";
  cancel.disabled = run.kind === "running" && run.cancelling;
  cancel.textContent = t(run.kind === "running" && run.cancelling ? "fix.cancelling" : "fix.cancel");
  // While the agent works on the folder, the install's own choices wait.
  for (const id of ["create-resume", "create-remove"]) {
    if (run.kind === "running") /** @type {HTMLButtonElement} */ (byId(id)).disabled = true;
  }
  const status = byId("fix-status");
  const statusText = run.kind === "running" ? t("fix.running", { engine }) : run.kind === "failed" ? t(`fix.failed_${run.reason.replace(/-/g, "_")}`, { engine }) : run.kind === "done" && canResume ? t("fix.resume_hint", { engine }) : "";
  status.hidden = statusText === "";
  status.textContent = statusText;
  status.className = run.kind === "failed" ? "error" : "";
  const lines = byId("fix-lines");
  const shown = run.kind === "idle" ? [] : run.lines;
  lines.hidden = shown.length === 0;
  const atBottom = lines.scrollTop + lines.clientHeight >= lines.scrollHeight - 4;
  lines.textContent = shown.join("\n");
  if (atBottom) lines.scrollTop = lines.scrollHeight;
  const report = byId("fix-report");
  report.hidden = run.kind !== "done";
  if (run.kind !== "done") return;
  byId("fix-report-help").textContent = t("fix.done_help");
  byId("fix-report-title").textContent = `${t("fix.done", { engine })}: ${run.title}`;
  byId("fix-report-body").textContent = run.report;
  const reason = byId("report-reason");
  reason.hidden = run.reason === null;
  reason.textContent = run.reason ? t(`report.reason_${run.reason.replace(/-/g, "_")}`) : "";
  const publish = /** @type {HTMLButtonElement} */ (byId("report-publish"));
  const p = fix.publish;
  publish.hidden = !run.publishable || p.kind === "published";
  publish.disabled = p.kind === "publishing";
  publish.toggleAttribute("data-busy", p.kind === "publishing");
  publish.textContent = t(p.kind === "publishing" ? "report.publishing" : "report.publish");
  const open = byId("report-open");
  open.hidden = run.publishable;
  open.textContent = t("report.open");
  open.className = run.publishable ? "" : "primary";
  byId("report-copy").textContent = t(fix.copied ? "report.copied" : "report.copy");
  const result = byId("report-result");
  const resultText = p.kind === "published" ? t("report.published") : p.kind === "failed" ? t("report.publish_failed", { message: p.message }) : p.kind === "opened" ? t(p.truncated ? "report.opened_truncated" : "report.opened") : "";
  result.hidden = resultText === "";
  result.textContent = resultText;
  result.className = p.kind === "failed" ? "error" : "";
  byId("report-issue").hidden = p.kind !== "published";
  byId("report-view-issue").textContent = p.kind === "published" ? p.url : "";
}

/**
 * The app's own update (D105): a newer version to download, one downloading, or one waiting for
 * the restart. Shown on every screen of the window, above the rest.
 * @param {import("../shared/api.ts").UpdateView} view
 */
function renderUpdate(view) {
  lastUpdate = view;
  const notice = byId("update");
  const button = byId("update-action");
  notice.hidden = view.kind === "none";
  if (view.kind === "none") return;
  notice.className = `notice alert ${view.kind === "downloading" ? "is-accent is-running" : "is-accent"}`;
  byId("update-text").textContent =
    view.kind === "script" ? t("update.script") : view.kind === "downloading" ? t("update.downloading", { version: view.version, percent: view.percent }) : t(view.kind === "ready" ? "update.ready" : "update.available", { version: view.version });
  button.hidden = view.kind === "downloading" || view.kind === "script";
  button.textContent = t(view.kind === "ready" ? "update.restart" : "update.download");
  button.dataset.command = view.kind === "ready" ? "restart" : "download";
}

/** In the list: an install in progress or left unfinished stays one click away. */
function renderPending() {
  const notice = byId("create-pending");
  const busy = createView && (createView.kind === "running" || createView.kind === "partial") ? createView : null;
  notice.hidden = currentView !== "list" || busy === null;
  if (!busy) return;
  notice.className = `notice alert ${busy.kind === "running" ? "is-accent is-running" : "is-warn"}`;
  byId("create-pending-text").textContent = t(busy.kind === "running" ? "create.pending_running" : "create.pending_partial", { name: busy.name });
  byId("create-pending-open").textContent = t("create.pending_open");
}

form.addEventListener("submit", (event) => {
  event.preventDefault(); // the page's CSP has form-action 'none'; the main process does the work
  if (createView?.kind !== "form" || !engineChosen || step === "choice" || (step === "biz" && bizView.kind !== "chosen")) return;
  const engine = /** @type {RadioNodeList} */ (form.elements.namedItem("engine")).value;
  void fyso.create({
    kind: "start",
    origin: step === "biz" ? "biz" : "local",
    form: {
      name: field("name").value,
      engine: /** @type {import("../shared/api.ts").CreateForm["engine"]} */ (engine),
      port: field("port").value,
      ...(step !== "biz" && passwordChoice.checked ? { chosenPassword: field("chosen-password").value } : {}),
    },
  });
});
byId("create-choose").addEventListener("click", () => void fyso.create({ kind: "choose-folder" }));
byId("create-cancel").addEventListener("click", () => void fyso.create({ kind: "cancel" }));
resumePassword.addEventListener("input", () => resumePassword.setCustomValidity(""));
byId("create-recovery").addEventListener("submit", (event) => {
  event.preventDefault();
  const view = createView;
  if (view?.kind !== "partial" || !view.canResume || view.busy !== null || view.fix?.run.kind === "running") return;
  if (resumePassword.required) {
    const chosenPassword = resumePassword.value;
    if (!chosenPassword) return;
    // Match the creator's password check so an invalid retry gets immediate feedback.
    const bytes = new TextEncoder().encode(chosenPassword).length;
    if (bytes < 12 || bytes > 72 || /[\r\n\0]/.test(chosenPassword)) {
      resumePassword.setCustomValidity(t("create.resume_password_invalid"));
      resumePassword.reportValidity();
      return;
    }
    resumePassword.value = "";
    void fyso.create({ kind: "resume", chosenPassword });
  } else {
    void fyso.create({ kind: "resume" });
  }
});
byId("fix-recheck").addEventListener("click", () => void fyso.create({ kind: "fix-recheck" }));
byId("fix-start").addEventListener("click", () => void fyso.create({ kind: "fix-start" }));
byId("fix-cancel").addEventListener("click", () => void fyso.create({ kind: "fix-cancel" }));
byId("report-publish").addEventListener("click", () => void fyso.create({ kind: "report-publish" }));
byId("report-open").addEventListener("click", () => void fyso.create({ kind: "report-open" }));
byId("report-copy").addEventListener("click", () => void fyso.create({ kind: "report-copy" }));
byId("report-view-issue").addEventListener("click", () => void fyso.create({ kind: "report-view-issue" }));
byId("create-remove").addEventListener("click", () => {
  resumePassword.value = "";
  void fyso.create({ kind: "remove" });
});
byId("create-open-panel").addEventListener("click", () => {
  if (createView?.kind === "done") void fyso.act("open-panel", createView.id);
});
byId("create-copy-password").addEventListener("click", () => {
  if (createView?.kind === "done") void fyso.act("copy-password", createView.id);
});

/**
 * The done screen: how to sign in, and what "Copy password" did. Its environment's sign-in comes
 * with the list, which may arrive before or after the done view.
 */
function renderDone() {
  if (createView?.kind !== "done") return;
  const id = createView.id;
  const biz = environments.find((e) => e.id === id)?.signIn === "biz";
  byId("create-done-help").textContent = t(biz ? "create.done_help_biz" : "create.done_help");
  byId("create-copy-password").hidden = biz;
  const note = byId("create-done-copied");
  const copy = biz ? undefined : copies.get(id);
  note.hidden = !copy;
  note.textContent = copy ? copyText(copy) : "";
  if (copy) note.setAttribute("data-copy", copy.kind);
}

/** @type {Map<string, number>} */
const copyTimers = new Map();
fyso.onPassword((copy) => {
  copies.set(copy.id, copy);
  window.clearTimeout(copyTimers.get(copy.id));
  copyTimers.set(
    copy.id,
    window.setTimeout(() => {
      copies.delete(copy.id);
      if (lastSnapshot) render(lastSnapshot);
      renderDone();
    }, COPY_NOTE_MS),
  );
  if (lastSnapshot) render(lastSnapshot);
  renderDone();
});
byId("create-to-list").addEventListener("click", () => {
  void fyso.create({ kind: "reset" });
  show("list");
});

// --- The AI engine step and "Conectar Claude" (D100) ---

const claudeBox = byId("claude-connect");

/** Ask the main process to look at the engines again (on entering "New environment"). */
function askEngines() {
  void fyso.engines({ kind: "check" });
}

/**
 * What a state means for one engine, in plain words.
 * @param {Engine} engine
 * @param {EngineState} state
 */
function engineText(engine, state) {
  if (state === "ready") return t("engines.state_ready");
  if (state === "missing") return t(`engines.missing_${engine === "codex" ? "codex" : "claude"}`);
  if (state === "keychain") return t("engines.state_keychain");
  if (engine === "claude") return t(enginesView?.canConnectClaude ? "engines.signed_out_claude" : "engines.signed_out_claude_terminal");
  return t(engine === "codex" ? "engines.signed_out_codex" : "engines.signed_out_pi");
}

/** @param {EnginesView} view */
function onEngines(view) {
  // Claude was just connected from the engine step: that is the engine the person wants.
  if (view.claude.kind === "saved" && enginesView?.claude.kind !== "saved" && view.from === "engines") enginePick = "claude";
  enginesView = view;
  const states = view.states;
  // The first engine ready here, unless the person picked one.
  if (states && enginePick === null) enginePick = ENGINE_ORDER.find((e) => states[e] === "ready") ?? "claude";
  renderEngines();
  if (lastSnapshot) render(lastSnapshot);
}

function renderEngines() {
  const view = enginesView;
  const states = view?.checking ? null : view?.states ?? null;
  const failed = !!view && !view.checking && !view.states;
  const rows = ENGINE_ORDER.map((engine) => {
    const state = states?.[engine] ?? null;
    const input = el("input", { type: "radio", name: "engine-pick", value: engine });
    /** @type {HTMLInputElement} */ (input).checked = enginePick === engine;
    input.addEventListener("change", () => {
      enginePick = engine;
      renderEngines();
      /** @type {HTMLInputElement | null} */ (byId("engine-list").querySelector(`input[value="${engine}"]`))?.focus();
    });
    const text = el("span", { class: "engine-text" }, el("strong", {}, t(`engine.${engine}`)), el("small", {}, state ? engineText(engine, state) : t(failed ? "wizard.unknown" : "engines.checking")));
    const row = el("div", { class: "engine-row", "data-engine": engine, "data-state": state ?? "checking" }, el("label", {}, input, text));
    if (engine === "claude" && view?.canConnectClaude && view.claude.kind === "idle") {
      const connect = el("button", { type: "button", class: "small primary", id: "claude-connect-start" }, t("engines.connect_claude"));
      connect.addEventListener("click", () => void fyso.engines({ kind: "connect", from: "engines" }));
      row.append(connect);
    }
    return row;
  });
  byId("engine-list").replaceChildren(...rows);
  byId("engine-detection-error").hidden = !failed;
  const ready = states !== null && enginePick !== null && states[enginePick] === "ready";
  const cont = /** @type {HTMLButtonElement} */ (byId("engine-continue"));
  cont.disabled = !ready;
  byId("engine-anyway").hidden = states === null || ready;
  byId("engine-anyway-help").hidden = states === null || ready;
  const recheck = /** @type {HTMLButtonElement} */ (byId("engine-recheck"));
  recheck.disabled = view?.checking === true;
  recheck.toggleAttribute("data-busy", view?.checking === true);
  renderClaudeBox();
}

/** The connect box: under the engines, or above the list when a card started it. */
function renderClaudeBox() {
  const view = enginesView;
  const claude = view?.claude ?? { kind: "idle" };
  const fromCard = view?.from === "card" && claude.kind !== "idle";
  const slot = byId(fromCard ? "claude-card-slot" : "claude-engine-slot");
  if (claudeBox.parentElement !== slot) slot.append(claudeBox);
  // In the engine step it is there while Claude can be connected (the token field), or while busy.
  claudeBox.hidden = fromCard ? currentView !== "list" : claude.kind === "idle" && !view?.canConnectClaude;
  claudeBox.setAttribute("data-claude", claude.kind);
  for (const part of claudeBox.querySelectorAll("[data-claude-view]")) /** @type {HTMLElement} */ (part).hidden = part.getAttribute("data-claude-view") !== claude.kind;
  byId("claude-paste").hidden = claude.kind === "saving" || claude.kind === "saved";
  if (claude.kind === "signing-in") /** @type {HTMLButtonElement} */ (byId("claude-reopen")).disabled = !claude.url;
  if (claude.kind === "saved") {
    byId("claude-saved-text").textContent = claude.environments === 0 ? t("claude.saved_none") : t("claude.saved", { count: claude.environments });
    const update = byId("claude-saved-update");
    update.hidden = claude.needsUpdate.length === 0;
    update.textContent = t("claude.needs_update", { names: claude.needsUpdate.join(", ") });
    const failed = byId("claude-saved-failed");
    failed.hidden = claude.failed.length === 0;
    failed.textContent = t("claude.write_failed_some", { names: claude.failed.join(", ") });
  }
  if (claude.kind === "failed") byId("claude-failed-text").textContent = t(`claude.failed_${claude.reason}`);
}

const claudeField = (/** @type {string} */ name) => /** @type {HTMLInputElement} */ (claudeBox.querySelector(`input[name="${name}"]`));
byId("claude-code-send").addEventListener("click", () => {
  const code = claudeField("claude-code");
  if (code.value.trim()) void fyso.engines({ kind: "code", code: code.value });
  code.value = "";
});
byId("claude-token-send").addEventListener("click", () => {
  const token = claudeField("claude-token");
  if (token.value.trim()) void fyso.engines({ kind: "token", token: token.value });
  token.value = ""; // the window keeps no copy
  /** @type {HTMLDetailsElement} */ (byId("claude-paste")).open = false;
});
byId("claude-reopen").addEventListener("click", () => void fyso.engines({ kind: "reopen" }));
byId("claude-cancel").addEventListener("click", () => void fyso.engines({ kind: "cancel" }));
byId("claude-retry").addEventListener("click", () => void fyso.engines({ kind: "connect", from: enginesView?.from ?? "engines" }));
for (const b of claudeBox.querySelectorAll(".claude-dismiss")) b.addEventListener("click", () => void fyso.engines({ kind: "dismiss" }));
byId("engine-recheck").addEventListener("click", askEngines);

/** Continue to the form with the picked engine (connected, or on purpose without). */
function continueWithEngine() {
  if (!enginePick || !enginesView?.states || enginesView.checking) return;
  const radio = /** @type {HTMLInputElement | null} */ (form.querySelector(`input[name="engine"][value="${enginePick}"]`));
  if (radio) radio.checked = true;
  byId("create-engine-name").textContent = t(`engine.${enginePick}`);
  engineChosen = true;
  renderNew();
}
byId("engine-continue").addEventListener("click", continueWithEngine);
byId("engine-anyway").addEventListener("click", continueWithEngine);
byId("create-engine-change").addEventListener("click", () => {
  engineChosen = false;
  askEngines();
  renderNew();
});

// --- The choice, and bringing an environment from Fyso Business ---

byId("choose-local").addEventListener("click", () => {
  step = "local";
  renderNew();
});
byId("choose-biz").addEventListener("click", () => {
  step = "biz";
  renderNew();
  void fyso.biz({ kind: "sign-in" });
});
byId("biz-sign-in").addEventListener("click", () => void fyso.biz({ kind: "sign-in" }));
for (const b of document.querySelectorAll(".biz-again")) b.addEventListener("click", () => void fyso.biz({ kind: "sign-in" }));
for (const b of document.querySelectorAll(".biz-cancel")) {
  b.addEventListener("click", () => {
    void fyso.biz({ kind: "cancel" });
    step = "choice";
    renderNew();
  });
}
byId("biz-reopen").addEventListener("click", () => void fyso.biz({ kind: "reopen" }));
byId("biz-retry").addEventListener("click", () => void fyso.biz({ kind: "retry" }));
byId("biz-bring").addEventListener("click", () => void fyso.biz({ kind: "bring" }));
byId("create-biz-back").addEventListener("click", () => void fyso.biz({ kind: "back" }));
byId("back-choice").addEventListener("click", () => {
  if (step === "choice") {
    engineChosen = false;
    askEngines();
    renderNew();
    return;
  }
  if (bizView.kind !== "idle") void fyso.biz({ kind: "cancel" });
  step = "choice";
  renderNew();
});
byId("create-pending-open").addEventListener("click", () => show("new"));
byId("update-action").addEventListener("click", (event) => {
  const command = /** @type {HTMLElement} */ (event.currentTarget).dataset.command;
  if (command === "restart" || command === "download") void fyso.update(command);
});

document.getElementById("new")?.addEventListener("click", () => show("new"));
document.getElementById("back")?.addEventListener("click", () => {
  if (createView?.kind === "done") void fyso.create({ kind: "reset" });
  // Leaving "New environment" abandons a sign-in or a choice (the unused grant is revoked).
  if (bizView.kind !== "idle") void fyso.biz({ kind: "cancel" });
  show("list");
});
/** @type {import("../shared/api.ts").UpdateView | undefined} */
let lastUpdate;

/** @param {string} lng */
async function applyLanguage(lng) {
  if (i18next.language === lng) return;
  await i18next.changeLanguage(lng);
  translateWindow();
  translateGuide();
  if (defaultName) field("name").value = t("create.default_name");
  field("port").placeholder = t("create.port_auto");
  if (lastUpdate) renderUpdate(lastUpdate);
  if (lastSnapshot) render(lastSnapshot);
  renderBiz(bizView);
  byId("wizard-progress").textContent = "";
  if (createView) renderCreate(createView);
}
theme.addEventListener("click", () => void fyso.setAppearance("theme", dark.matches ? "light" : "dark"));
for (const option of languages.querySelectorAll("button")) {
  option.addEventListener("click", () => void fyso.setAppearance("lng", option.lang));
}
fyso.onLanguage(applyLanguage);

fyso.onView(show);
fyso.onSnapshot(render);
fyso.onCreate(renderCreate);
fyso.onBiz(renderBiz);
fyso.onEngines(onEngines);
fyso.onUpdate(renderUpdate);
renderUpdate(await fyso.updateView());
onEngines(await fyso.enginesView());
renderBiz(await fyso.bizView());
renderCreate(await fyso.createView());
const first = await fyso.snapshot();
render(first);
// First run: with no environment and nothing under way, start with the CLI.
const created = /** @type {CreateView | null} */ (createView);
if (first.environments.length === 0 && !first.error && created?.kind === "form") show("new");
