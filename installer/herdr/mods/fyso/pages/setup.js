// Puesta a punto: native screen of the Fyso shell (docs/herdr-shell.md, "Screens"). The same
// checks, fixes and extension steps as the panel's Setup screen, through the same Dagu workflows
// (fyso-setup-check, fyso-snapshot, fyso-setup-fix, fyso-setup-fix-publish) and the gateway.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, dot, eyebrow, icon, inputBox, mono, pageHeader } from "../ui.js";
import { clockLabel, elapsed } from "../lib.js";
import { finished } from "../dag.js";
import {
  DAGS, checkOf, checkText, deriveSteps, extensionList, fixEngine, fixParams, fixReport, hintArgv, hostOf, localized,
  logLines, missingSecret, publishResult, reportText, runPhase, safeUrl, secretValues, secretsOutcome, snapshotResult,
} from "./setup-data.js";

const BACKGROUND_MS = 30000;
const IDLE_MS = 15000;
const BUSY_MS = 3000;
const RUN_POLL_MS = 1200;
const LOG_POLL_MS = 1500;
const RUN_LIMIT_MS = 15 * 60 * 1000;
const FIX_LIMIT_MS = 30 * 60 * 1000;
const FORM_PREFIX = "setup.ext";

// Module-level cache per environment: the sidebar badge reads it with the page closed.
const cache = new Map();

function entryOf(project) {
  let entry = cache.get(project.id);
  if (!entry) {
    entry = { loaded: false, until: 0, reading: false, check: undefined, checkRun: null, snapshotRun: null, snapshotResult: null,
      extensions: [], starting: {}, extRuns: {} };
    cache.set(project.id, entry);
  }
  return entry;
}

function modelOf(entry) {
  const checking = entry.starting.check || runPhase(entry.checkRun) === "running";
  const saving = entry.starting.snapshot || runPhase(entry.snapshotRun) === "running";
  return deriveSteps({
    loaded: entry.loaded,
    checkPhase: checking ? "running" : runPhase(entry.checkRun),
    check: entry.check,
    snapshotPhase: saving ? "running" : runPhase(entry.snapshotRun),
    extensions: entry.extensions,
  });
}

/** Reads the last runs and the installed extensions into the cache (throttled by `ms`). */
async function refresh(view, project, cx, ms) {
  const entry = entryOf(project);
  if (entry.reading || Date.now() < entry.until) return;
  entry.reading = true;
  entry.until = Date.now() + ms;
  const dag = view.dag(project);
  const lastRun = async (name, previous) => {
    try { return { run: await dag.last(name) }; } catch { return { run: previous, unavailable: true }; }
  };
  try {
    const [check, snapshot, extensions] = await Promise.all([
      entry.starting.check ? null : lastRun(DAGS.check, entry.checkRun),
      entry.starting.snapshot ? null : lastRun(DAGS.snapshot, entry.snapshotRun),
      view.api(project, "GET", "/config/extensions.json").catch(() => ({ status: 0 })),
    ]);
    if (check && !check.unavailable) {
      const changed = check.run?.id !== entry.checkRun?.id || runPhase(check.run) !== runPhase(entry.checkRun);
      entry.checkRun = check.run;
      if (runPhase(check.run) === "ok" && (changed || !entry.check)) {
        entry.check = checkOf(await dag.outputs(DAGS.check, check.run.id).catch(() => null)) ?? entry.check;
      }
    }
    if (snapshot && !snapshot.unavailable) {
      const changed = snapshot.run?.id !== entry.snapshotRun?.id || runPhase(snapshot.run) !== runPhase(entry.snapshotRun);
      entry.snapshotRun = snapshot.run;
      if (runPhase(snapshot.run) === "ok" && (changed || entry.snapshotResult === null)) {
        entry.snapshotResult = snapshotResult((await dag.outputs(DAGS.snapshot, snapshot.run.id).catch(() => ({}))).result);
      }
    }
    if (extensions.status >= 200 && extensions.status < 300) entry.extensions = extensionList(extensions.json);
    entry.loaded = true;
    cx?.notify?.();
  } finally {
    entry.reading = false;
  }
}

/** Polls a Dagu run until it ends (or the limit passes); `tick(run)` after every read. */
async function follow(cx, dag, name, id, every, limit, tick) {
  const end = Date.now() + limit;
  let run = null;
  while (Date.now() < end) {
    await cx.sleep(every);
    try { run = await dag.run(name, id); } catch { continue; }
    if (finished(run.status)) return run;
    if (tick) await tick(run);
  }
  return run;
}

const errorText = (error) => String(error?.message && error.message !== "dagu" ? error.message : error?.status ? `HTTP ${error.status}` : "").slice(0, 240);

/** Runs the project's check or save and updates the cache with its outcome. */
function runKind(view, project, cx, kind) {
  const entry = entryOf(project);
  if (entry.starting[kind] || runPhase(kind === "check" ? entry.checkRun : entry.snapshotRun) === "running") return;
  const name = kind === "check" ? DAGS.check : DAGS.snapshot;
  const key = kind === "check" ? "checkRun" : "snapshotRun";
  entry.starting[kind] = true;
  cx.notify();
  cx.spawn(async (cx) => {
    const dag = view.dag(project);
    try {
      const id = await dag.start(name);
      entry[key] = { id, status: "running" };
      entry.starting[kind] = false;
      cx.notify();
      const run = await follow(cx, dag, name, id, RUN_POLL_MS, RUN_LIMIT_MS, null);
      entry[key] = run ?? { id, status: "failed", error: "" };
      if (runPhase(entry[key]) === "ok") {
        const outputs = await dag.outputs(name, id).catch(() => ({}));
        if (kind === "check") entry.check = checkOf(outputs) ?? entry.check;
        else entry.snapshotResult = snapshotResult(outputs.result);
      }
    } catch (error) {
      entry[key] = { status: "failed", error: errorText(error) };
    } finally {
      entry.starting[kind] = false;
      cx.notify();
    }
  });
}

/** An extension's own workflow, once its step is done. */
function runExtension(view, project, cx, ext) {
  const entry = entryOf(project);
  const dagName = ext.workflows?.[0];
  if (!dagName || entry.extRuns[ext.id]?.phase === "running") return;
  entry.extRuns[ext.id] = { phase: "running" };
  cx.notify();
  cx.spawn(async (cx) => {
    const dag = view.dag(project);
    try {
      const id = await dag.start(dagName);
      const run = await follow(cx, dag, dagName, id, RUN_POLL_MS, RUN_LIMIT_MS, null);
      entry.extRuns[ext.id] = { phase: runPhase(run) === "ok" ? "ok" : "failed" };
    } catch {
      entry.extRuns[ext.id] = { phase: "failed" };
    }
    cx.notify();
  });
}

// ---- "let the engine fix it" -------------------------------------------------------------

function startFix(view, project, cx, st, step, engine) {
  const fix = { phase: "running", runId: null, lines: [], stopping: false, stopped: false, copied: false, error: "", publish: null };
  st.fix[step.id] = fix;
  cx.notify();
  cx.spawn(async (cx) => {
    const dag = view.dag(project);
    const current = () => st.fix[step.id] === fix;
    try {
      fix.runId = await dag.start(DAGS.fix, fixParams(step, engine.id));
      cx.notify();
      const end = Date.now() + FIX_LIMIT_MS;
      let run = null;
      while (current() && Date.now() < end) {
        await cx.sleep(LOG_POLL_MS);
        try { run = await dag.run(DAGS.fix, fix.runId); } catch { run = null; }
        // The engine's lines come from the `fix` step's log while it runs.
        try { fix.lines = logLines(await dag.stepLog(DAGS.fix, fix.runId, "fix", 200)); fix.logLocked = false; } catch (error) {
          // Managed access gives no step-log capability (Biz policy): say so instead of waiting for lines.
          if (error?.status === 403) fix.logLocked = true;
        }
        cx.notify();
        if (run && finished(run.status)) break;
      }
      if (!current()) return;
      const ok = run && runPhase(run) === "ok";
      if (ok) fix.output = fixReport(await dag.outputs(DAGS.fix, fix.runId).catch(() => ({})));
      fix.phase = ok ? "ok" : "failed";
      if (!ok) fix.error = run?.error ? errorText({ message: run.error }) : "";
    } catch (error) {
      if (current()) { fix.phase = "failed"; fix.error = errorText(error); }
    }
    cx.notify();
  });
}

function stopFix(view, project, cx, fix) {
  if (!fix.runId || fix.stopping) return;
  fix.stopping = true;
  cx.notify();
  cx.spawn(async (cx) => {
    try { await view.dag(project).stop(DAGS.fix, fix.runId); fix.stopped = true; } catch { /* keep polling */ }
    fix.stopping = false;
    cx.notify();
  });
}

function publishFix(view, project, cx, fix) {
  if (!fix.runId || fix.publish?.phase === "running") return;
  const publish = { phase: "running", result: null, error: "" };
  fix.publish = publish;
  cx.notify();
  cx.spawn(async (cx) => {
    const dag = view.dag(project);
    try {
      const id = await dag.start(DAGS.publish, { RUN: fix.runId });
      const run = await follow(cx, dag, DAGS.publish, id, RUN_POLL_MS, RUN_LIMIT_MS, null);
      if (runPhase(run) === "ok") {
        publish.result = publishResult(await dag.outputs(DAGS.publish, id).catch(() => ({})));
        publish.phase = "ok";
      } else {
        publish.phase = "failed";
        publish.error = run?.error ? errorText({ message: run.error }) : "";
      }
    } catch (error) {
      publish.phase = "failed";
      publish.error = errorText(error);
    }
    cx.notify();
  });
}

// ---- extension secrets -------------------------------------------------------------------

function saveSecrets(view, project, cx, st, ext) {
  const form = st.form[ext.id] ?? (st.form[ext.id] = {});
  if (form.busy) return;
  const typed = {};
  for (const secret of ext.secrets) typed[secret.name] = view.field(`${FORM_PREFIX}.${ext.id}.${secret.name}`, { masked: true }).value();
  const values = secretValues(ext.secrets, typed);
  if (!Object.keys(values).length) return;
  // Values leave the fields before the request, as in the panel; they are never shown back.
  for (const secret of ext.secrets) view.field(`${FORM_PREFIX}.${ext.id}.${secret.name}`, { masked: true }).set_value("");
  form.busy = true;
  form.message = "";
  cx.notify();
  cx.spawn(async (cx) => {
    const answer = await view.api(project, "POST", `/api/extensions/${encodeURIComponent(ext.id)}/secrets`, { body: { values } });
    const outcome = secretsOutcome(answer);
    form.message = outcome.key;
    form.failed = outcome.failed;
    form.open = outcome.key !== "ready" && outcome.key !== "saved";
    form.busy = false;
    if (answer.status >= 200 && answer.status < 300) {
      entryOf(project).until = 0;
      refresh(view, project, cx, 0).catch(() => null);
      runKind(view, project, cx, "check");
    }
    cx.notify();
  });
}

// ---- drawing -----------------------------------------------------------------------------

const TONE = { done: "success", pending: "warning", failed: "danger", never: "neutral", checking: "info", loading: "neutral" };

function stateIcon(t, state) {
  if (state === "done") return icon("circle-check", 18, t.done);
  if (state === "failed") return icon("circle-x", 18, t.blocked);
  if (state === "checking") return div().size(18).flex_none().flex().items_center().justify_center().child(dot(t.ansi4, 10, true));
  return icon("circle", 18, state === "pending" ? t.working : t.dim);
}

const text = (t, value, color, size = 13) => div().text_size(size).text_color(color ?? t.muted).child(value);

function whenLabel(view, iso) {
  const ago = elapsed(iso);
  return ago ? view.t(ago.key, { count: ago.count }) : "";
}

function savedLabel(view, iso) {
  const clock = clockLabel(iso);
  if (!clock) return "";
  return `${clock.when ? view.t(`when.${clock.when}`) : clock.date}, ${clock.time}`;
}

export default {
  id: "setup",
  icon: "sliders",
  label: "setup",
  strings: "setup",
  access: (view, project) => view.allows(project, "page:panel:setup"),

  /** Steps still to do (for the sidebar badge); null until the first read. */
  count(_view, project) {
    const entry = cache.get(project.id);
    if (!entry?.loaded) return null;
    const { pending } = modelOf(entry);
    return pending > 0 ? pending : null;
  },

  /** Keeps the badge fresh with the page closed: reads the last runs every 30 s. */
  async background(view, project, cx) {
    if (project.state !== "running" || !this.access(view, project)) return;
    await refresh(view, project, cx, BACKGROUND_MS);
  },

  async load(view, project, _state, cx) {
    const entry = entryOf(project);
    const active = runPhase(entry.checkRun) === "running" || runPhase(entry.snapshotRun) === "running";
    await refresh(view, project, cx, active ? BUSY_MS : IDLE_MS);
  },

  render(view, t, project, ctx) {
    const entry = entryOf(project);
    const st = ctx.state;
    st.fix ??= {};
    st.form ??= {};
    const model = modelOf(entry);
    const online = ctx.online;
    const checking = entry.starting.check || runPhase(entry.checkRun) === "running";
    const allDone = model.total > 0 && model.done === model.total;
    const showSteps = !allDone || st.expanded;
    const py = ctx.compact ? 8 : 12;

    // A button gated by a capability; offline (stack stopped) it is just disabled.
    const act = (id, options, capability) => online
      ? view.gated(t, id, options, ctx.can(capability), capability)
      : button(t, id, { ...options, onClick: undefined, disabled: true });
    const verifyButton = (id, label, variant, size) => checking
      ? button(t, id, { label: view.t("setup.verifying"), variant: "secondary", size, disabled: true })
      : act(id, { label, variant, size, onClick: (_e, cx) => runKind(view, project, cx, "check") }, `workflow:${DAGS.check}:run`);
    const hostButton = (id, options) => ctx.shell
      ? button(t, id, options)
      : view.gated(t, id, options, false, "framework:shell");

    const check = entry.check;
    const engineName = (engine) => (check?.engines ?? []).filter((x) => x.label === engine.label).length > 1
      ? view.t(`setup.engines.chip_${engine.kind}`, { label: engine.label }) : engine.label;
    const checkError = entry.checkRun && runPhase(entry.checkRun) === "failed"
      ? (entry.checkRun.error ? view.t("setup.runFailed", { error: String(entry.checkRun.error).slice(0, 240) }) : view.t("setup.runFailedPlain")) : "";

    // ---- the fix block under a failed step -------------------------------------------------
    const fixBlock = (step, title, detail, checkData, checkError_) => {
      const engine = fixEngine(project.engine, check?.engines);
      if (!engine || !online || !ctx.can(`workflow:${DAGS.fix}:run`)) return null;
      const fix = st.fix[step.id];
      const failed = step.state === "failed";
      const name = engine.label;
      const start = (_e, cx) => {
        st.fix[step.id] = undefined;
        startFix(view, project, cx, st, { id: step.id, title, detail, check: checkText(checkData, checkError_) }, engine);
      };
      const frame = () => v_flex().gap(8).p(12).rounded(8).bg(t.raised).border_1().border_color(t.border);
      if (!fix) {
        return failed ? frame()
          .child(text(t, view.t("setup.fix.lead", { engine: name }), t.muted, 12))
          .child(h_flex().child(button(t, `fix-start-${step.id}`, { label: view.t("setup.fix.start", { engine: name }), variant: "violet", size: "sm", onClick: start }))) : null;
      }
      if (fix.phase === "running") {
        const shown = fix.lines.slice(-12);
        return frame()
          .child(h_flex().gap(8).items_center().child(dot(t.accent, 8, true))
            .child(div().flex_1().min_w(0).text_size(12).font_medium().text_color(t.foreground).child(view.t("setup.fix.running", { engine: name })))
            .child(button(t, `fix-stop-${step.id}`, { label: view.t(fix.stopping ? "setup.fix.cancelling" : "setup.fix.cancel"), size: "xs", variant: "secondary",
              disabled: fix.stopping || !fix.runId, onClick: (_e, cx) => stopFix(view, project, cx, fix) })))
          .child(v_flex().gap(2).p(8).rounded(6).bg(t.surface).border_1().border_color(t.border)
            .children(shown.length ? shown.map((line) => mono(div()).text_size(11).text_color(t.muted).child(`› ${line}`))
              : [mono(div()).text_size(11).text_color(t.dim).child(view.t(fix.logLocked ? "setup.fix.logLocked" : "setup.fix.waiting"))]));
      }
      const report = fix.phase === "ok" ? fix.output?.report ?? null : null;
      const again = (id) => button(t, id, { label: view.t("setup.fix.again", { engine: name }), size: "xs", variant: "secondary", onClick: start });
      if (!report) {
        const message = fix.phase === "failed" && !fix.stopped && fix.error ? fix.error
          : view.t(fix.stopped ? "setup.fix.failedCancelled" : "setup.fix.failedNoReport", { engine: name });
        return frame().child(text(t, message, t.blocked, 12)).child(h_flex().child(again(`fix-again-${step.id}`)));
      }
      const out = fix.output;
      const publish = fix.publish;
      const published = publish?.phase === "ok" && publish.result?.kind === "published" ? publish.result : null;
      const publishFailed = publish?.phase === "ok" && publish.result?.kind === "failed" ? publish.result : null;
      const openUrl = safeUrl(publishFailed?.url ?? out.url);
      const showOpen = !!openUrl && (!out.publishable || !!publishFailed || publish?.phase === "failed");
      const body = String(report.body).split("\n");
      return frame()
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(view.t("setup.fix.done", { engine: name })))
        .child(text(t, view.t("setup.fix.doneHelp", { engine: name }), t.muted, 12))
        .child(v_flex().id(`fix-report-${step.id}`).gap(2).p(10).max_h(220).rounded(6).bg(t.surface).border_1().border_color(t.border).overflow_y_scrollbar()
          .child(mono(div()).text_size(11).font_semibold().text_color(t.foreground).child(`# ${report.title}`))
          .children(body.map((line) => mono(div()).text_size(11).text_color(t.muted).child(line === "" ? " " : line))))
        .child(h_flex().gap(8).flex_wrap().items_center()
          .when(out.publishable && !published && ctx.can(`workflow:${DAGS.publish}:run`), (el) => el.child(button(t, `fix-publish-${step.id}`, {
            label: view.t(publish?.phase === "running" ? "setup.fix.publishing" : "setup.fix.publish"), variant: "violet", size: "xs",
            disabled: publish?.phase === "running", onClick: (_e, cx) => publishFix(view, project, cx, fix) })))
          .when(showOpen, (el) => el.child(button(t, `fix-open-${step.id}`, { label: view.t("setup.fix.open"), variant: "secondary", size: "xs", onClick: () => view.openUrl(openUrl) })))
          .child(button(t, `fix-copy-${step.id}`, { label: view.t(fix.copied ? "setup.fix.copied" : "setup.fix.copy"), variant: "secondary", size: "xs",
            onClick: (_e, cx) => { view.copy(reportText(report)).then((ok) => { fix.copied = ok; cx.notify(); }); } }))
          .child(again(`fix-again-${step.id}`)))
        .when(!out.publishable && !!out.reason, (el) => el.child(text(t, view.t(`setup.fix.reason_${out.reason}`), t.muted, 12)))
        .when(out.truncated && showOpen, (el) => el.child(text(t, view.t("setup.fix.truncated"), t.muted, 12)))
        .when(!!published, (el) => el.child(h_flex().gap(8).items_center().flex_wrap().child(text(t, view.t("setup.fix.published"), t.foreground, 12))
          .child(button(t, `fix-published-${step.id}`, { label: published.url, variant: "ghost", size: "xs", onClick: () => view.openUrl(safeUrl(published.url)) }))))
        .when(!!publishFailed, (el) => el.child(text(t, view.t("setup.fix.publishFailed", { message: publishFailed.message }), t.blocked, 12)))
        .when(publish?.phase === "failed", (el) => el.child(text(t, publish.error || view.t("setup.fix.publishFailed", { message: "" }), t.blocked, 12)));
    };

    // ---- a step row ------------------------------------------------------------------------
    const row = (step, title, body, side, last) => h_flex().id(`setup-step-${step.id}`).gap(12).px(16).py(py).items_start()
      .when(!last, (el) => el.border_b(1).border_color(t.border))
      .child(div().pt(1).child(stateIcon(t, step.state)))
      .child(v_flex().flex_1().min_w(0).gap(6)
        .child(h_flex().gap(8).items_center().flex_wrap()
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child(title))
          .child(badge(t, view.t(`setup.state.${step.state}`), TONE[step.state], step.state === "checking")))
        .children(body.filter(Boolean)))
      .child(h_flex().gap(8).flex_none().items_center().children(side.filter(Boolean)));

    const stepModels = {};
    for (const step of model.steps) stepModels[step.id] = step;
    const rows = {};

    // Engines
    {
      const step = stepModels.engines;
      const bad = (check?.engines ?? []).filter((engine) => !engine.ok);
      const body = [];
      if (checkError) body.push(text(t, checkError, t.blocked));
      else if (!check) body.push(text(t, view.t(step.state === "loading" ? "setup.loading" : "setup.engines.never")));
      else if (check.engines.length === 0) body.push(text(t, view.t("setup.engines.none")));
      else {
        body.push(h_flex().gap(6).flex_wrap().children(check.engines.map((engine) => badge(t, engineName(engine), engine.ok ? "success" : "danger"))));
        if (bad.length) {
          body.push(text(t, bad.map((engine) => view.t(`setup.engines.err_${engine.kind}`, { label: engine.label })).join(" "), t.blocked));
          for (const engine of bad) {
            const argv = hintArgv(engine.fixHint);
            if (!argv) continue;
            body.push(h_flex().gap(8).items_center().flex_wrap()
              .child(mono(div()).text_size(12).text_color(t.foreground).px(8).py(3).rounded(6).bg(t.raised).child(engine.fixHint))
              .child(hostButton(`engine-login-${engine.id}`, { label: view.t("setup.engines.login"), icon: "terminal", variant: "secondary", size: "xs",
                onClick: (_e, cx) => view.shellTab(cx, project, view.t("fixEngine"), argv) })));
          }
        }
      }
      const detail = checkError || bad.map((engine) => view.t(`setup.engines.err_${engine.kind}`, { label: engine.label })).join(" ");
      body.push(fixBlock(step, view.t("setup.engines.title"), detail, check?.engines, entry.checkRun?.error));
      rows.engines = row(step, view.t("setup.engines.title"), body, [
        entry.checkRun?.finishedAt && step.state !== "checking" ? mono(div()).text_size(11).text_color(t.muted).child(whenLabel(view, entry.checkRun.finishedAt)) : null,
        step.state === "failed" ? button(t, "setup-logs-engines", { label: view.t("logs"), variant: "ghost", size: "xs", onClick: (_e, cx) => view.navigate(cx, project, "logs") }) : null,
        verifyButton("setup-verify-engines", view.t(step.state === "failed" ? "retry" : "setup.verify"), step.state === "failed" ? "solid" : "secondary", "sm"),
      ], true);
    }

    // Bots applied
    {
      const step = stepModels.bots;
      let detail;
      if (check?.bots?.error) detail = view.t("setup.bots.invalid", { error: String(check.bots.error).slice(0, 240) });
      else if (check) detail = check.bots.ok ? view.t("setup.bots.ok", { count: check.bots.count }) : view.t("setup.bots.changes", { count: check.bots.pending });
      else detail = view.t(step.state === "loading" ? "setup.loading" : "setup.bots.never");
      const pending = step.state === "pending";
      rows.bots = row(step, view.t("setup.bots.title"), [text(t, detail)], [
        button(t, "setup-bots-link", { label: view.t(pending ? "setup.bots.review" : "setup.bots.view"), icon: "arrow-right", variant: pending ? "violet" : "secondary", size: "sm",
          onClick: (_e, cx) => view.navigate(cx, project, "bots") }),
      ], false);
    }

    // Bots connected to workflows
    {
      const step = stepModels.dagu;
      const body = [];
      if (checkError) body.push(text(t, checkError, t.blocked));
      else if (!check) body.push(text(t, view.t(step.state === "loading" ? "setup.loading" : "setup.dagu.never")));
      else if (!check.dagu.ok) body.push(text(t, view.t("setup.dagu.down"), t.blocked));
      else {
        const n = check.dagu.botsConnected;
        const count = check.bots.count;
        body.push(text(t, n === 0 ? view.t("setup.dagu.none") : n >= count ? view.t("setup.dagu.all", { count: n }) : view.t("setup.dagu.some", { connected: n, count })));
      }
      body.push(fixBlock(step, view.t("setup.dagu.title"), checkError || view.t("setup.dagu.down"), check?.dagu, entry.checkRun?.error));
      rows.dagu = row(step, view.t("setup.dagu.title"), body, [
        verifyButton("setup-verify-dagu", view.t("setup.verify"), step.state === "failed" ? "solid" : "secondary", "sm"),
      ], false);
    }

    // Saved in git
    {
      const step = stepModels.git;
      const finishedAt = entry.snapshotRun?.finishedAt;
      const result = entry.snapshotResult;
      const body = [];
      if (step.state === "failed") body.push(text(t, entry.snapshotRun?.error || view.t("setup.git.failed"), t.blocked));
      else if (step.state === "never") body.push(text(t, view.t("setup.git.never")));
      else if (step.state === "loading") body.push(text(t, view.t("setup.loading")));
      else {
        const parts = [finishedAt ? view.t("setup.git.last", { when: savedLabel(view, finishedAt) }) : view.t("setup.git.saving")];
        if (result) parts.push(result.sha ? view.t("setup.git.committed", { sha: result.sha }) : view.t("setup.git.noChanges"));
        body.push(text(t, parts.join(" · ")));
      }
      body.push(fixBlock(step, view.t("setup.git.title"), entry.snapshotRun?.error ?? "", { dag: DAGS.snapshot, run: entry.snapshotRun ?? null }, entry.snapshotRun?.error));
      const saving = step.state === "checking";
      rows.git = row(step, view.t("setup.git.title"), body, [
        button(t, "setup-logs-git", { label: view.t("logs"), variant: "ghost", size: "xs", onClick: (_e, cx) => view.navigate(cx, project, "logs") }),
        saving ? button(t, "setup-save", { label: view.t("setup.git.saving"), size: "sm", disabled: true })
          : act("setup-save", { label: view.t("setup.git.save"), icon: "save", variant: step.state === "failed" ? "solid" : "secondary", size: "sm",
            onClick: (_e, cx) => runKind(view, project, cx, "snapshot") }, `workflow:${DAGS.snapshot}:run`),
      ], true);
    }

    // Extension steps
    const extRows = model.steps.filter((step) => step.ext).map((step, index, all) => {
      const ext = step.ext;
      const title = localized(view.lang, ext.setup.title, ext.setup.title_i18n);
      const description = ext.setup.description ? localized(view.lang, ext.setup.description, ext.setup.description_i18n) : "";
      const form = st.form[ext.id] ?? (st.form[ext.id] = {});
      const canConfigure = ctx.can(`action:extension:${ext.id}:configure`);
      const missing = missingSecret(ext);
      const open = form.open ?? missing;
      const body = [];
      if (description) body.push(text(t, description));
      if (step.state === "failed") body.push(text(t, view.t("setup.extension.failed"), t.blocked));
      if (form.message) body.push(text(t, view.t(`setup.ext.${form.message}`), form.failed ? t.blocked : t.muted));
      if (step.state !== "done" && canConfigure && ext.secrets.length > 0) {
        if (!open) {
          body.push(h_flex().child(button(t, `ext-change-${ext.id}`, { label: view.t("setup.ext.change"), variant: "ghost", size: "xs",
            onClick: (_e, cx) => { form.open = true; form.message = ""; cx.notify(); } })));
        } else {
          const links = [...new Set(ext.secrets.map((secret) => safeUrl(secret.url)).filter(Boolean))];
          const numbered = (n, label, extra) => h_flex().gap(10).items_center().flex_wrap()
            .child(mono(div()).size(20).flex_none().flex().items_center().justify_center().rounded_full().bg(t.selected).text_size(11).font_semibold().text_color(t.ansi5).child(String(n)))
            .child(div().text_size(13).font_medium().text_color(t.foreground).child(label))
            .when(Boolean(extra), (el) => el.child(extra));
          let n = 0;
          const form_ = v_flex().gap(10).pt(4);
          for (const url of links) {
            form_.child(numbered(n += 1, view.t("setup.ext.stepOpen", { host: hostOf(url) }),
              button(t, `ext-open-${ext.id}`, { label: view.t("setup.ext.openKeys", { host: hostOf(url) }), variant: "secondary", size: "xs", onClick: () => view.openUrl(url) })));
          }
          form_.child(numbered(n += 1, view.t("setup.ext.stepFill")));
          for (const secret of ext.secrets) {
            const desc = secret.description ? localized(view.lang, secret.description, secret.description_i18n) : "";
            const field = view.field(`${FORM_PREFIX}.${ext.id}.${secret.name}`, { masked: true, placeholder: secret.set ? view.t("setup.ext.keep") : "" });
            form_.child(v_flex().gap(4).min_w(0)
              .child(h_flex().gap(6).items_center().child(mono(div()).text_size(11).font_medium().text_color(t.foreground).child(secret.name))
                .when(!secret.required, (el) => el.child(text(t, `· ${view.t("setup.ext.optional")}`, t.muted, 11))))
              .when(Boolean(desc), (el) => el.child(text(t, desc, t.muted, 11)))
              .child(inputBox(t, field)));
          }
          form_.child(text(t, view.t("setup.ext.private"), t.muted, 11));
          form_.child(h_flex().gap(8).items_center()
            .child(act(`ext-save-${ext.id}`, { label: view.t(form.busy ? "setup.ext.saving" : "setup.ext.save"), variant: "violet", size: "sm", disabled: !!form.busy,
              onClick: (_e, cx) => saveSecrets(view, project, cx, st, ext) }, `action:extension:${ext.id}:configure`))
            .when(!missing, (el) => el.child(button(t, `ext-cancel-${ext.id}`, { label: view.t("cancel"), variant: "ghost", size: "sm", disabled: !!form.busy,
              onClick: (_e, cx) => { form.open = false; view.dropFields(`${FORM_PREFIX}.${ext.id}`); cx.notify(); } }))));
          body.push(form_);
        }
      }
      body.push(fixBlock(step, title, view.t("setup.extension.failed"), check?.extensions?.find((item) => item.id === ext.id) ?? null, undefined));
      const run = entry.extRuns[ext.id];
      const dagName = step.state === "done" ? ext.workflows?.[0] : undefined;
      return row(step, title, body, [
        dagName && run?.phase && run.phase !== "running" ? badge(t, view.t(run.phase === "ok" ? "setup.state.done" : "setup.state.failed"), run.phase === "ok" ? "success" : "danger") : null,
        dagName ? act(`ext-run-${ext.id}`, { label: view.t(run?.phase === "running" ? "setup.extension.running" : "setup.extension.run"), icon: "play", size: "sm",
          disabled: run?.phase === "running", onClick: (_e, cx) => runExtension(view, project, cx, ext) }, `workflow:${dagName}:run`) : null,
      ], index === all.length - 1);
    });

    // ---- the page -----------------------------------------------------------------------------
    const root = v_flex().gap(14);
    const progressLabel = view.t("setup.progress", { done: model.done, total: model.total });
    const checkedAt = check?.checkedAt ?? entry.checkRun?.finishedAt;
    root.child(pageHeader(t, {
      eyebrow: `${view.t("environment")} · ${project.name}`,
      title: view.t("setup"),
      subtitle: view.t(Object.values(st.fix).some((fix) => fix?.phase === "running") ? "setup.subtitleFix" : "setup.subtitle"),
      actions: [
        checking ? badge(t, view.t("setup.verifying"), "info", true) : null,
        ...(model.noData || allDone ? [] : [verifyButton("setup-verify-all", view.t("setup.verifyAll"), "solid", "sm")]),
      ].filter(Boolean),
    }));

    if (entry.loaded && !model.noData && !allDone) {
      root.child(h_flex().gap(12).items_center()
        .child(h_flex().h(6).flex_1().min_w(60).rounded_full().bg(t.raised).overflow_hidden()
          .child(div().h(6).flex_basis(0).flex_grow(model.done).bg(t.accent))
          .child(div().h(6).flex_basis(0).flex_grow(Math.max(0, model.total - model.done))))
        .child(text(t, progressLabel, t.muted, 13))
        .when(Boolean(checkedAt) && !checking, (el) => el.child(mono(div()).text_size(11).text_color(t.dim).child(view.t("setup.checkedAgo", { when: whenLabel(view, checkedAt) })))));
    }

    if (model.noData) {
      root.child(card(t, "setup-first").px(20).py(16).child(h_flex().gap(16).items_center()
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child(view.t("setup.firstTitle")))
          .child(text(t, view.t("setup.firstBody"))))
        .child(verifyButton("setup-first-verify", view.t("setup.verifyAll"), "violet", "md"))));
    } else if (allDone) {
      const chatBot = (ctx.bots ?? []).find((bot) => bot.id || bot.name);
      root.child(card(t, "setup-ready").px(20).py(16).child(h_flex().gap(16).items_center()
        .child(h_flex().size(40).flex_none().items_center().justify_center().rounded_full().bg(`${t.done}1F`).child(icon("circle-check", 22, t.done)))
        .child(v_flex().flex_1().min_w(0).gap(4)
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child(view.t("setup.readyTitle")))
          .child(text(t, view.t("setup.readyBody", { count: model.total })))
          .child(text(t, view.t("setup.readyFolded"), t.dim, 12)))
        .child(h_flex().gap(8).flex_none().items_center()
          .when(Boolean(chatBot), (el) => el.child(button(t, "setup-chat", { label: view.t("setup.chatWith", { bot: chatBot.name ?? chatBot.id }), icon: "message", variant: "secondary", size: "md",
            onClick: (_e, cx) => view.openBotChat(cx, project, chatBot) })))
          .child(button(t, "setup-home", { label: view.t("setup.goHome"), variant: "violet", size: "md", onClick: (_e, cx) => view.navigate(cx, project, "home") })))));
      root.child(h_flex().child(button(t, "setup-toggle", { label: view.t(st.expanded ? "setup.hideSteps" : "setup.showSteps"), variant: "ghost", size: "xs",
        onClick: (_e, cx) => { st.expanded = !st.expanded; cx.notify(); } })));
    }

    if (showSteps) {
      const group = (id, rowsOf) => rowsOf.length ? v_flex().gap(6)
        .child(h_flex().gap(8).items_baseline().px(4).child(eyebrow(t, view.t(`setup.group.${id}`)))
          .child(mono(div()).text_size(11).text_color(t.dim).child(view.t("setup.groupCount", { count: rowsOf.length }))))
        .child(card(t, `setup-group-${id}`).overflow_hidden().children(rowsOf)) : null;
      // Rows that end a card draw no bottom rule.
      root.child(group("engines", [rows.engines]));
      root.child(group("project", [rows.bots, rows.dagu, rows.git]));
      if (extRows.length) root.child(group("extensions", extRows));
    }

    const link = (id, title, body, label, target) => card(t, id).px(16).py(py).child(h_flex().gap(16).items_center()
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(title))
        .child(text(t, body, t.muted, 12)))
      .child(button(t, `${id}-open`, { label, icon: "arrow-right", variant: "secondary", size: "sm", onClick: (_e, cx) => view.navigate(cx, project, target) })));
    root.child(link("setup-connectors", view.t("setup.connectors.title"), view.t("setup.connectors.body"), view.t("setup.connectors.open"), "connectors"));
    root.child(link("setup-mcp", view.t("setup.mcp.title"), view.t("setup.mcp.body"), view.t("setup.mcp.open"), "mcp"));
    return root;
  },
};
