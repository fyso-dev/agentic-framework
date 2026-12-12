// What the create log says about an error of the app itself (#239): where in the create run it
// happened, Node's own facts about it, and for a full disk (ENOSPC) the folder being written and
// the free bytes on its volume, so a failed create can be told from its log alone.
import { statfs } from "node:fs/promises";
import { dirname } from "node:path";

/** The part of the create run an error came from. */
export type CreateStep = "runtime" | "install" | "follow" | "connect" | "claude" | "finish";

type Facts = { readonly code?: string; readonly syscall?: string; readonly path?: string };

/** `code`, `syscall` and `path` when Node provides them (also on an error's `cause`). */
export function errorFacts(error: unknown): Facts {
  const own = pick(error);
  if (own.code) return own;
  const cause = error instanceof Error ? pick(error.cause) : {};
  return cause.code ? cause : own;
}

function pick(value: unknown): Facts {
  if (!value || typeof value !== "object") return {};
  const v = value as Record<string, unknown>;
  return {
    ...(typeof v.code === "string" ? { code: v.code } : {}),
    ...(typeof v.syscall === "string" ? { syscall: v.syscall } : {}),
    ...(typeof v.path === "string" ? { path: v.path } : {}),
  };
}

export function isNoSpace(error: unknown): boolean {
  return errorFacts(error).code === "ENOSPC";
}

/**
 * Free bytes for this process on the volume of `folder` (or of its nearest existing parent, for
 * a folder the install had not created yet); null when they cannot be read.
 */
export async function freeBytes(folder: string): Promise<number | null> {
  for (let current = folder; ; current = dirname(current)) {
    try {
      const s = await statfs(current);
      return Number(s.bavail) * Number(s.bsize);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "ENOENT" || dirname(current) === current) return null;
    }
  }
}

/**
 * The log line for an error that reached the creator's catch-all. `writing` is the folder the
 * app was writing to (named only for ENOSPC) as the app's file operations reach it.
 */
export async function failureLine(
  error: unknown,
  where: { step: CreateStep; stage: string; phase: string },
  writing: { shown: string; local: string } | null,
  free: (folder: string) => Promise<number | null> = freeBytes,
): Promise<string> {
  const facts = errorFacts(error);
  const parts = [`create failed during ${where.step} (stage ${where.stage}, phase ${where.phase}): ${String(error)}`];
  if (facts.code) parts.push(`code=${facts.code}`);
  if (facts.syscall) parts.push(`syscall=${facts.syscall}`);
  if (facts.path) parts.push(`path=${facts.path}`);
  if (facts.code === "ENOSPC" && writing) {
    parts.push(`no space left while writing to ${writing.shown}`);
    const bytes = await free(writing.local).catch(() => null);
    parts.push(bytes === null ? "free space: unknown" : `free space: ${bytes} bytes`);
  }
  return parts.join("; ");
}
