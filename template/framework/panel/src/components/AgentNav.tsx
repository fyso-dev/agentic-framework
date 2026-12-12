import { useTranslation } from "react-i18next";
import { agentEntries, NAV_AGENT_LIMIT, type AgentState, type LiveBot } from "../lib/agents";
import { localized } from "../lib/i18n";
import { href, type Route } from "../lib/router";
import { useStore } from "../store";
import { AppIcon } from "./Icons";
import { Avatar } from "./ui";

/** The agents of this session, as the gateway's /api/omb/bots reports them (refreshed by the store). */
export function useAgents() {
  const { i18n } = useTranslation();
  const s = useStore();
  return agentEntries(s.runtimeBots.data as LiveBot[] | undefined, i18n.language);
}

/** A coloured dot and, unless `dotOnly`, the state in words. Never colour alone. */
export function AgentStatus({ state, dotOnly = false }: { state: AgentState; dotOnly?: boolean }) {
  const { t } = useTranslation();
  const label = t(`agents.state.${state}`);
  return (
    <span className={`agent-status agent-${state}`}>
      <span className="agent-dot" aria-hidden="true" />
      {dotOnly ? <span className="sr-only">{label}</span> : <span className="agent-state">{label}</span>}
    </span>
  );
}

/** The "Agentes" section of the side menu. Collapsed, only the mascot shows, named by its tooltip. */
export function AgentNavSection({ route, collapsed }: { route: Route; collapsed: boolean }) {
  const { t, i18n } = useTranslation();
  const s = useStore();
  const agents = useAgents();
  const chat = s.apps.data?.find((app) => app.id === "omb" && app.enabled);
  if (agents.length === 0 && !chat) return null;
  const shown = agents.slice(0, NAV_AGENT_LIMIT);
  const omb = s.project.data?.urls.omb;
  return (
    <div className="nav-agents" role="group" aria-label={t("agents.section")}>
      <p className="nav-heading" aria-hidden={collapsed || undefined}>{t("agents.section")}</p>
      {chat && <a href={href.app("omb")} className={`nav-agent${collapsed ? " tip-side" : ""}`}
        aria-current={route.name === "app" && route.id === "omb" ? "page" : undefined}
        {...(collapsed ? { "data-tip": localized(i18n.language, chat.name, chat.name_i18n), "aria-label": localized(i18n.language, chat.name, chat.name_i18n) } : {})}>
        <span className="nav-icon"><AppIcon name={chat.icon} size={18} /></span>
        <span className="grow nav-label" aria-hidden={collapsed || undefined}><span className="bottomnav-label">{localized(i18n.language, chat.name, chat.name_i18n) || t("agents.chatHome")}</span></span>
      </a>}
      {shown.map(({ bot, state }) => {
        const tip = `${bot.name} · ${t(`agents.state.${state}`)}`;
        return (
          <a key={bot.id} href={href.agent(bot.id)} className={`nav-agent${collapsed ? " tip-side" : ""}`}
             aria-current={route.name === "agent" && route.id === bot.id ? "page" : undefined}
             {...(collapsed ? { "data-tip": tip, "aria-label": tip } : {})}>
            <span className="nav-icon nav-agent-ava">
              <Avatar name={bot.name} omb={omb} appearance={bot} />
              <span className={`nav-agent-dot agent-${state}`} aria-hidden="true" />
            </span>
            <span className="grow nav-label" aria-hidden={collapsed || undefined}><span className="bottomnav-label">{bot.name}</span></span>
            <span className="nav-extra" aria-hidden={collapsed || undefined}><AgentStatus state={state} /></span>
          </a>
        );
      })}
      {agents.length > NAV_AGENT_LIMIT && (
        <a href={href.bots} className={`nav-more${collapsed ? " tip-side" : ""}`}
           {...(collapsed ? { "data-tip": t("agents.all"), "aria-label": t("agents.all") } : {})}>
          <span className="nav-icon nav-more-icon" aria-hidden="true">⋯</span>
          <span className="grow nav-label" aria-hidden={collapsed || undefined}>{t("agents.allCount", { count: agents.length })}</span>
        </a>
      )}
    </div>
  );
}

/** The same agents in the mobile overflow menu (the bottom bar has no room for them). */
export function AgentMenuList({ onPick }: { onPick: () => void }) {
  const { t, i18n } = useTranslation();
  const s = useStore();
  const agents = useAgents();
  const chat = s.apps.data?.find((app) => app.id === "omb" && app.enabled);
  if (agents.length === 0 && !chat) return null;
  const omb = s.project.data?.urls.omb;
  return (
    <div className="menu-agents" role="group" aria-label={t("agents.section")}>
      <span className="label">{t("agents.section")}</span>
      {chat && <a href={href.app("omb")} className="menu-agent" onClick={onPick}>
        <span className="nav-agent-ava"><AppIcon name={chat.icon} size={18} /></span>
        <span className="grow">{localized(i18n.language, chat.name, chat.name_i18n) || t("agents.chatHome")}</span>
      </a>}
      {agents.slice(0, NAV_AGENT_LIMIT).map(({ bot, state }) => (
        <a key={bot.id} href={href.agent(bot.id)} className="menu-agent" onClick={onPick}>
          <span className="nav-agent-ava"><Avatar name={bot.name} omb={omb} appearance={bot} /></span>
          <span className="grow">{bot.name}</span>
          <AgentStatus state={state} />
        </a>
      ))}
      {agents.length > NAV_AGENT_LIMIT && (
        <a href={href.bots} className="menu-agent" onClick={onPick}>{t("agents.allCount", { count: agents.length })}</a>
      )}
    </div>
  );
}
