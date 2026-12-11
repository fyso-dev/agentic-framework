import { useTranslation } from "react-i18next";
import { AgentStatus } from "../components/AgentNav";
import { Avatar } from "../components/ui";
import { agentEntries, agentFrameUrl, type LiveBot } from "../lib/agents";
import { href } from "../lib/router";
import { useStore } from "../store";

/**
 * One agent's conversation, inside the panel (#/agents/<bot id>, so a reload reopens it).
 * The frame is the project's own OpenMausBot app (apps.json `omb`, `embed: true`, D92) through
 * the gateway, the only origin the gateway lets the panel frame. The header's live state comes
 * from the roster the store re-reads from /api/omb/bots.
 *
 * OpenMausBot 0.1.141 has no URL that selects a bot in its web app, so the frame opens the app
 * and the header names the agent to pick; when OMB adds one, only `src` changes here.
 */
export function AgentFrame({ id }: Readonly<{ id: string }>) {
  const { t, i18n } = useTranslation();
  const s = useStore();
  if (s.runtimeBots.status === "loading" || s.apps.status === "loading") {
    return <main className="page"><output>{t("common.loading")}</output></main>;
  }
  const entry = agentEntries(s.runtimeBots.data as LiveBot[] | undefined, i18n.language).find(({ bot }) => bot.id === id);
  if (!entry) {
    return (
      <main className="page">
        <p role="alert">{t("agents.missing")}</p>
        <p><a href={href.bots}>{t("agents.all")}</a></p>
      </main>
    );
  }
  const app = s.apps.data?.find((item) => item.id === "omb" && item.enabled && item.embed);
  const src = agentFrameUrl(app?.url);
  const { bot, state } = entry;
  return (
    <main className="app-page agent-page">
      <header className="agent-head">
        <span className="nav-agent-ava"><Avatar name={bot.name} omb={s.project.data?.urls.omb} appearance={bot} /></span>
        <h1 className="agent-name">{bot.name}</h1>
        <AgentStatus state={state} />
        {bot.title && <span className="agent-title">{bot.title}</span>}
        <span className="grow" />
        <a className="btn btn-sm btn-soft" href={href.nativeBot(bot.id)}>{t("agents.settings")}</a>
      </header>
      {src ? <>
        <p className="agent-hint">{t("agents.pickHint", { name: bot.name })}</p>
        <iframe className="app-frame agent-frame" title={t("agents.frameTitle", { name: bot.name })} src={src}
                allow="clipboard-read; clipboard-write; microphone" />
      </> : <p role="alert" className="agent-hint">{t("agents.noEmbed")}</p>}
    </main>
  );
}
