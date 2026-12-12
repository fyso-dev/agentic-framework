// What install.py tells the app while it runs, read line by line from its output. Two sources:
// install.py's own JSON lines (`{"fyso": …}`, only when the request asks for events), and Dagu's
// native log of the install workflow (JSON on stderr, plus its closing summary tree).

/** install.py's phases, plus the app's own Biz step after it (`extension`). */
export type Phase = "prepare" | "workflow" | "registered" | "doctor" | "extension";
const INSTALL_PHASES: readonly Phase[] = ["prepare", "workflow", "registered", "doctor"];

export type Target = { readonly folder: string; readonly slug: string; readonly port: number; readonly url: string };

export type Outcome = "done" | "failed" | "cancelled";

/** An explicit installer receipt, never inferred from a progress line. */
export type Checkpoint = {
  readonly id: string;
  readonly mode: "dagu" | "bundle" | "windows";
  readonly next: "workflow" | "trust" | "web_auth" | "setup" | "git" | "start";
};

export function isCheckpoint(value: unknown): value is Checkpoint {
  if (!value || typeof value !== "object") return false;
  const { id, mode, next } = value as Partial<Checkpoint>;
  if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)) return false;
  if (mode === "dagu") return next === "workflow";
  if (mode === "windows") return next === "setup" || next === "start";
  return mode === "bundle" && typeof next === "string" && ["trust", "web_auth", "setup", "git", "start"].includes(next);
}

export type InstallEvent =
  | { readonly kind: "checkpoint"; readonly checkpoint: Checkpoint; readonly accessReady?: true }
  /** The project folder, slug and port install.py chose; sent before anything is created. */
  | ({ readonly kind: "target" } & Target)
  | { readonly kind: "phase"; readonly phase: Phase }
  | { readonly kind: "result"; readonly outcome: Outcome; readonly phase: Phase; readonly message: string | null }
  /** A Dagu step of the install workflow started. */
  | { readonly kind: "step"; readonly step: string }
  /** A Dagu step ended in failure (read from the summary Dagu prints at the end). */
  | { readonly kind: "step-failed"; readonly step: string };

const STEP_ID = /^[A-Za-z][A-Za-z0-9_]*$/;
const FAILED_STEP = /^[├└]─([A-Za-z][A-Za-z0-9_]*) \([^)]*\) \[failed\]\s*$/;

function phase(value: unknown): Phase | null {
  return INSTALL_PHASES.includes(value as Phase) ? (value as Phase) : null;
}

function own(json: Record<string, unknown>): InstallEvent | null {
  switch (json.fyso) {
    case "checkpoint": {
      const accessReady = json.needs_password === false;
      if (!isCheckpoint(json)) return null;
      const { id, mode, next } = json;
      return { kind: "checkpoint", checkpoint: { id, mode, next }, ...(mode === "dagu" && accessReady ? { accessReady: true } : {}) };
    }
    case "target": {
      const { folder, slug, port, url } = json;
      if (typeof folder !== "string" || typeof slug !== "string" || typeof url !== "string") return null;
      if (typeof port !== "number" || !Number.isInteger(port)) return null;
      return { kind: "target", folder, slug, port, url };
    }
    case "phase": {
      const p = phase(json.phase);
      return p ? { kind: "phase", phase: p } : null;
    }
    case "result": {
      const p = phase(json.phase);
      const outcome = json.outcome;
      if (!p || (outcome !== "done" && outcome !== "failed" && outcome !== "cancelled")) return null;
      return { kind: "result", outcome, phase: p, message: typeof json.message === "string" ? json.message : null };
    }
    default:
      return null;
  }
}

/** One line of install.py's stdout or stderr. Null for everything that is only log. */
export function parseLine(line: string): InstallEvent | null {
  const failed = FAILED_STEP.exec(line);
  if (failed) return { kind: "step-failed", step: failed[1]! };
  if (!line.startsWith("{")) return null;
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof json !== "object" || json === null) return null;
  const record = json as Record<string, unknown>;
  if ("fyso" in record) return own(record);
  if (record.msg === "Step started" && typeof record.step === "string" && STEP_ID.test(record.step)) {
    return { kind: "step", step: record.step };
  }
  return null;
}

/**
 * What the window shows while an install runs, in order. Never goes back. `connecting` (the
 * Fyso Business extension and its teams and people) exists only for a Biz environment.
 */
export const STAGES = ["preparing", "generating", "configuring", "starting", "checking", "connecting"] as const;
export type Stage = (typeof STAGES)[number];

export function stagesFor(biz: boolean): readonly Stage[] {
  return biz ? STAGES : STAGES.filter((s) => s !== "connecting");
}

/**
 * The stage a Dagu step of installer/make-dag.py's workflow belongs to. Copier and the tool
 * installs run at the same time, so they are one stage.
 */
export function stageOfStep(step: string): Stage {
  if (step === "generate" || step === "trust" || step.startsWith("tool_")) return "generating";
  if (step === "start") return "starting";
  return "configuring"; // web_auth, setup, git
}

export function advance(stage: Stage, event: InstallEvent): Stage {
  const next = event.kind === "step" ? stageOfStep(event.step) : event.kind === "phase" && event.phase === "doctor" ? "checking" : stage;
  return STAGES.indexOf(next) > STAGES.indexOf(stage) ? next : stage;
}

const DOCTOR_START = "[doctor] $ ";
const DOCTOR_FAILED = /^\s*✗\s+(.+?)\s*$/;

/**
 * The checks the last doctor run in a log failed, in doctor's own words (it prints them with ✗
 * and names the fix), so a person sees why an install stopped without opening the log.
 */
export function doctorFailures(log: string): string[] {
  // mise colours its task headers where it thinks a terminal or CI is watching.
  const plain = log.replace(/\x1b\[[0-9;]*m/g, "");
  const start = plain.lastIndexOf(DOCTOR_START);
  if (start < 0) return [];
  return plain
    .slice(start)
    .split(/\r?\n/)
    .map((line) => DOCTOR_FAILED.exec(line)?.[1])
    .filter((check): check is string => check !== undefined);
}
