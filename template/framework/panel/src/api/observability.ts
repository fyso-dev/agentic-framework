export type Usage = {
  turns: number; input: number | null; output: number | null; cachedInput: number | null; reasoning?: number | null;
  apiReportedUsd: number | null; subscriptionEquivalentUsd: number | null;
  estimatedApiUsd: number | null; unclassifiedUsd: number | null;
  missingCost: number; missingTokens: number;
};
export type UsageGroup = Usage & {bot: string; model: string; engine?: string; source: string; billingKind: string};
/** One UTC day of one agent/model/engine (D84). */
export type DailyUsage = Usage & {day: string; bot: string; model: string; engine: string};
/** One subscription window of one engine account as the provider reports it (D84). Null = unknown. */
export type SubscriptionWindow = {
  instanceId: string; engine: string | null; plan: string | null; window: "fiveHour" | "weekly";
  usedPercent: number | null; resetsAt: string | null; checkedAt: string | null;
};
/** One provider window of a pooled account; null when unknown. */
export type AccountWindow = {usedPercent: number; resetsAt: string | null} | null;
/** One account of the pool (only when the project declares accounts). Never carries a credential. */
export type PoolAccount = {
  id: string; engine: string | null; kind: "subscription" | "api" | null; origin: "local" | "biz" | "default" | null;
  priority: number | null; status: "active" | "backup" | "overCap" | "signedOut" | "unknown";
  fiveHour: AccountWindow; weekly: AccountWindow; monthUsd: number | null;
  cap: {fiveHour?: number | null; weekly?: number | null; monthlyUsd?: number | null}; resetsAt: string | null;
};
export type Trace = {
  id: string; startedAt: number; durationMs: number; running: boolean;
  bots: {id: string; name: string}[]; steps: number; tools: number; errors: number;
  usageStatus: string; usage: Usage;
};
export type ObservedRun = {
  id: string; dag: string; statusLabel: string; startedAt: string; finishedAt: string;
  retries: number; sourceThread: string | null; sourceTurn: string | null; traceId: string | null; usage: Usage;
};
export type Observation = {
  version: number; collectedAt: string; from: string; to: string;
  sources: Record<string, string>; warnings: string[]; invalidRows: number;
  coverage: {tracesTruncated: boolean; runsTruncated: boolean};
  usage: {totals: Usage; groups: UsageGroup[]; byAccount?: Record<string, Usage>}; accounts?: PoolAccount[]; daily?: DailyUsage[]; subscription?: SubscriptionWindow[]; traces: Trace[]; runs: ObservedRun[];
  /** D88: the list-price table used for amounts the engine does not report; `priced` = turns estimated with it. */
  pricing?: {checkedAt: string | null; sources: string[]; project: boolean; priced: number};
  alerts: {kind: string; value?: number; limit?: number; runId?: string; dag?: string; traceId?: string; engine?: string; window?: "fiveHour" | "weekly"; account?: string}[];
};
