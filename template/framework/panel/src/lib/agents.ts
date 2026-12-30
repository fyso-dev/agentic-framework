// The "Agentes" menu section: every non-archived bot the gateway's /api/omb/bots returns for
// this session, with its live state. Pure functions, so the access and isolation rules are
// tested without a browser (tests/panel-agents-nav.test.cjs).
import type { RuntimeBot } from "../api/types";

export type AgentState = "blocked" | "working" | "waiting" | "idle";

/** Live fields OpenMausBot reports on each bot of `GET /api/bots?messages=0`. */
export type LiveBot = RuntimeBot & {
  busy?: boolean;
  waitingForTeammates?: boolean;
  activity?: string;
  archived?: boolean;
  archivedAt?: string | null;
};

/** How many agents the expanded menu lists before "Ver todos" (#/bots). */
export const NAV_AGENT_LIMIT = 8;

/** The same states the Herdr shell derives from the same fields (installer/herdr/mods/fyso/lib.js). */
export function agentState(bot: LiveBot): AgentState {
  if (bot.activity === "waiting-on-you") return "blocked";
  if (bot.busy === true) return "working";
  return bot.waitingForTeammates === true ? "waiting" : "idle";
}

const archived = (bot: LiveBot) => bot.archived === true || (typeof bot.archivedAt === "string" && bot.archivedAt !== "");

/** Non-archived bots, working or waiting first, then alphabetically by name. */
export function agentEntries(bots: readonly LiveBot[] | undefined | null, lang = "es"): { bot: LiveBot; state: AgentState }[] {
  if (!Array.isArray(bots)) return [];
  const collator = new Intl.Collator(lang, { sensitivity: "base", numeric: true });
  return bots
    .filter((bot) => typeof bot?.id === "string" && bot.id !== "" && typeof bot.name === "string" && bot.name !== "" && !archived(bot))
    .map((bot) => ({ bot, state: agentState(bot) }))
    .sort((a, b) => Number(a.state === "idle") - Number(b.state === "idle") || collator.compare(a.bot.name, b.bot.name) || a.bot.id.localeCompare(b.bot.id));
}

/**
 * Agents are conversations in OpenMausBot, so they follow the `app:omb` permission exactly as the
 * embedded app does: unmanaged projects (204, `null`) show them, a report without `app:omb`
 * (or a denied/unparseable answer, an empty set) hides the entries and the route.
 */
export function agentsAllowed(capabilities: ReadonlySet<string> | null): boolean {
  // Same rule as canOpenPage(capabilities, "app:omb") in access.ts (asserted by the test); not
  // imported so this file stays loadable by Node's test runner.
  return capabilities === null || (capabilities.has("app:panel") && capabilities.has("app:omb"));
}

/** Ports of the person's own OpenMausBot desktop app and its test instances (AGENTS.md isolation). */
export const DESKTOP_OMB_PORTS: readonly string[] = ["8799", "18799", "28799"];

/**
 * The URL the conversation embed loads: the project's own OMB from its configuration
 * (`apps.json` / `project.json`, served by the gateway), never a desktop OMB port. The gateway's page there
 * (framework/caddy/open-agent.html) opens the chat on the bot `id`.
 */
export function agentFrameUrl(projectOmb: string | undefined | null, id: string): string | null {
  if (!projectOmb) return null;
  let url: URL;
  try { url = new URL(projectOmb); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
  if (DESKTOP_OMB_PORTS.includes(url.port)) return null;
  url.pathname = "/_fyso/open-agent.html";
  url.search = new URLSearchParams({ bot: id }).toString();
  return url.href;
}
