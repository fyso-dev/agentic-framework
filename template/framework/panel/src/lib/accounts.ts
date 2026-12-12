// Account pool view for the Observability screen: pure helpers, same rules as the Herdr Consumo screen
// (installer/herdr/mods/fyso/pages/usage-data.js). Unknown stays null, never 0.
import type { PoolAccount, SubscriptionWindow, Usage } from "../api/observability";

export type Level = "ok" | "warn" | "down" | "over" | "unknown";
export type AccountMeter = {name: "fiveHour" | "weekly"; used: number | null; cap: number | null; resetsAt: string | null; level: Level};
export type AccountRow = PoolAccount & {
  windows: AccountMeter[];
  budget: {used: number | null; cap: number | null; level: Level} | null;
  usage: Partial<Usage> | null;
};
export type AccountGroup = {engine: string | null; allOverCap: boolean; accounts: AccountRow[]};

const finite = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;

/** "over" at or past the cap, "warn" within 15 % of it; without a cap the plain 70/90 thresholds. */
export function capLevel(used: number | null | undefined, cap: number | null | undefined): Level {
  const u = finite(used), c = finite(cap);
  if (u === null) return "unknown";
  if (c !== null) return u >= c ? "over" : u >= c * 0.85 ? "warn" : "ok";
  return u >= 90 ? "down" : u >= 70 ? "warn" : "ok";
}

/**
 * The pool as routing reads it: one group per engine (unknown engine last), accounts in priority order
 * (unknown priority last). Subscription accounts carry both windows against their caps; API-key accounts the
 * month's USD against `monthlyUsd`. `allOverCap` marks an engine whose every account is over its cap.
 */
export function accountGroups(accounts: PoolAccount[], byAccount: Record<string, Partial<Usage>> = {}, alerts: {kind: string; engine?: string}[] = []): AccountGroup[] {
  const allOver = new Set(alerts.filter(a => a.kind === "accountsAllOverCap").map(a => a.engine));
  const by = new Map<string | null, PoolAccount[]>();
  for (const a of accounts) by.set(a.engine ?? null, [...(by.get(a.engine ?? null) ?? []), a]);
  const rank = (p: number | null) => p ?? Infinity;
  return [...by.entries()]
    .sort(([a], [b]) => Number(a === null) - Number(b === null) || String(a).localeCompare(String(b)))
    .map(([engine, list]) => ({
      engine, allOverCap: engine !== null && allOver.has(engine),
      accounts: [...list].sort((a, b) => rank(a.priority) - rank(b.priority) || a.id.localeCompare(b.id)).map(a => {
        const cap = a.cap ?? {};
        return {
          ...a,
          windows: a.kind === "api" ? [] : (["fiveHour", "weekly"] as const).map(name => {
            const used = finite(a[name]?.usedPercent);
            return {name, used, cap: finite(cap[name]), resetsAt: a[name]?.resetsAt ?? null, level: capLevel(used, cap[name])};
          }),
          budget: a.kind === "api" ? {used: finite(a.monthUsd), cap: finite(cap.monthlyUsd), level: capLevel(a.monthUsd, cap.monthlyUsd)} : null,
          usage: byAccount[a.id] && typeof byAccount[a.id] === "object" ? byAccount[a.id] : null,
        };
      }),
    }));
}

/** Provider windows of engines no account covers: the plain subscription block keeps showing them. */
export function uncoveredSubscription(subscription: SubscriptionWindow[], accounts: PoolAccount[]) {
  const covered = new Set(accounts.map(a => a.engine).filter(Boolean));
  return subscription.filter(w => !covered.has(w.engine ?? w.instanceId));
}

/** The locale key of an alert: a subscription alert on an account cap names the account. */
export function alertKey(alert: {kind: string; account?: string}) {
  return alert.kind === "subscription" && alert.account ? "subscriptionAccount" : alert.kind;
}
