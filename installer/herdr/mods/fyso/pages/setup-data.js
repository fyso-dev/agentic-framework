// Pure logic of the Puesta a punto screen: step states, the "let the engine fix it" parameters and
// the extension secrets form. Mirrors the panel (store.tsx, lib/setupFix.ts, ExtensionSetup.tsx).
// No herdr or gpui imports, so node tests load it directly.

export const DAGS = {
  check: "fyso-setup-check",
  snapshot: "fyso-snapshot",
  fix: "fyso-setup-fix",
  publish: "fyso-setup-fix-publish",
};

/** Engines with a headless CLI the fix can run. */
export const FIX_ENGINES = ["claude", "codex", "pi"];

/** The only login commands a terminal may run from a failed engine (the allow-list main.js uses for fixEngine). */
export const FIX_HINTS = ["claude /login", "codex login --device-auth", "pi auth login openai-codex", "mise run engine:pi"];

const MAX_CHECK = 8000;
const RUNNING = ["running", "queued", "waiting"];

/** Outputs are JSON strings; plain strings stay as they are. */
export function parseOutput(value) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return value; }
}

/** The phase of an action from its last Dagu run: never | running | failed | ok. */
export function runPhase(run) {
  if (!run) return "never";
  const status = String(run.status ?? "").toLowerCase();
  if (RUNNING.includes(status)) return "running";
  if (["succeeded", "partially_succeeded"].includes(status)) return "ok";
  if (["failed", "aborted", "rejected", "cancelled", "canceled"].includes(status)) return "failed";
  return "never";
}

/** A valid `fyso-setup-check` output (`check`), or undefined. */
export function checkOf(outputs) {
  const value = parseOutput(outputs?.check);
  return value && typeof value === "object" && Array.isArray(value.engines) ? value : undefined;
}

/**
 * The steps in panel order with their state:
 * loading | never | checking | done | pending | failed. `input`: `{loaded, checkPhase, check,
 * snapshotPhase, extensions}`; `extensions` are the installed ones (`GET /config/extensions.json`).
 */
export function deriveSteps({ loaded = true, checkPhase = "never", check, snapshotPhase = "never", extensions = [] }) {
  const fromCheck = (ok) => {
    if (!loaded) return "loading";
    if (checkPhase === "running") return "checking";
    if (checkPhase === "failed" && !check) return "failed";
    if (!check) return "never";
    return ok(check);
  };
  const steps = [
    { id: "engines", group: "engines", state: checkPhase === "failed" ? "failed"
      : fromCheck((c) => (c.engines.length > 0 && c.engines.every((e) => e.ok) ? "done" : "failed")) },
    { id: "bots", group: "project", state: fromCheck((c) => (c.bots?.ok ? "done" : "pending")) },
    { id: "dagu", group: "project", state: fromCheck((c) => (c.dagu?.ok ? "done" : "failed")) },
    { id: "git", group: "project", state: !loaded ? "loading" : snapshotPhase === "running" ? "checking"
      : snapshotPhase === "failed" ? "failed" : snapshotPhase === "never" ? "never" : "done" },
  ];
  for (const ext of extensions.filter((item) => item?.setup)) {
    steps.push({ id: `ext:${ext.id}`, group: "extensions", ext, state: !loaded ? "loading" : checkPhase === "running" ? "checking"
      : !check ? "never" : check.extensions?.find((e) => e.id === ext.id)?.state ?? "never" });
  }
  const done = steps.filter((step) => step.state === "done").length;
  return {
    steps, done, total: steps.length, pending: steps.length - done,
    anyFailed: steps.some((step) => step.state === "failed"),
    noData: loaded && checkPhase === "never" && snapshotPhase === "never",
  };
}

/** The project's engine when the last check says it is signed in, else null (no fix offered). */
export function fixEngine(engineId, engines) {
  if (!engineId || !FIX_ENGINES.includes(engineId)) return null;
  return (engines ?? []).find((engine) => engine.id === engineId && engine.ok) ?? null;
}

/** argv for a login hint, only from the allow-list; mise commands run as they are, the rest under the project's mise. */
export function hintArgv(hint) {
  if (!FIX_HINTS.includes(hint)) return null;
  const argv = hint.split(" ");
  return argv[0] === "mise" ? argv : ["mise", "exec", "--", ...argv];
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Base64 of the UTF-8 bytes of `text` (no TextEncoder or btoa in the mod runtime). */
export function base64Utf8(text) {
  const bytes = [];
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (code < 0x80) bytes.push(code);
    else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else bytes.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    out += B64[a >> 2] + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]
      + (b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]) + (c === undefined ? "=" : B64[c & 63]);
  }
  return out;
}

/** Parameters of fyso-setup-fix for one failed step: `step` = {id, title, detail, check}. */
export function fixParams(step, engine) {
  const check = step.check.length > MAX_CHECK ? `${step.check.slice(0, MAX_CHECK)}…` : step.check;
  return { STEP: step.id, ENGINE: engine, CONTEXT_B64: base64Utf8(JSON.stringify({ title: step.title, detail: step.detail, check })) };
}

/** What a fix run is told about the last verification and the action's own error. */
export function checkText(data, error) {
  return JSON.stringify({ check: data ?? null, ...(error ? { error } : {}) }, null, 2);
}

/** The lines of a step log to show: no empty lines, at most `max`, the last ones. */
export function logLines(content, max = 200) {
  return String(content ?? "").split(/\r?\n/).filter((line) => line.trim() !== "").slice(-max);
}

/** The `report` output of fyso-setup-fix, normalized; `report` null when the agent wrote none. */
export function fixReport(outputs) {
  const value = parseOutput(outputs?.report);
  if (!value || typeof value !== "object") return { report: null };
  const report = value.report && typeof value.report.title === "string" && typeof value.report.body === "string" ? value.report : null;
  return { report, url: typeof value.url === "string" ? value.url : undefined, truncated: value.truncated === true,
    publishable: value.publishable === true, reason: typeof value.reason === "string" ? value.reason : null };
}

/** The `result` output of fyso-setup-fix-publish: published | failed | undefined. */
export function publishResult(outputs) {
  const value = parseOutput(outputs?.result);
  if (value?.kind === "published" && typeof value.url === "string") return { kind: "published", url: value.url };
  if (value?.kind === "failed") return { kind: "failed", message: String(value.message ?? ""), url: typeof value.url === "string" ? value.url : undefined };
  return undefined;
}

/** The text copied: the report as the panel copies it. */
export function reportText(report) {
  return `# ${report.title}\n\n${report.body}`;
}

/** The commit a `fyso-snapshot` result names, "none" when it had nothing to save, else null. */
export function snapshotResult(result) {
  const text = typeof parseOutput(result) === "string" ? parseOutput(result) : null;
  if (!text) return null;
  return text.startsWith("committed ") ? { sha: text.slice(10).trim() } : { sha: null };
}

// ---- extension secrets (ExtensionSetup.tsx) -----------------------------------------------

export const SECRET_ERRORS = ["invalidInput", "pendingSecrets", "busy", "saveFailed", "notFound", "unavailable"];

/** Placeholders shown in docs instead of a real value (panel lib/envBlock.ts). */
export const isExample = (value) => /\.\.\.|…|^<.*>$|^(x+|your[-_ ].*|changeme)$/i.test(value);

/** `{NAME: value}` for the fields the person filled: empty keeps the current value, examples are dropped. */
export function secretValues(secrets, typed) {
  const out = {};
  for (const secret of secrets) {
    const value = String(typed[secret.name] ?? "").trim();
    if (value && !isExample(value)) out[secret.name] = value;
  }
  return out;
}

/** The message key (`ext.setup.<key>` of the panel, `setup.ext.<key>` here) and whether it is a failure. */
export function secretsOutcome(answer) {
  const json = answer?.json ?? {};
  if (answer?.status === 0) return { key: "unavailable", failed: true };
  if (answer.status < 200 || answer.status >= 300) return { key: SECRET_ERRORS.includes(json.error) ? json.error : "saveFailed", failed: true };
  const key = json.missing?.length ? "stillMissing" : json.check === "failed" ? "checkFailed" : json.check === "ok" ? "ready" : "saved";
  return { key, failed: key === "checkFailed" || key === "stillMissing" };
}

/** Whether a required secret of the extension is still empty (the form opens by itself). */
export function missingSecret(ext) {
  return (ext.secrets ?? []).some((secret) => secret.required && !secret.set);
}

export function hostOf(url) {
  const match = /^https?:\/\/([^/?#]+)/i.exec(String(url ?? ""));
  return match ? match[1] : String(url ?? "");
}

/** Only HTTPS links leave the app. */
export function safeUrl(url) {
  return typeof url === "string" && /^https:\/\//i.test(url) ? url : null;
}

/** A valid extension list from `GET /config/extensions.json`. */
export function extensionList(json) {
  return Array.isArray(json) ? json.filter((ext) => ext && typeof ext.id === "string") : [];
}

export function localized(lang, fallback, map) {
  return map?.[lang] ?? fallback;
}
