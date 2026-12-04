// "Que lo arregle <engine>" on a failed Setup step (D109): which engine may run, the parameters of
// fyso-setup-fix, and the shapes of its outputs. The run itself is framework/scripts/setup-fix.cjs.
import type { Engine, Project } from "../api/types";

/** Engines with a headless CLI the fix can run. */
export const FIX_ENGINES = ["claude", "codex", "pi"] as const;
export type FixEngine = (typeof FIX_ENGINES)[number];

/** Output `report` of fyso-setup-fix: the redacted report, or null when the agent wrote none. */
export type FixReport = {
  report: { title: string; body: string } | null;
  /** GitHub's new-issue page with the report, the fallback when gh cannot publish. */
  url?: string;
  truncated?: boolean;
  publishable?: boolean;
  reason?: "no-gh" | "unauthenticated" | null;
};

/** Output `result` of fyso-setup-fix-publish. */
export type PublishResult = { kind: "published"; url: string } | { kind: "failed"; message: string; url?: string };

export type FixStep = { id: string; title: string; detail: string; check: string };

/** The project's engine when the last check says it is signed in, else null (no fix offered). */
export function fixEngine(project: Pick<Project, "engine"> | undefined, engines: readonly Engine[] | undefined): Engine | null {
  const id = project?.engine;
  if (!id || !(FIX_ENGINES as readonly string[]).includes(id)) return null;
  return engines?.find((e) => e.id === id && e.ok) ?? null;
}

const MAX_CHECK = 8000;

// The same as team.ts's base64Utf8; kept here so this module has no runtime imports (Node tests load it directly).
function base64Utf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Parameters of fyso-setup-fix for one failed step. */
export function fixParams(step: FixStep, engine: FixEngine): Record<string, string> {
  const check = step.check.length > MAX_CHECK ? `${step.check.slice(0, MAX_CHECK)}…` : step.check;
  return { STEP: step.id, ENGINE: engine, CONTEXT_B64: base64Utf8(JSON.stringify({ title: step.title, detail: step.detail, check })) };
}

/** The lines of a step log to show: no empty lines, at most `max`, the last ones. */
export function logLines(content: string, max = 200): string[] {
  return content.split(/\r?\n/).filter((l) => l.trim() !== "").slice(-max);
}
