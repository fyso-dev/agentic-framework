// Pure logic of the Procesos screen: process-compose's `GET /processes` rows (already read into
// `project.processes`) turned into what the table and the summary draw. No Herdr imports.
import { processState } from "../lib.js";

const finite = (value) => (Number.isFinite(value) ? value : null);

/** Whole seconds of process-compose's `age` (nanoseconds); null when absent. */
export function ageSeconds(process) {
  const age = finite(process?.age);
  return age === null || age < 0 ? null : Math.floor(age / 1e9);
}

/** "40 s", "18 min", "2 h 14 min", "1 d 3 h"; "—" when unknown. */
export function formatAge(secs) {
  if (secs === null || secs === undefined) return "—";
  if (secs < 60) return `${secs} s`;
  const minutes = Math.floor(secs / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${days} d ${hours % 24} h` : `${days} d`;
}

/** One row per process, sorted by name. Missing facts stay null. */
export function processRows(list = []) {
  return list.filter((p) => p && typeof p.name === "string" && p.name)
    .map((p) => ({
      name: p.name,
      state: processState(p),
      status: typeof p.status === "string" ? p.status : null,
      pid: Number.isInteger(p.pid) && p.pid > 0 ? p.pid : null,
      restarts: finite(p.restarts) ?? 0,
      exitCode: Number.isInteger(p.exit_code) ? p.exit_code : null,
      age: ageSeconds(p),
      startedAt: typeof p.process_start_time === "string" ? p.process_start_time : null,
      running: p.is_running === true,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Header numbers: how many run, the restarts, the longest uptime and when it started. */
export function summarize(rows) {
  const running = rows.filter((row) => row.state === "running").length;
  const failed = rows.filter((row) => row.state === "failed").length;
  const restarts = rows.reduce((n, row) => n + row.restarts, 0);
  const restarted = rows.filter((row) => row.restarts > 0).sort((a, b) => b.restarts - a.restarts).map((row) => row.name);
  const oldest = rows.filter((row) => row.age !== null && row.running).sort((a, b) => b.age - a.age)[0] ?? null;
  return { total: rows.length, running, failed, restarts, restarted, oldest };
}

/** Names safe to put in a URL path (process-compose names are plain words). */
export function restartable(name) {
  return typeof name === "string" && /^[\w.@:-]+$/.test(name);
}

/** The state key that drives the colour: running | starting | failed | completed | disabled. */
export function tone(state) {
  return { running: "success", completed: "success", starting: "warning", failed: "danger", disabled: "neutral" }[state] ?? "neutral";
}
