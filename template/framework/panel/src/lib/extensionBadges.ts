// Counters that extension pages declare (extensions-contract §9): `badge`, a Dagu query the panel
// runs itself, or `counter`, a number of the extension's own API (D125). No extension code runs in the host.
import { useEffect, useSyncExternalStore } from "react";
import type { Extension, ExtensionPageBadge, ExtensionPageCounter } from "../api/types";

export type BadgeState = { count: number; warn: boolean };
type Declared = { key: string; badge?: ExtensionPageBadge; counter?: ExtensionPageCounter };

const STATUS = { waiting: "7" } as const;
const PAGE = 100, MAX_PAGES = 5, EVERY_MS = 30000, TIMEOUT_MS = 10000;
export const REFRESH_EVENT = "fyso-extension-badges-refresh";

let declared: Declared[] = [];
let signature = "";
let state: Record<string, BadgeState> = {};
let timer: ReturnType<typeof setInterval> | undefined;
let running = false;
let queued = false;
const listeners = new Set<() => void>();

async function countRuns(badge: ExtensionPageBadge): Promise<BadgeState> {
  const [first, ...rest] = badge.dagu_runs.labels;
  const warn = badge.warn_labels ?? [];
  let cursor = "", total = 0, flagged = false;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ status: STATUS[badge.dagu_runs.status], labels: first, limit: String(PAGE) });
    if (cursor) query.set("cursor", cursor);
    const response = await fetch(`/api/dagu/dag-runs?${query}`, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as { dagRuns?: { labels?: string[] }[]; nextCursor?: string };
    for (const run of data.dagRuns ?? []) {
      const labels = Array.isArray(run.labels) ? run.labels : [];
      if (!rest.every((label) => labels.includes(label))) continue;
      total++;
      if (warn.length > 0 && warn.every((label) => labels.includes(label))) flagged = true;
    }
    cursor = data.nextCursor ?? "";
    if (!cursor) break;
  }
  return { count: total, warn: flagged };
}

/** The number the extension's API answers; undefined for anything but a whole number from zero up. */
export async function readCounter({ url, field }: ExtensionPageCounter): Promise<BadgeState | undefined> {
  // Bounded: one slow extension must not hold back every other counter.
  const response = await fetch(url, { credentials: "same-origin", cache: "no-store", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) return undefined;
  const data = (await response.json()) as Record<string, unknown> | null;
  const value = data !== null && typeof data === "object" ? data[field] : undefined;
  return Number.isSafeInteger(value) && (value as number) >= 0 ? { count: value as number, warn: false } : undefined;
}

async function refresh() {
  if (declared.length === 0 || document.hidden) return;
  // A page may ask again right after changing what it counts: the read under way can be older than that.
  if (running) { queued = true; return; }
  running = true;
  try {
    const entries = await Promise.all(
      declared.map(async ({ key, badge, counter }) => {
        try { return [key, badge ? await countRuns(badge) : await readCounter(counter!)] as const; }
        // An unreachable source shows no counter rather than a stale or wrong one.
        catch { return [key, undefined] as const; }
      }),
    );
    const next: Record<string, BadgeState> = {};
    for (const [key, value] of entries) if (value) next[key] = value;
    if (JSON.stringify(next) !== JSON.stringify(state)) { state = next; listeners.forEach((notify) => notify()); }
  } finally {
    running = false;
    if (queued) { queued = false; void refresh(); }
  }
}

/** Ask the panel to count again now, e.g. after an extension page changed a run. */
export function refreshBadges() {
  const host = window.parent && window.parent !== window ? window.parent : window;
  try { host.dispatchEvent(new Event(REFRESH_EVENT)); } catch { /* a cross-origin parent has no counters */ }
}

function watch(extensions: Extension[], enabled: boolean) {
  const next = enabled ? extensions.flatMap((ext) => (ext.pages ?? []).filter((page) => page.badge || page.counter)
    .map(({ id, badge, counter }): Declared => ({ key: `extension:${ext.id}:${id}`, badge, counter }))) : [];
  const nextSignature = JSON.stringify(next);
  if (nextSignature === signature) return;
  signature = nextSignature; declared = next;
  if (next.length === 0 && Object.keys(state).length > 0) { state = {}; listeners.forEach((notify) => notify()); }
  void refresh();
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    timer = setInterval(() => void refresh(), EVERY_MS);
    window.addEventListener(REFRESH_EVENT, onRefresh);
    document.addEventListener("visibilitychange", onRefresh);
    window.addEventListener("hashchange", onRefresh);
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size === 0) {
      clearInterval(timer);
      window.removeEventListener(REFRESH_EVENT, onRefresh);
      document.removeEventListener("visibilitychange", onRefresh);
      window.removeEventListener("hashchange", onRefresh);
    }
  };
}
const onRefresh = () => void refresh();

/** Current counters by navigation id (`extension:<ext>:<page>`). Empty in mock mode. */
export function useExtensionBadges(extensions: Extension[], enabled: boolean): Record<string, BadgeState> {
  useEffect(() => watch(extensions, enabled), [extensions, enabled]);
  return useSyncExternalStore(subscribe, () => state);
}
