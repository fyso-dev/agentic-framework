import { useTranslation } from "react-i18next";
import { AgentStatus } from "../components/AgentNav";
import { IconBack } from "../components/Icons";
import { Avatar } from "../components/ui";
import { usePageAccess } from "../lib/access";
import { agentEntries, agentFrameUrl, type LiveBot } from "../lib/agents";
import { useBeside } from "../lib/besidePages";
import { desktopHost } from "../lib/desktopHost";
import { pageKey, useExtensionVisibility } from "../lib/extensionVisibility";
import { localized } from "../lib/i18n";
import { href } from "../lib/router";
import type { Theme } from "../lib/theme";
import { useStore } from "../store";
import { ExtensionPage } from "./ExtensionPage";

/**
 * One agent's conversation, inside the panel (#/agents/<bot id>, so a reload reopens it).
 * The frame is the project's own OpenMausBot app (apps.json `omb`, `embed: true`, D92) through
 * the gateway, the only origin the gateway lets the panel frame. The header's live state comes
 * from the roster the store re-reads from /api/omb/bots.
 *
 * OpenMausBot 0.1.141 has no URL that selects a bot in its web app, so the frame opens the app
 * and the header names the agent to pick; when OMB adds one, only `src` changes here.
 *
 * Extension pages with `beside: agent` (D124) get a button in the header and open as a column
 * next to the conversation, under the same visibility and permission as their menu entries.
 */
export function AgentFrame({ id, theme }: Readonly<{ id: string; theme: Theme }>) {
  const { t, i18n } = useTranslation();
  const s = useStore();
  const extensions = s.extensions.data ?? [];
  const canOpen = usePageAccess();
  const shown = useExtensionVisibility(extensions, !s.mock);
  const pages = extensions.flatMap((ext) => (ext.pages ?? [])
    .filter((page) => page.beside === "agent" && canOpen(pageKey(ext.id, page.id)) && shown(ext.id, page.id, !!page.visible))
    .map((page) => ({ key: pageKey(ext.id, page.id), extensionId: ext.id, pageId: page.id, name: localized(i18n.language, page.name, page.name_i18n) })));
  const beside = useBeside(pages.map((page) => page.key));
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
  const open = pages.find((page) => page.key === beside.open);
  const edge = pages.find((page) => page.key === beside.edge);
  const edgeLabel = edge && t(open ? "agents.hideBeside" : "agents.showBeside", { name: edge.name });
  return (
    <main className="app-page agent-page">
      <header className={desktopHost() ? "agent-head in-desktop-app" : "agent-head"}>
        <span className="nav-agent-ava"><Avatar name={bot.name} omb={s.project.data?.urls.omb} appearance={bot} /></span>
        <h1 className="agent-name">{bot.name}</h1>
        <AgentStatus state={state} />
        {bot.title && <span className="agent-title">{bot.title}</span>}
        <span className="grow" />
        {src && pages.map((page) => (
          <button key={page.key} type="button" className="btn btn-sm btn-soft agent-beside-toggle" aria-expanded={page === open}
                  title={t(page === open ? "agents.hideBeside" : "agents.showBeside", { name: page.name })} onClick={() => beside.toggle(page.key)}>
            {page.name}
          </button>
        ))}
        <a className="btn btn-sm btn-soft" href={href.nativeBot(bot.id)}>{t("agents.settings")}</a>
      </header>
      {src ? <>
        <p className="agent-hint">{t("agents.pickHint", { name: bot.name })}</p>
        {/* The wrapper is always there: moving the chat's iframe in the tree would reload it. */}
        <div className={edge && (open ? "agent-split" : "agent-split is-collapsed")}>
          <iframe className="app-frame agent-frame" title={t("agents.frameTitle", { name: bot.name })} src={src}
                  allow="clipboard-read; clipboard-write; microphone" />
          {edge && <button type="button" className="agent-beside-edge" aria-expanded={!!open} aria-label={edgeLabel} title={edgeLabel}
                           onClick={() => beside.toggle(edge.key)}><IconBack /></button>}
          {open && <ExtensionPage key={open.key} extensionId={open.extensionId} pageId={open.pageId} theme={theme} beside />}
        </div>
      </> : <p role="alert" className="agent-hint">{t("agents.noEmbed")}</p>}
    </main>
  );
}
