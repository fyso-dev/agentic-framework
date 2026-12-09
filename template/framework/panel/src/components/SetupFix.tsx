// "Que lo arregle <engine>" under a failed Setup step (D109): runs fyso-setup-fix, shows the
// engine's lines while it runs, stops it on request, then shows the redacted report. Publishing
// (fyso-setup-fix-publish) happens only when the person clicks.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DAGS } from "../api/types";
import { useCapability } from "../lib/access";
import { fixEngine, fixParams, logLines, type FixEngine, type FixReport, type FixStep, type PublishResult } from "../lib/setupFix";
import { useDaguAction } from "../lib/useDaguAction";
import { useStore } from "../store";
import { ActionError } from "./Action";
import { Spinner } from "./Icons";
import { External } from "./ui";

const LOG_POLL_MS = 1500;

/** Mounted for every step, so a run or report survives the step's re-check; offered only while `failed`. */
export function SetupFix({ step, failed }: { step: FixStep; failed: boolean }) {
  const { t } = useTranslation();
  const { backend, project, checkData } = useStore();
  const engine = fixEngine(project.data, checkData?.engines);
  const fix = useDaguAction<FixReport>(backend, DAGS.setupFix, "report");
  const publish = useDaguAction<PublishResult>(backend, DAGS.setupFixPublish, "result");
  const canRun = useCapability(`workflow:${DAGS.setupFix}:run`);
  const canPublish = useCapability(`workflow:${DAGS.setupFixPublish}:run`);
  const [lines, setLines] = useState<string[]>([]);
  const [stopping, setStopping] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [copied, setCopied] = useState(false);
  const runId = fix.run?.id;
  const running = fix.phase === "running";

  // The engine's lines, read from the `fix` step's log while it runs.
  useEffect(() => {
    if (!running || !runId) return;
    let alive = true;
    const read = async () => {
      try {
        const content = await backend.stepLog(DAGS.setupFix, runId, "fix", 200);
        if (alive) setLines(logLines(content));
      } catch {
        /* the log may not exist yet: try again */
      }
    };
    void read();
    const id = setInterval(() => void read(), LOG_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [backend, running, runId]);

  if (!engine || !canRun) return null;
  const name = engine.label;
  const start = () => {
    setLines([]);
    setStopped(false);
    setStopping(false);
    publish.reset();
    void fix.start(fixParams(step, engine.id as FixEngine));
  };
  const stop = async () => {
    if (!runId) return;
    setStopping(true);
    try {
      await backend.stop(DAGS.setupFix, runId);
      setStopped(true);
    } finally {
      setStopping(false);
    }
  };

  if (fix.phase === "never" || fix.phase === "loading")
    return !failed ? null : (
      <div className="fix">
        <p className="mute">{t("setup.fix.lead", { engine: name })}</p>
        <button type="button" className="btn btn-sm btn-pri" onClick={start}>{t("setup.fix.start", { engine: name })}</button>
      </div>
    );

  if (running)
    return (
      <div className="fix">
        <p className="fix-head" role="status"><Spinner size={14} /> {t("setup.fix.running", { engine: name })}</p>
        <pre className="fix-log" aria-live="polite">{lines.length ? lines.join("\n") : t("setup.fix.waiting")}</pre>
        <button type="button" className="btn btn-sm btn-soft" onClick={() => void stop()} disabled={stopping || !runId}>
          {stopping ? t("setup.fix.cancelling") : t("setup.fix.cancel")}
        </button>
      </div>
    );

  const report = fix.phase === "ok" || fix.phase === "idle" ? fix.output?.report ?? null : null;
  if (!report)
    return (
      <div className="fix">
        {fix.phase === "failed" && !stopped ? <ActionError action={fix} /> : (
          <p role="alert" className="step-error">
            {stopped ? t("setup.fix.failedCancelled", { engine: name }) : t("setup.fix.failedNoReport", { engine: name })}
          </p>
        )}
        <button type="button" className="btn btn-sm btn-soft" onClick={start}>{t("setup.fix.again", { engine: name })}</button>
      </div>
    );

  const out = fix.output!;
  const text = `# ${report.title}\n\n${report.body}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      /* clipboard blocked (http on a non-localhost host): the report stays selectable */
    }
  };
  const published = publish.phase === "ok" && publish.output?.kind === "published" ? publish.output : null;
  const publishFailed = publish.phase === "ok" && publish.output?.kind === "failed" ? publish.output : null;
  const openUrl = publishFailed?.url ?? out.url;
  const showOpen = !!openUrl && (!out.publishable || !!publishFailed || publish.phase === "failed");
  return (
    <div className="fix">
      <h4>{t("setup.fix.done", { engine: name })}</h4>
      <p className="mute">{t("setup.fix.doneHelp")}</p>
      <pre className="fix-report">{text}</pre>
      <div className="fix-actions">
        {out.publishable && canPublish && !published && (
          <button type="button" className="btn btn-sm btn-pri" disabled={publish.phase === "running"} onClick={() => runId && void publish.start({ RUN: runId })}>
            {publish.phase === "running" ? t("setup.fix.publishing") : t("setup.fix.publish")}
          </button>
        )}
        {showOpen && <External href={openUrl!} className="btn btn-sm btn-soft">{t("setup.fix.open")} </External>}
        <button type="button" className="btn btn-sm btn-soft" onClick={() => void copy()} aria-live="polite">
          {copied ? t("setup.fix.copied") : t("setup.fix.copy")}
        </button>
        <button type="button" className="btn btn-sm btn-soft" onClick={start}>{t("setup.fix.again", { engine: name })}</button>
      </div>
      {!out.publishable && out.reason && <p className="mute">{t(`setup.fix.reason_${out.reason}`)}</p>}
      {out.truncated && showOpen && <p className="mute">{t("setup.fix.truncated")}</p>}
      {published && <p role="status">{t("setup.fix.published")} <External href={published.url}>{published.url} </External></p>}
      {publishFailed && <p role="alert" className="step-error">{t("setup.fix.publishFailed", { message: publishFailed.message })}</p>}
      <ActionError action={publish} />
    </div>
  );
}
