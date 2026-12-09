// The agent's report on a failed create (D109): redacted by the app before it is shown or leaves
// the computer, and published only when the person asks, as an issue on the framework's public
// repository with `gh`, or through GitHub's own "new issue" page when gh cannot do it.
// KEEP IN SYNC: template/framework/scripts/setup-fix.cjs ports these rules for the panel (D109).

export const ISSUE_REPO = "fyso-dev/agentic-framework";
export const ISSUE_LABEL = "installer";
/** A URL longer than this may be cut by the browser or GitHub; the body is trimmed to fit. */
export const MAX_ISSUE_URL = 6000;
export const TRUNCATED_NOTE = "\n\n---\n_Truncated to fit a URL. The full report was copied by the reporter and can be pasted here._\n";

export type RedactFacts = {
  /** The person's home folder: becomes `~`. */
  readonly home: string;
  /** The person's user name: removed wherever it appears as a word. */
  readonly user: string;
  /** Values of known secrets (tokens in the environment the run had): removed. */
  readonly secrets: readonly string[];
};

const REDACTED = "[redacted]";

/** Things that look like a token or a key, wherever they appear. */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAGE-SECRET-KEY-1[0-9A-Z]{20,}/g,
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

/** A long base64 or hex run after `=` or `:` (an assignment or a header), with a letter and a digit. */
const ASSIGNED = /([=:][ \t]*["']?)(?!\/)([A-Za-z0-9+/_-]{32,}={0,2})/g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The text with secrets, tokens, the home folder and the user name taken out. */
export function redact(text: string, facts: RedactFacts): string {
  let out = text;
  for (const secret of [...facts.secrets].filter((s) => s.length >= 6).sort((a, b) => b.length - a.length)) out = out.split(secret).join(REDACTED);
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, REDACTED);
  out = out.replace(/\bBearer[ \t]+[A-Za-z0-9._~+/=-]{8,}/g, `Bearer ${REDACTED}`);
  out = out.replace(ASSIGNED, (all, prefix: string, value: string) => (/[0-9]/.test(value) && /[A-Za-z]/.test(value) ? `${prefix}${REDACTED}` : all));
  const homes = [facts.home, facts.home.replace(/\\/g, "/")].filter((h, i, all) => h.length > 1 && all.indexOf(h) === i);
  for (const home of homes.sort((a, b) => b.length - a.length)) out = out.split(home).join("~");
  if (facts.user.length >= 3) out = out.replace(new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(facts.user)}(?![A-Za-z0-9])`, "gi"), "[user]");
  return out;
}

/** Environment values that are secrets: by name, the tokens and keys an engine or gh may hold. */
export function secretValues(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(env)
    .filter(([name, value]) => value && /TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|PRIVATE_KEY|AUTH|CREDENTIAL/i.test(name))
    .map(([, value]) => value as string)
    .filter((value) => value.length >= 8);
}

/** The report's title (its first `# ` line) and its body (the rest). Null when empty. */
export function splitReport(report: string): { title: string; body: string } | null {
  const text = report.replace(/^﻿/, "").trim();
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const first = lines.findIndex((l) => l.trim() !== "");
  const heading = /^#\s+(.+?)\s*#*\s*$/.exec(lines[first] ?? "");
  if (!heading) return { title: "Environment creation failed", body: text };
  return { title: heading[1]!.slice(0, 200), body: lines.slice(first + 1).join("\n").trim() };
}

/** GitHub's "new issue" page with the report filled in, the body trimmed to fit a safe URL. */
export function newIssueUrl(title: string, body: string, max: number = MAX_ISSUE_URL): { url: string; truncated: boolean } {
  const base = `https://github.com/${ISSUE_REPO}/issues/new?title=${encodeURIComponent(title)}&body=`;
  let url = base + encodeURIComponent(body);
  if (url.length <= max) return { url, truncated: false };
  const room = max - base.length - encodeURIComponent(TRUNCATED_NOTE).length;
  let keep = Math.min(body.length, room);
  while (keep > 0 && encodeURIComponent(body.slice(0, keep)).length > room) keep = Math.floor(keep * 0.9);
  url = base + encodeURIComponent(body.slice(0, keep) + TRUNCATED_NOTE);
  return { url, truncated: true };
}

export type Exec = (command: string, args: readonly string[]) => Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }>;

/** Whether the app can publish with gh: found and signed in to github.com. */
export type GhStatus = { readonly publishable: true; readonly reason: null } | { readonly publishable: false; readonly reason: "no-gh" | "unauthenticated" };

export async function ghStatus(exec: Exec, gh: string | null): Promise<GhStatus> {
  if (!gh) return { publishable: false, reason: "no-gh" };
  const status = await exec(gh, ["auth", "status", "--hostname", "github.com"]).catch(() => ({ code: -1, stdout: "", stderr: "" }));
  return status.code === 0 ? { publishable: true, reason: null } : { publishable: false, reason: "unauthenticated" };
}

export type Published = { readonly kind: "published"; readonly url: string } | { readonly kind: "failed"; readonly message: string };

/** `gh issue create` with the installer label, and again without it when the label is refused. */
export async function publishIssue(exec: Exec, gh: string, title: string, bodyFile: string): Promise<Published> {
  const args = ["issue", "create", "--repo", ISSUE_REPO, "--title", title, "--body-file", bodyFile];
  let result = await exec(gh, [...args, "--label", ISSUE_LABEL]).catch((e: Error) => ({ code: -1, stdout: "", stderr: e.message }));
  if (result.code !== 0 && /label/i.test(result.stderr + result.stdout)) result = await exec(gh, args).catch((e: Error) => ({ code: -1, stdout: "", stderr: e.message }));
  const url = /https:\/\/github\.com\/[^\s]+\/issues\/\d+/.exec(result.stdout)?.[0];
  if (result.code === 0 && url) return { kind: "published", url };
  return { kind: "failed", message: (result.stderr || result.stdout).trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 300) };
}
