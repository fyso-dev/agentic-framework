import type { AppCatalog, ConnectedApps, NativeServer, Probe } from "../api/connectors";
import { directMcp } from "../api/connectors";
import { accountConnectionState, appConnectionState } from "./app-connection-state";
import { accessFor, type ToolScope } from "./connector-access";

export type ConnectorInventory = { servers: { name: string; sources: string[]; enabled: boolean | null }[] };
export type AppLevel = "off" | "read" | "write";
export type AppGrant = {
  composio: boolean;
  connectorScopes: { apps: Record<string, "read" | "write"> } | null;
  connectorTools: Record<string, { tools: "*" | string[] }> | null;
};

export function sameMcpEndpoint(left?: string, right?: string) {
  return !!left && !!right && left.replace(/\/$/, "") === right.replace(/\/$/, "");
}

// The native listing exposes only the name of the project registration marker.
const projectRegistration = /^FYSO_PROJECT_MCP_[0-9A-F]{64}$/;

export function mcpConnectors({
  inventory, servers, probes, scope, bot, projectTools = false,
}: {
  inventory?: ConnectorInventory;
  servers?: NativeServer[];
  probes?: Record<string, Probe>;
  scope?: ToolScope;
  bot?: { id: string; mcpServers?: string[] | null };
  projectTools?: boolean;
}) {
  const declarations = new Map(inventory?.servers.map((entry) => [entry.name, entry.sources]));
  const native = new Map(servers?.map((server) => [server.name, server]));
  const names = new Set([...declarations.keys(), ...native.keys()]);
  for (const selector of [...scope?.allow ?? [], ...scope?.deny ?? []]) {
    const name = /^mcp:([^:]+):/.exec(selector)?.[1];
    if (name) names.add(name);
  }
  return [...names].map((name) => {
    const server = native.get(name);
    const sources = declarations.get(name) ?? [];
    const declared = sources.some((source) => source !== "omb" && source !== "project/omb-mcp.json");
    const registered = server?.envKeys?.some((key) => projectRegistration.test(key)) === true;
    const conflict = declared && !!server && !registered;
    const projectManaged = declared || registered;
    const editable = !!server && !projectManaged && sources.includes("project/omb-mcp.json");
    const preset = server && directMcp.find((item) => sameMcpEndpoint(server.url, item.url));
    const probe = server && !conflict ? probes?.[name] : undefined;
    const blocked = !!server && (!!server.managedBy ||
      !!bot && (!!server.bot && server.bot !== bot.id || !!bot.mcpServers && !bot.mcpServers.includes(name)));
    // A successful manual probe does not clear OMB's cached startup failure.
    const failedStartup = bot ? server?.offFor?.includes(bot.id) : !!server?.offFor?.length;
    const needsAuth = server?.auth === "required" || server?.auth === "needs-sign-in" || probe?.auth === "required";
    const status = conflict ? "nameConflict"
      : blocked ? "blocked"
      : !server ? !servers ? "unverified" : projectManaged ? "declaredUnavailable" : "unavailable"
      : !server.enabled ? "disabled"
      : needsAuth ? "needsAuthorization"
      : failedStartup ? "startupFailed"
      : probe?.ok === false ? "unavailable"
      : "enabled";
    return {
      id: `mcp:${name}`, name, label: preset ? preset.label : name, projectManaged, editable, conflict, server, probe,
      connection: { status, available: status === "enabled" },
      capability: {
        access: accessFor(scope, name),
        selector: `mcp:${name}:*`,
        selectable: status === "enabled" || status === "declaredUnavailable" && projectTools,
      },
    };
  }).sort((a, b) => a.label.localeCompare(b.label));
}

export function appConnectors(catalog?: AppCatalog, accounts?: ConnectedApps, grant?: AppGrant) {
  const cards = new Map(catalog?.cards.map((card) => [card.slug, card]));
  const names = new Set([
    ...cards.keys(), ...Object.keys(accounts?.services ?? {}),
    ...Object.keys(grant?.connectorScopes?.apps ?? {}), ...Object.keys(grant?.connectorTools ?? {}),
  ]);
  return [...names].map((slug) => {
    const card = cards.get(slug);
    const state = accounts?.services[slug];
    const status = appConnectionState(catalog, accounts, slug);
    const connections = [...new Map(state?.accounts?.map((account) => [account.id, account])).values()]
      .map((account) => ({ ...account, state: accountConnectionState(account.status) }));
    const tools = grant?.connectorTools?.[slug]?.tools;
    const scoped = grant?.connectorScopes?.apps[slug];
    const level: AppLevel = grant?.composio && (!grant.connectorScopes || scoped) && (!grant.connectorTools || tools)
      ? scoped ?? "write" : "off";
    return {
      id: `composio:${slug}`, slug, label: card?.label ?? slug, logo: card?.logo, status, connections,
      available: status === "connected",
      saved: !!connections.length || !!state?.pending || !!scoped || !!tools,
      capability: { level, tools, explicit: !!scoped || !!tools },
    };
  });
}

export function hasNewAppAuthorization(
  app: ReturnType<typeof appConnectors>[number] | undefined, previousActiveIds: readonly string[], alias: string,
) {
  return !!app?.available && app.connections.some((account) => account.state === "accountActive"
    && !previousActiveIds.includes(account.id) && (!alias || account.alias?.toLowerCase() === alias.toLowerCase()));
}

export function mcpManagement(
  connector: ReturnType<typeof mcpConnectors>[number], permissions: { test: boolean; manage: boolean; authorize: boolean },
) {
  const { server, projectManaged, editable, conflict } = connector;
  return {
    test: !!server && !conflict && permissions.test,
    authorize: !projectManaged && !!server?.type && permissions.authorize,
    toggle: editable && permissions.manage && (!!server?.enabled || permissions.test),
    remove: editable && permissions.manage,
  };
}
