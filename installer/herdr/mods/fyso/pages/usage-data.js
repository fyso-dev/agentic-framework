// Pure logic of the Consumo screen: the project's `observability.json` (written by fyso-observability,
// read through the gateway) turned into totals, per-day stacks and tables. Same rules as the panel's
// screens/Observability.tsx: unknown stays null, never zero. No Herdr imports.
import { formatNumber } from "../lib.js";

export const USD_KEYS = ["apiReportedUsd", "subscriptionEquivalentUsd", "estimatedApiUsd", "unclassifiedUsd"];
const TOKEN_KEYS = ["input", "cachedInput", "output", "reasoning"];
const COUNT_KEYS = ["turns", "missingCost", "missingTokens"];
export const PERIODS = ["month", "7", "30"];

const finite = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
export const sum = (values) => (values.some((v) => finite(v) !== null) ? values.reduce((n, v) => n + (finite(v) ?? 0), 0) : null);

/** A parsed file, or null when it is not an observation this screen understands. */
export function parseObservation(json) {
  if (!json || typeof json !== "object" || typeof json.from !== "string" || typeof json.to !== "string") return null;
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(json.from) || !day.test(json.to)) return null;
  return {
    from: json.from, to: json.to, collectedAt: typeof json.collectedAt === "string" ? json.collectedAt : null,
    sources: json.sources && typeof json.sources === "object" ? json.sources : {},
    warnings: Array.isArray(json.warnings) ? json.warnings.filter((w) => typeof w === "string") : [],
    totals: json.usage?.totals ?? null,
    daily: (Array.isArray(json.daily) ? json.daily : []).filter((r) => r && day.test(r.day ?? "") && typeof r.bot === "string"),
    subscription: Array.isArray(json.subscription) ? json.subscription.filter((w) => w && typeof w.instanceId === "string") : [],
    traces: Array.isArray(json.traces) ? json.traces.filter((r) => r && typeof r.id === "string") : [],
    alerts: Array.isArray(json.alerts) ? json.alerts.filter((a) => a && typeof a.kind === "string") : [],
    pricing: json.pricing ?? null,
    // Account pool (only when the project declares accounts): public fields only, never anything else.
    accounts: (Array.isArray(json.accounts) ? json.accounts : []).filter((a) => a && typeof a.id === "string" && a.id).map(accountFields),
    byAccount: json.usage?.byAccount && typeof json.usage.byAccount === "object" ? json.usage.byAccount : {},
  };
}

/** Every UTC day between two dates, inclusive (at most 62). */
export function daysBetween(from, to) {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`) && out.length < 62; t += 86400000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

/** The days of a period inside the file's own window: "month" is all of it, "7" and "30" its last days. */
export function windowDays(data, period) {
  const all = daysBetween(data.from, data.to);
  if (period === "7") return all.slice(-7);
  if (period === "30") return all.slice(-30);
  return all;
}

/** Totals of a set of daily rows; unknown stays null. */
export function total(rows) {
  const out = {};
  for (const key of [...USD_KEYS, ...TOKEN_KEYS]) out[key] = sum(rows.map((r) => r[key]));
  for (const key of COUNT_KEYS) out[key] = rows.reduce((n, r) => n + (finite(r[key]) ?? 0), 0);
  return out;
}

export function filterRows(daily, days, { bot = "", model = "" } = {}) {
  const inWindow = new Set(days);
  return daily.filter((r) => inWindow.has(r.day) && (!bot || r.bot === bot) && (!model || r.model === model));
}

export const usdOf = (usage) => sum(USD_KEYS.map((k) => usage?.[k]));
export const tokensOf = (usage) => sum([usage?.input, usage?.output]);

/** The value one chart metric reads from a usage record. */
export function metricValue(usage, metric) {
  if (metric === "tokens") return tokensOf(usage);
  if (metric === "usd") return usdOf(usage);
  return finite(usage?.turns);
}

/**
 * Per-day stacks by bot for the chart: `bots` are ordered by their total (largest first) and
 * `columns[i].segments` follow that order. `max` is the tallest column (0 when nothing is known).
 */
export function stacks(days, rows, metric) {
  const byBot = new Map();
  for (const row of rows) {
    const value = metricValue(row, metric);
    if (value === null) continue;
    const entry = byBot.get(row.bot) ?? { total: 0, days: new Map() };
    entry.total += value;
    entry.days.set(row.day, (entry.days.get(row.day) ?? 0) + value);
    byBot.set(row.bot, entry);
  }
  const bots = [...byBot.entries()].sort((a, b) => b[1].total - a[1].total || a[0].localeCompare(b[0])).map(([bot]) => bot);
  const columns = days.map((day) => {
    const segments = bots.map((bot) => ({ bot, value: byBot.get(bot).days.get(day) ?? 0 })).filter((segment) => segment.value > 0);
    return { day, total: segments.reduce((n, segment) => n + segment.value, 0), segments };
  });
  return { bots, columns, max: columns.reduce((n, column) => Math.max(n, column.total), 0) };
}

/** Rows of the per agent and model table, largest token use first. */
export function groups(rows) {
  const by = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.bot, row.model, row.engine]);
    by.set(key, [...(by.get(key) ?? []), row]);
  }
  return [...by.values()].map((list) => ({ bot: list[0].bot, model: list[0].model, engine: list[0].engine, ...total(list) }))
    .sort((a, b) => (sum([b.input, b.output]) ?? -1) - (sum([a.input, a.output]) ?? -1));
}

/** Subscription windows by account: those with a reported percentage, and those with none. */
export function accounts(subscription) {
  const by = new Map();
  for (const w of subscription) by.set(w.instanceId, [...(by.get(w.instanceId) ?? []), w]);
  const all = [...by.entries()].map(([id, windows]) => ({
    id, engine: windows[0].engine ?? id, plan: windows[0].plan ?? null,
    fiveHour: windows.find((w) => w.window === "fiveHour") ?? null, weekly: windows.find((w) => w.window === "weekly") ?? null,
    known: windows.some((w) => finite(w.usedPercent) !== null),
  }));
  return { known: all.filter((a) => a.known), unknown: all.filter((a) => !a.known) };
}

const STATUSES = ["active", "backup", "overCap", "signedOut", "unknown"];
const windowFields = (w) => (w && typeof w === "object" ? { usedPercent: finite(w.usedPercent), resetsAt: typeof w.resetsAt === "string" ? w.resetsAt : null } : null);
const text = (v, allowed) => (typeof v === "string" && (!allowed || allowed.includes(v)) ? v : null);

/** The fields of one account the screen may show: ids, engine, kind, origin, priority, caps, percents, resets. */
function accountFields(a) {
  const cap = a.cap && typeof a.cap === "object" ? a.cap : {};
  return {
    id: a.id, engine: text(a.engine), kind: text(a.kind, ["subscription", "api"]), origin: text(a.origin, ["local", "biz", "default"]),
    priority: finite(a.priority), status: text(a.status, STATUSES) ?? "unknown",
    fiveHour: windowFields(a.fiveHour), weekly: windowFields(a.weekly), monthUsd: finite(a.monthUsd),
    cap: { fiveHour: finite(cap.fiveHour), weekly: finite(cap.weekly), monthlyUsd: finite(cap.monthlyUsd) },
    resetsAt: text(a.resetsAt),
  };
}

/**
 * How full a meter is: "over" at or past its cap, "warn" within 15 % of it; without a cap the plain
 * 70/90 thresholds ("warn"/"danger"). Unknown stays "unknown".
 */
export function capLevel(used, cap) {
  if (finite(used) === null) return "unknown";
  if (finite(cap) !== null) return used >= cap ? "over" : used >= cap * 0.85 ? "warn" : "ok";
  return used >= 90 ? "danger" : used >= 70 ? "warn" : "ok";
}

/**
 * The pool as the routing reads it: one group per engine (accounts without a known engine last), each in
 * priority order (unknown priority last). Subscription accounts carry their two windows against the caps;
 * API-key accounts carry the month's USD against `monthlyUsd`. `usage` is the month's consumption, null when
 * nothing ran on it. `allOverCap` marks an engine whose every account is over its cap.
 */
export function accountGroups(data) {
  const allOver = new Set(data.alerts.filter((a) => a.kind === "accountsAllOverCap").map((a) => a.engine));
  const byEngine = new Map();
  for (const a of data.accounts) byEngine.set(a.engine, [...(byEngine.get(a.engine) ?? []), a]);
  const rank = (p) => (p === null ? Infinity : p);
  return [...byEngine.entries()]
    .sort(([a], [b]) => (a === null) - (b === null) || String(a).localeCompare(String(b)))
    .map(([engine, list]) => ({
      engine, allOverCap: allOver.has(engine),
      accounts: [...list].sort((a, b) => rank(a.priority) - rank(b.priority) || a.id.localeCompare(b.id)).map((a) => ({
        ...a,
        windows: a.kind === "api" ? [] : ["fiveHour", "weekly"].map((name) => ({
          name, used: a[name]?.usedPercent ?? null, cap: a.cap[name], resetsAt: a[name]?.resetsAt ?? null, level: capLevel(a[name]?.usedPercent ?? null, a.cap[name]),
        })),
        budget: a.kind === "api" ? { used: a.monthUsd, cap: a.cap.monthlyUsd, level: capLevel(a.monthUsd, a.cap.monthlyUsd) } : null,
        usage: data.byAccount[a.id] && typeof data.byAccount[a.id] === "object" ? data.byAccount[a.id] : null,
      })),
    }));
}

/** Provider windows of engines no account covers: the plain subscription block still shows them. */
export function uncoveredSubscription(subscription, accounts) {
  const covered = new Set(accounts.map((a) => a.engine).filter(Boolean));
  return subscription.filter((w) => !covered.has(w.engine ?? w.instanceId));
}

/** The locale key of an alert: a subscription alert on an account cap names the account. */
export function alertKey(alert) {
  return alert.kind === "subscription" && typeof alert.account === "string" && alert.account ? "subscriptionAccount" : alert.kind;
}

export function uniqueValues(daily, key) {
  return [...new Set(daily.map((r) => r[key]).filter((v) => typeof v === "string" && v))].sort();
}

const MONTHS = {
  es: ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"],
  en: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
};

/** "1 dic" / "Dec 1". */
export function dayLabel(day, lang = "es") {
  const [, month, date] = day.split("-");
  const name = (MONTHS[lang] ?? MONTHS.es)[Number(month) - 1] ?? month;
  return lang === "en" ? `${name} ${Number(date)}` : `${Number(date)} ${name}`;
}

/** "USD 0,98": up to four decimals, at least two; "—" when unknown. */
export function formatUsd(value, lang = "es") {
  if (finite(value) === null) return "—";
  let text = String(Math.round(value * 10000) / 10000);
  const [whole, fraction = ""] = text.split(".");
  text = `${whole}.${fraction.padEnd(2, "0")}`;
  const [w, f] = text.split(".");
  return `USD ${formatNumber(Number(w), lang)}${lang === "en" ? "." : ","}${f}`;
}

/** 1 234 567 as "1,2 M" (compact, for the chart's tallest value). */
export function compact(value, lang = "es") {
  if (finite(value) === null) return "—";
  const dec = lang === "en" ? "." : ",";
  if (value >= 1e6) return `${(value / 1e6).toFixed(1).replace(".", dec)} M`;
  if (value >= 1e4) return `${Math.round(value / 1e3)} k`;
  return formatNumber(Math.round(value * 100) / 100, lang);
}

/** The plain number a stat shows, "—" when unknown. */
export function amount(value, lang = "es") {
  return finite(value) === null ? "—" : formatNumber(value, lang);
}

/** Stale after five minutes, as the panel flags it. */
export function stale(collectedAt, now = Date.now()) {
  const at = Date.parse(collectedAt ?? "");
  return Number.isFinite(at) && now - at > 300000;
}

/** Conversations in the period (and of the chosen bot), newest first. */
export function recentTraces(traces, days, bot = "") {
  const first = days.length ? Date.parse(`${days[0]}T00:00:00Z`) : 0;
  return traces.filter((r) => Number.isFinite(r.startedAt) && r.startedAt >= first && (!bot || (r.bots ?? []).some((b) => b.name === bot)))
    .sort((a, b) => b.startedAt - a.startedAt);
}
