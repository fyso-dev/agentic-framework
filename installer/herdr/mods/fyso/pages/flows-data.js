// Pure logic of the Flujos screen: Dagu answers in, rows out. No Herdr imports, so `node --test`
// can load it (tests/herdr-pages-flows.test.cjs).
import { workflowStatus } from "../lib.js";

/** Dagu uses "-" or "" for times that are not set. */
const time = (value) => (value && value !== "-" ? value : undefined);
const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** `fyso-*` belong to the framework, `ext-*` to extensions: both are run-only. */
export function groupOf(name) {
  if (/^fyso-/.test(name)) return "system";
  if (/^ext-/.test(name)) return "ext";
  return "project";
}

export const GROUPS = ["project", "ext", "system"];

/** One entry of Dagu's `GET /dags` as the list draws it. */
export function parseDag(entry) {
  const dag = entry?.dag ?? {};
  const name = text(dag.name) ?? text(entry?.fileName);
  if (!name) return null;
  const latest = entry?.latestDAGRun;
  return {
    name,
    group: groupOf(name),
    description: text(dag.description),
    schedules: (Array.isArray(dag.schedule) ? dag.schedule : []).map((s) => text(s?.expression)).filter(Boolean),
    suspended: entry?.suspended === true,
    nextRun: time(entry?.nextRun),
    last: latest && text(latest.dagRunId)
      ? { id: latest.dagRunId, status: latest.statusLabel ?? "not_started", startedAt: time(latest.startedAt),
        finishedAt: time(latest.finishedAt), trigger: text(latest.triggerType), params: text(latest.params) }
      : null,
  };
}

/** The pages of `GET /dags`: true when another page follows. */
export function hasNextPage(payload) {
  return payload?.pagination?.hasNextPage === true && Number(payload.pagination.nextPage) > Number(payload.pagination.currentPage);
}

/** A run of `GET /dags/<n>/dag-runs` or `GET /dag-runs/<n>/<id>` (`dagRunDetails`). */
export function parseRun(raw) {
  if (!raw || typeof raw !== "object") return null;
  const steps = (Array.isArray(raw.nodes) ? raw.nodes : []).map((node) => {
    const first = Array.isArray(node.step?.commands) ? node.step.commands[0] : null;
    const command = first?.command
      ? [first.command, ...(Array.isArray(first.args) ? first.args : [])].join(" ")
      : text(node.step?.command);
    return { name: text(node.step?.name), status: node.statusLabel ?? "not_started", command, output: text(node.step?.output),
      error: text(node.error), startedAt: time(node.startedAt), finishedAt: time(node.finishedAt) };
  }).filter((step) => step.name);
  return {
    id: raw.dagRunId ?? "", status: raw.statusLabel ?? "not_started", startedAt: time(raw.startedAt), finishedAt: time(raw.finishedAt),
    trigger: text(raw.triggerType), retries: Number(raw.autoRetryCount) || 0, params: text(raw.params), steps,
  };
}

/** Whole seconds between two ISO stamps; null when either is missing. */
export function seconds(startedAt, finishedAt) {
  const a = Date.parse(startedAt ?? ""), b = Date.parse(finishedAt ?? "");
  return Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) / 1000) : null;
}

/** "8 s", "4 min", "1 h 5 min"; "—" when unknown. */
export function duration(secs) {
  if (secs === null || secs === undefined) return "—";
  if (secs < 60) return `${secs} s`;
  const minutes = Math.floor(secs / 60);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${Math.floor(minutes / 60)} h`;
}

/** The status key the list filters and badges use: running | completed | partial | failed | unknown | never. */
export function statusKey(status, pending = false) {
  return pending ? "running" : workflowStatus(status);
}

/**
 * A cron expression as a description the screen turns into words (it owns the locale keys):
 * { kind, ... } with kind one of minute, everyMinutes, hourly, everyHours, daily, weekly, monthly, custom.
 */
export function cronKind(expression) {
  const parts = String(expression ?? "").trim().split(/\s+/);
  if (parts.length !== 5) return { kind: "custom", expression: String(expression ?? "") };
  const [min, hour, dom, month, dow] = parts;
  const num = (v) => (/^\d{1,2}$/.test(v) ? Number(v) : null);
  const step = (v) => { const m = /^\*\/(\d{1,2})$/.exec(v); return m ? Number(m[1]) : null; };
  const pad = (n) => String(n).padStart(2, "0");
  const custom = { kind: "custom", expression: parts.join(" ") };
  if (month !== "*") return custom;
  if (min === "*" && hour === "*" && dom === "*" && dow === "*") return { kind: "minute" };
  if (step(min) && hour === "*" && dom === "*" && dow === "*") return { kind: "everyMinutes", count: step(min) };
  if (num(min) !== null && hour === "*" && dom === "*" && dow === "*") return { kind: "hourly", minute: num(min) };
  if (num(min) !== null && step(hour) && dom === "*" && dow === "*") return { kind: "everyHours", count: step(hour), minute: num(min) };
  if (num(min) !== null && num(hour) !== null) {
    const at = `${pad(num(hour))}:${pad(num(min))}`;
    if (dom === "*" && dow === "*") return { kind: "daily", at };
    if (dom === "*" && num(dow) !== null && num(dow) <= 7) return { kind: "weekly", day: num(dow) % 7, at };
    if (dow === "*" && num(dom) !== null && num(dom) >= 1 && num(dom) <= 31) return { kind: "monthly", day: num(dom), at };
  }
  return custom;
}

/** The declared parameters of a workflow, from `GET /dags/<n>`: [{name, default, type, enum?, description?}]. */
export function paramsOf(spec) {
  const dag = spec?.dag ?? {};
  const out = [];
  if (Array.isArray(dag.paramDefs) && dag.paramDefs.length) {
    for (const def of dag.paramDefs) {
      if (!text(def?.name)) continue;
      out.push({ name: def.name, default: def.default == null ? "" : String(def.default), type: text(def.type) ?? "string",
        options: Array.isArray(def.enum) ? def.enum.map(String) : null, description: text(def.description) });
    }
    return out;
  }
  for (const entry of Array.isArray(dag.params) ? dag.params : []) {
    const m = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(String(entry));
    if (m) out.push({ name: m[1], default: m[2], type: "string", options: null, description: undefined });
  }
  return out;
}

/** "TASK, PROVIDER +4": the first names and how many more. */
export function paramsSummary(params, shown = 2) {
  if (!params?.length) return "";
  const names = params.slice(0, shown).map((p) => p.name).join(", ");
  return params.length > shown ? `${names} +${params.length - shown}` : names;
}

/** Credentials are typed masked. */
export function isSecretName(name) {
  return /(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL)/i.test(String(name));
}

/**
 * The body of a run from the modal: every declared parameter with the person's value (else its default).
 * `{ body }` or `{ error: { name, reason } }`, reason one of integer, number, option.
 */
export function buildParams(defs, values) {
  const body = {};
  for (const def of defs) {
    const value = values[def.name] === undefined ? String(def.default ?? "") : String(values[def.name]);
    const raw = value.trim();
    if (raw !== "") {
      if (def.type === "integer" && !/^-?\d+$/.test(raw)) return { error: { name: def.name, reason: "integer" } };
      if (def.type === "number" && !Number.isFinite(Number(raw))) return { error: { name: def.name, reason: "number" } };
      if (def.options && !def.options.includes(value)) return { error: { name: def.name, reason: "option" } };
    }
    body[def.name] = value;
  }
  return { body };
}

/** Filters of the list: group, status key, schedule (all | scheduled | manual) and a text query. */
export function filterFlows(items, { group = "all", status = "all", schedule = "all", query = "" } = {}, pendingOf = () => false) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (group !== "all" && item.group !== group) return false;
    if (status !== "all" && statusKey(item.last?.status, pendingOf(item.name)) !== status) return false;
    if (schedule === "scheduled" && !item.schedules.length) return false;
    if (schedule === "manual" && item.schedules.length) return false;
    const hay = `${item.name} ${item.description ?? ""}`.toLowerCase();
    return words.every((word) => hay.includes(word));
  });
}

export function groupCounts(items) {
  const counts = { all: items.length, project: 0, ext: 0, system: 0 };
  for (const item of items) counts[item.group] += 1;
  return counts;
}

/** Ok and failed runs of a history. */
export function historySummary(runs) {
  let ok = 0, failed = 0;
  for (const run of runs) {
    const key = workflowStatus(run.status);
    if (key === "completed" || key === "partial") ok += 1;
    else if (key === "failed") failed += 1;
  }
  return { ok, failed };
}

/** A step's output: the variable it declares, looked up as written or lowercased (Dagu lowercases output keys). */
export function stepOutput(step, outputs) {
  if (!step?.output || !outputs) return undefined;
  const value = outputs[step.output] ?? outputs[step.output.toLowerCase()];
  return value === undefined || value === null ? undefined : String(value);
}

/** Outputs no step claims (so none is lost). */
export function otherOutputs(steps, outputs) {
  const claimed = new Set();
  for (const step of steps) if (step.output) { claimed.add(step.output); claimed.add(step.output.toLowerCase()); }
  return Object.entries(outputs ?? {}).filter(([key]) => !claimed.has(key)).map(([key, value]) => [key, String(value)]);
}

/** A trailing slice of a step log kept for the screen. */
export function tailText(content, maxLines = 60) {
  const lines = String(content ?? "").replace(/\r/g, "").split("\n");
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-maxLines).join("\n");
}
