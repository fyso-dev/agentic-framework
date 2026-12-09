// An environment's run state, read from the stack itself: its process-compose socket
// (template/framework/scripts/lib.sh, PC_SOCKET) answers GET /processes. Nothing is stored;
// only the app's own start or stop in flight, and its failure, live in memory.

/** `missing`: the project folder is gone (deleted or moved) and nothing of it is running. */
export type RunState = "running" | "starting" | "stopping" | "stopped" | "failed" | "missing";

export type ProcessInfo = {
  readonly name: string;
  readonly status: string;
  readonly ready: boolean;
  readonly exitCode: number;
};

/** What asking the socket gave. */
export type Probe =
  | { readonly kind: "absent" } // no socket file: never started, or stopped cleanly
  | { readonly kind: "refused" } // socket file but nobody listens: a crashed stack left it
  | { readonly kind: "no-answer" } // timeout or a reply that is not the process list
  | { readonly kind: "processes"; readonly processes: readonly ProcessInfo[] };

/** The app's own `mise run up|down` for this environment, if any. */
export type Activity =
  | { readonly kind: "starting" | "stopping" }
  | { readonly kind: "failed"; readonly task: "up" | "down"; readonly code: number }
  | null;

/** Parse process-compose's `{ data: [...] }`. Null when the body is not that shape. */
export function parseProcesses(body: unknown): ProcessInfo[] | null {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { data?: unknown }).data)) return null;
  const out: ProcessInfo[] = [];
  for (const p of (body as { data: unknown[] }).data) {
    if (typeof p !== "object" || p === null) return null;
    const r = p as Record<string, unknown>;
    if (typeof r.name !== "string" || typeof r.status !== "string") return null;
    // Same readiness rule as the Swift app: ready, or no readiness probe to wait for.
    const ready = r.is_ready === "Ready" || r.has_ready_probe === false;
    out.push({ name: r.name, status: r.status, ready, exitCode: typeof r.exit_code === "number" ? r.exit_code : 0 });
  }
  return out;
}

type Health = "ok" | "pending" | "broken";

function health(p: ProcessInfo): Health {
  switch (p.status) {
    case "Running":
      return p.ready ? "ok" : "pending";
    case "Disabled":
      return "ok";
    case "Completed":
      return p.exitCode === 0 ? "ok" : "broken";
    case "Error":
    case "Skipped": // skipped because a dependency failed
      return "broken";
    default: // Pending, Launching, Launched, Restarting, Terminating, ...
      return "pending";
  }
}

export function runState(probe: Probe, activity: Activity, folderExists = true): RunState {
  if (activity?.kind === "starting" || activity?.kind === "stopping") return activity.kind;
  const failed = activity?.kind === "failed";
  switch (probe.kind) {
    case "absent":
    case "refused":
      if (!folderExists) return "missing";
      return failed ? "failed" : "stopped";
    case "no-answer":
      return "failed";
    case "processes": {
      const all = probe.processes.map(health);
      if (all.length === 0 || all.includes("broken")) return "failed";
      if (all.every((h) => h === "ok")) return "running"; // the stack is fine, whatever the last command said
      return failed ? "failed" : "starting";
    }
  }
}

/**
 * What a person can do. Nothing while the app's own command runs. Stop stays offered while a
 * stack is coming up, so one that never gets healthy (process-compose restarts a crashing
 * process forever) can still be stopped without a terminal. Removing from the list waits until
 * nothing of the environment runs, so no stack is left without a way to stop it.
 */
export function availableActions(state: RunState, busy: boolean): { start: boolean; stop: boolean; openPanel: boolean; remove: boolean } {
  return {
    start: !busy && (state === "stopped" || state === "failed"),
    stop: !busy && (state === "running" || state === "starting" || state === "failed"),
    openPanel: state === "running",
    remove: !busy && (state === "stopped" || state === "missing"),
  };
}
