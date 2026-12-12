// Connectors tab of the bot detail: everything the bot may use, as cards.
// Three native sources, one vocabulary:
//  - project tools (Dagu MCP through cwd = ${FYSO_ROOT}) → team.yaml draft
//  - MCP servers (ToolScope selectors)                   → team.yaml draft
//  - Composio apps (fyso-app-access plan/apply)          → applied on save
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { connectors, type AppCatalog, type ConnectedApps, type NativeServer } from "../api/connectors";
import type { RuntimeBot } from "../api/types";
import { selectServer, type ToolScope } from "../lib/connector-access";
import { appConnectors, mcpConnectors, type AppGrant, type AppLevel, type ConnectorInventory } from "../lib/connector-catalog";
import { useCapability } from "../lib/access";
import { href } from "../lib/router";
import { base64Utf8 } from "../lib/team";
import { useDaguAction } from "../lib/useDaguAction";
import { useStore } from "../store";
import { ConnectorLogo } from "./ConnectorLogo";
import { IconClose, IconEye, IconFlow, IconPencil, IconPlus, IconShieldCheck } from "./Icons";

export type Level = AppLevel;
type Profile = AppGrant & { botId: string; revision: string };

export function useMcpInventory(scope: ToolScope | undefined, runtime: RuntimeBot | undefined, projectTools: boolean) {
  const s = useStore();
  const canRead = useCapability("action:connectors:read");
  const inventory = useDaguAction<ConnectorInventory>(s.backend, "fyso-bot-architect", "RESULT");
  const [native, setNative] = useState<NativeServer[]>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setNative(undefined); setFailed(false);
    if (!canRead) { inventory.reset(); return; }
    if (s.mock) { setNative([]); return; }
    void connectors.servers().then((r) => { if (active) setNative(r.servers); }).catch(() => { if (active) setFailed(true); });
    void inventory.start({ OP: "connections" });
    return () => { active = false; };
  }, [canRead, s.mock, inventory.start, inventory.reset]);

  return {
    rows: mcpConnectors({ inventory: canRead && inventory.phase === "ok" ? inventory.output : undefined,
      servers: canRead ? native : undefined, scope, bot: runtime ?? { id: "" }, projectTools }),
    loading: canRead && (inventory.phase === "running" || (!native && !failed)),
    failed: canRead && (failed || inventory.phase === "failed" || inventory.phase === "ok" && !inventory.output),
  };
}

/** Composio app grants of one live bot, plus the project's catalog and accounts. */
export function useAppAccess(botId: string | undefined) {
  const s = useStore();
  const canRead = useCapability("action:connectors:read");
  const action = useDaguAction<Profile & { planId?: string; applied?: boolean }>(s.backend, "fyso-app-access", "RESULT");
  const generation = useRef(0);
  const [profile, setProfile] = useState<Profile>();
  const [data, setData] = useState<{ catalog?: AppCatalog; accounts?: ConnectedApps }>();
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const current = ++generation.current;
    setProfile(undefined);
    if (botId && !s.mock && canRead) void action.start({ OP: "read", BOT_ID: botId }).then((r) => { if (current === generation.current && r) setProfile(r); });
    return () => { generation.current++; };
  }, [botId, s.mock, canRead]);

  useEffect(() => {
    setData(undefined); setFailed(false);
    if (!canRead) return;
    if (s.mock) { setData({ catalog: { configured: false, cards: [], source: "mock" }, accounts: { configured: false, services: {} } }); return; }
    let active = true;
    void Promise.allSettled([connectors.catalog(), connectors.connected()]).then(([catalog, accounts]) => {
      if (!active) return;
      setFailed(catalog.status === "rejected" || accounts.status === "rejected");
      setData({
        catalog: catalog.status === "fulfilled" ? catalog.value : undefined,
        accounts: accounts.status === "fulfilled" ? accounts.value : undefined,
      });
    });
    return () => { active = false; };
  }, [s.mock, canRead, revision]);

  useEffect(() => {
    if (!canRead || s.mock) return;
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [canRead, s.mock]);

  const rows = appConnectors(canRead ? data?.catalog : undefined, canRead ? data?.accounts : undefined, canRead ? profile : undefined)
    .filter((row) => row.capability.explicit || row.available);
  const bySlug = new Map(rows.map((row) => [row.slug, row]));

  /** Plan and apply in one step; the unified Save calls this. */
  const save = async (changes: Record<string, Level>): Promise<boolean> => {
    if (!Object.keys(changes).length) return true;
    if (!profile || !botId || !canRead || Object.entries(changes).some(([slug, level]) => level !== "off" && !bySlug.get(slug)?.available)) return false;
    const current = generation.current;
    const plan = await action.start({ OP: "plan", BOT_ID: botId, REVISION: profile.revision, CHANGES_B64: base64Utf8(JSON.stringify(changes)) });
    if (current !== generation.current || !plan?.planId) return false;
    const applied = await action.start({ OP: "apply", PLAN_ID: plan.planId });
    if (current !== generation.current || !applied?.applied) return false;
    const fresh = await action.start({ OP: "read", BOT_ID: botId });
    if (current !== generation.current) return false;
    setProfile(fresh);
    return true;
  };

  return {
    profile, data, failed: failed || action.phase === "failed", busy: action.phase === "running",
    rows, level: (slug: string) => bySlug.get(slug)?.capability.level ?? "off",
    save,
  };
}
export type AppAccess = ReturnType<typeof useAppAccess>;

type Card = {
  key: string; label: string; sub: string; logo: React.ReactNode; dim?: boolean;
  control: React.ReactNode; remove?: () => void; removeTip: string;
};

export function BotAccess({ scope, onScope, uses, onUses, usesLocked, runtime, botExists, apps, appChanges, onAppChange, mcp }: {
  scope: ToolScope | undefined; onScope: (scope: ToolScope) => void;
  uses: boolean; onUses: (on: boolean) => void; usesLocked: boolean;
  runtime?: RuntimeBot; botExists: boolean;
  apps: AppAccess; appChanges: Record<string, Level>; onAppChange: (slug: string, level: Level) => void;
  mcp: ReturnType<typeof useMcpInventory>;
}) {
  const { t } = useTranslation();
  const [picker, setPicker] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!picker) return;
    const close = (e: MouseEvent) => { if (!pickerRef.current?.contains(e.target as Node)) setPicker(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPicker(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [picker]);

  const appLevel = (slug: string) => appChanges[slug] ?? apps.level(slug);
  const canEditApps = !!apps.profile && !apps.busy;
  const cards: Card[] = [];
  const add: { key: string; label: string; logo: React.ReactNode; onAdd: () => void }[] = [];
  const full = (partial = false) => (
    <span className={`bd-full${partial ? " is-partial" : ""}`} data-tip={t(partial ? "detail.access.partial" : "detail.access.fullTip")} tabIndex={0}>
      <IconShieldCheck size={16} />{t(partial ? "detail.access.partialShort" : "detail.access.full")}
    </span>
  );

  if (uses) cards.push({
    key: "project", label: t("detail.projectTools"), sub: t("detail.projectToolsSub"),
    logo: <span className="bd-logo bd-logo-flow"><IconFlow size={22} /></span>, control: full(),
    remove: usesLocked ? undefined : () => onUses(false), removeTip: usesLocked ? t("form.workflowsLocked") : t("detail.removeAccess"),
  });
  else add.push({ key: "project", label: t("detail.projectTools"), logo: <span className="bd-logo bd-logo-flow"><IconFlow size={22} /></span>, onAdd: () => onUses(true) });

  for (const row of mcp.rows) {
    const access = row.capability.access;
    const label = row.label === row.name ? row.label : `${row.label} (${row.name})`;
    if (access !== "none") cards.push({
      key: row.id, label, sub: t(`botConnectors.status.${row.connection.status}`), dim: !row.connection.available,
      logo: <ConnectorLogo label={row.label} />, control: full(access === "some"),
      remove: () => onScope(selectServer(scope, row.name, false)), removeTip: t("detail.removeAccess"),
    });
    else if (row.capability.selectable) add.push({ key: row.id, label, logo: <ConnectorLogo label={row.label} />, onAdd: () => onScope(selectServer(scope, row.name, true)) });
  }

  for (const app of apps.rows) {
    const { slug, label } = app;
    const level = appLevel(slug), logo = <ConnectorLogo logo={app.logo} label={label} />;
    if (level !== "off") cards.push({
      key: app.id, label, sub: t(app.available ? "detail.appSub" : `connectors.${app.status}`), logo, dim: !app.available,
      control: (
        <div className="bd-seg" role="group" aria-label={t("botConnectors.appAccess", { name: label })}>
          <button type="button" aria-pressed={level === "read"} disabled={!canEditApps || !app.available} onClick={() => onAppChange(slug, "read")} data-tip={t("detail.access.readTip")}><IconEye size={16} />{t("detail.access.read")}</button>
          <button type="button" aria-pressed={level === "write"} disabled={!canEditApps || !app.available} onClick={() => onAppChange(slug, "write")} data-tip={t("detail.access.writeTip")}><IconPencil size={16} />{t("detail.access.write")}</button>
        </div>
      ),
      remove: canEditApps ? () => onAppChange(slug, "off") : undefined, removeTip: t("detail.removeAccess"),
    });
    else if (canEditApps && app.available) add.push({ key: app.id, label, logo, onAdd: () => onAppChange(slug, "read") });
  }

  return (
    <div className="bd-panel">
      {(mcp.failed || apps.failed) && <p role="alert" className="field-err" style={{ marginBottom: 12 }}>{t(mcp.failed ? "botConnectors.failed" : "botConnectors.permissionsFailed")}</p>}
      {apps.data?.accounts?.credentialStore === "unavailable" && <p role="alert" className="hint">{t("connectors.failed.accounts")}</p>}
      {apps.data?.accounts?.inventoryComplete === false && <p role="status" className="hint">{t("connectors.partialAccounts")}</p>}
      <div className="bd-cgrid" aria-busy={mcp.loading}>
        {cards.map((c) => (
          <div key={c.key} className={`bd-ccard${c.dim ? " is-dim" : ""}`}>
            <button type="button" className="bd-ib bd-rm danger tip-r" aria-label={`${c.removeTip}: ${c.label}`} data-tip={c.removeTip} disabled={!c.remove} onClick={c.remove}><IconClose size={16} /></button>
            <div className="bd-ccard-head">
              {c.logo}
              <div style={{ minWidth: 0 }}>
                <h4 className="ellipsis">{c.label}</h4>
                <p className="ellipsis">{c.sub}</p>
              </div>
            </div>
            {c.control}
          </div>
        ))}
        <div className="bd-addwrap" ref={pickerRef}>
          <button type="button" className="bd-addcard" aria-expanded={picker} aria-label={t("detail.addAccess")} data-tip={t("detail.addAccess")} onClick={() => setPicker((v) => !v)}>
            <IconPlus size={22} />
          </button>
          {picker && (
            <div className="bd-pop" role="dialog" aria-label={t("detail.addAccess")}>
              {add.map((item) => (
                <button key={item.key} type="button" className="bd-app" aria-label={item.label} data-tip={item.label} onClick={() => { item.onAdd(); setPicker(false); }}>{item.logo}</button>
              ))}
              <a className="bd-app" href={href.connectors} aria-label={t("detail.connectNew")} data-tip={t("detail.connectNew")}><span className="bd-logo bd-logo-new"><IconPlus size={20} /></span></a>
            </div>
          )}
        </div>
      </div>
      {mcp.loading && <p role="status" className="hint" style={{ marginTop: 12 }}>{t("common.loading")}</p>}
      {!botExists || !runtime ? <p className="hint" style={{ marginTop: 12 }}>{t("botConnectors.saveBotFirst")}</p>
        : apps.data?.accounts?.configured === false && apps.data.accounts.credentialStore !== "unavailable" && <p className="hint" style={{ marginTop: 12 }}>{t("connectors.setupRequired")}</p>}
    </div>
  );
}
