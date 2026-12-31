// In-memory backend for development and screenshots (VITE_MOCK=1 or ?mock[=scenario]).
// Fixtures follow docs/panel-contract.md exactly; runs move through Dagu's status labels
// with simulated delays.
//
// Scenarios: ready (default) · failed · first · empty · applyfail
import { DAGS, type App, type Backend, type Extension, type Engine, type Marketplace, type MarketplaceEntry, type Plan, type Project, type Run, type SetupCheck, type SkillCatalog, type ThirdPartySkill } from "./types";
import type { Observation, Usage } from "./observability";
import { fromBase64Utf8, listedBots, parseTeam, readBots } from "../lib/team";

export type Scenario = "ready" | "failed" | "first" | "empty" | "applyfail";

const PROJECT: Project = {
  name: "Foo project",
  slug: "foo-project",
  env: "local",
  engine: "claude",
  urls: { dagu: "http://dagu.localhost:8400", omb: "http://omb.localhost:8400" },
  framework: { commit: "58f57cf", src: "https://github.com/fyso-dev/agentic-framework.git" },
  brand: {
    name: "Foo project", accent: "#6e1fff", font: "fyso", radius: "soft", icon: null, loginBackground: null,
    defaults: { name: "Foo project", accent: "#6e1fff", font: "fyso", radius: "soft" },
  },
};

const TEAM = `# This project's bots, in OpenMausBot's native team file format (PLAN §5).
# Fine-tune instructions and memory in OpenMausBot; structure lives here (PLAN D13).
version: 1

defaults:
  computer: "off"
  cwd: \${FYSO_ROOT}            # loads .mcp.json (Dagu MCP) from the project root

bots:
  # OpenMausBot's default bot; listed so export → apply round-trips cleanly.
  - name: MausBot
    chief: true
    model: claude/claude-sonnet-5
    approval: full

  - name: Workflow Architect
    title: Designs and fixes automations
    model: claude/claude-sonnet-5
    approval: full             # writes workflows through the Dagu MCP without asking
    soul: { file: \${FYSO_ROOT}/framework/bots/souls/workflow-architect.md }

  - name: Run Operator
    title: Watches runs, explains failures, retries
    model: claude/claude-haiku-4-5
    approval: ask
    soul: { file: \${FYSO_ROOT}/framework/bots/souls/run-operator.md }

  - name: Dispatcher
    title: Assigns deliveries to drivers by zone
    model: claudeApi/claude-sonnet-5
    approval: ask
    soul: |
      ## Role
      You assign the day's deliveries to drivers, by zone.

      ## Rules
      - Read the delivery list through the Dagu workflows; never edit them.
      - When a zone has no driver, say so and stop.
    skills:
      - dagu-workflows
`;

const EMPTY_TEAM = `# This project's bots, in OpenMausBot's native team file format (PLAN §5).
version: 1

defaults:
  computer: "off"
  cwd: \${FYSO_ROOT}

bots:
  - name: MausBot
    chief: true
    model: claude/claude-sonnet-5
    approval: full
`;

/** A local draft with two unapplied changes (one changed bot, one new bot). */
const DRAFT = TEAM.replace(
  "model: claude/claude-haiku-4-5\n    approval: ask",
  "model: claude/claude-sonnet-5\n    approval: ask",
) + `
  - name: Driver Desk
    title: Answers drivers on the road
    model: claude/claude-haiku-4-5
    soul: |
      ## Role
      You answer drivers on the road. Short answers.
`;

const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-sonnet-5", "claude-haiku-4-5"];

/** Desktop and CLI agents as `agent-connect.cjs status` reports them on the Dagu host. */
const AGENTS = [
  { id: "claude-desktop", label: "Claude Desktop", desktop: true, found: true },
  { id: "codex", label: "Codex (app and CLI)", desktop: true, found: true },
  { id: "claude-code", label: "Claude Code (CLI)", desktop: false, found: false },
];

function engines(scenario: Scenario): Engine[] {
  return [
    { id: "claude", label: "Claude", kind: "subscription", ok: true, models: CLAUDE_MODELS },
    { id: "claudeApi", label: "Claude", kind: "api", ok: true, models: CLAUDE_MODELS },
    {
      id: "codex", label: "Codex", kind: "subscription", ok: scenario !== "failed",
      models: ["gpt-5.5-codex", "gpt-5.5"], fixHint: "codex login --device-auth",
    },
  ];
}

function extensions(scenario: Scenario): Extension[] {
  if (scenario === "empty") return [];
  return [
    {
      id: "sample", src: "gh:fyso/ext-sample", version: "v1.2.0", apps: ["sample"],
      secrets: [
        {
          name: "SAMPLE_TOKEN", description: "Token de ejemplo", description_i18n: { en: "Sample token" },
          required: true, set: scenario !== "failed",
        },
        { name: "SAMPLE_WEBHOOK", required: false, set: false },
      ],
      mcpServers: ["sample"], workflows: ["ext-sample-report"], skills: ["sample-ops"],
    },
  ];
}

// Third-party skills (D64): one confirmed, one waiting for review; installs land in "review".
const SKILL_MD = "---\nname: brand-guidelines\ndescription: Demonstration skill for panel review.\nlicense: Apache-2.0\n---\n\n# Demo skill\n\nThis is fictional content used to test the panel review flow.\n";
const mockSkill = (name: string, state: ThirdPartySkill["state"], warnings: string[] = []): ThirdPartySkill => ({
  name, description: name === "pdf-forms" ? "Fills PDF forms." : "Applies the brand colors and typography.", src: "gh:anthropics/skills",
  path: `skills/${name}`, commit: "2c5958ecac7cee2b583967a2c4981d0f4a75c579", license: "Apache-2.0", licenseFile: "LICENSE.txt", licenseTitle: "Apache License",
  sha256: "10067cdd9be9cd5d97c741fc6e25830135afa0e11cc71e567b75763e26d08799", files: 2, installedAt: "2026-11-11T12:00:00.000Z",
  scan: { at: "2026-11-11T12:00:01.000Z", warnings }, review: state === "ready" ? { at: "2026-11-11T12:05:00.000Z" } : null, state, bots: [],
});

function marketplace(installed: Set<string>, versions: Map<string, string>): Marketplace {
  const entries: Omit<MarketplaceEntry, "installed" | "version" | "update">[] = [
    {
      id: "sample", src: "gh:fyso/ext-sample", catalog: "Fyso", name: "Ejemplo", name_i18n: { en: "Sample" },
      description: "Sitio estático de ejemplo", description_i18n: { en: "Sample static site" }, tags: ["demo"], latest: "v1.3.0",
    },
    {
      id: "netbird", src: "gh:fyso/fyso-ext-netbird", catalog: "Fyso", name: "NetBird",
      description: "Red privada entre hosts", description_i18n: { en: "Private network between hosts" },
      tags: ["network", "multi-host"], homepage: "https://netbird.io", latest: "v0.4.1",
    },
    {
      id: "metabase", src: "gh:acme/fyso-ext-metabase", catalog: "Acme", name: "Metabase",
      description: "Tableros sobre los datos del proyecto", description_i18n: { en: "Dashboards over project data" },
      tags: ["data"], latest: null,
    },
  ];
  return {
    collectedAt: new Date().toISOString(),
    catalogs: [{ source: "gh:fyso-dev/fyso-extensions", name: "Fyso" }, { source: "gh:acme/fyso-catalog", name: "Acme" }],
    extensions: entries.map((e) => {
      const version = versions.get(e.id) ?? null;
      const on = installed.has(e.id);
      return { ...e, installed: on, version, update: on && !!e.latest && version !== e.latest };
    }),
  };
}

function apps(scenario: Scenario): App[] {
  const framework: App[] = [
    {
      id: "dagu", name: "Automatizaciones", name_i18n: { es: "Automatizaciones", en: "Automations" },
      description: "Flujos de trabajo y ejecuciones", description_i18n: { en: "Workflows and runs" },
      icon: "workflow", url: PROJECT.urls.dagu, group: "framework", enabled: true, embed: true,
    },
    {
      id: "omb", name: "Chat de agentes", name_i18n: { es: "Chat de agentes", en: "Agent chat" },
      description: "Conversaciones con los agentes", description_i18n: { en: "Conversations with the agents" },
      icon: "chat", url: PROJECT.urls.omb, group: "framework", enabled: true, embed: true,
      accessNote: "Login del proyecto; no requiere código de emparejamiento",
      accessNote_i18n: { en: "Project login; no pairing code required" },
    },
  ];
  if (scenario === "empty") return framework;
  return [
    ...framework,
    {
      id: "drivers", name: "Choferes", name_i18n: { en: "Drivers" }, description: "Legajos y turnos",
      description_i18n: { en: "Records and shifts" }, icon: "users", url: "http://drivers.localhost:8400",
      group: "project", enabled: true,
    },
    {
      id: "deliveries", name: "Entregas", name_i18n: { en: "Deliveries" }, description: "Seguimiento por zona",
      description_i18n: { en: "Tracking by zone" }, icon: "truck", url: "http://deliveries.localhost:8400",
      group: "project", enabled: true,
    },
    {
      id: "reports", name: "Reportes", name_i18n: { en: "Reports" }, description: "Resumen semanal",
      description_i18n: { en: "Weekly summary" }, icon: "chart", url: "http://reports.localhost:8400",
      group: "project", enabled: false,
    },
    {
      id: "sample", name: "Ejemplo", name_i18n: { en: "Sample" }, description: "Extensión de ejemplo",
      description_i18n: { en: "Sample extension" }, icon: "puzzle", url: "http://sample.localhost:8400",
      group: "extension", enabled: true,
    },
  ];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

type MockRun = {
  dag: string;
  id: string;
  createdAt: number;
  duration: number;
  outcome: "succeeded" | "failed" | "aborted";
  error?: string;
  outputs: () => Record<string, unknown>;
  onDone?: () => void;
  done?: boolean;
  /** Runs that exist before the page loads. */
  past?: { startedAt: string; finishedAt: string };
};

/** OMB-like plan lines (prose, English), from comparing two team files by bot name. */
function planFor(applied: string, proposed: string): Plan {
  const before = new Map(readBots(parseTeam(applied)).map((b) => [b.name, b]));
  const after = readBots(parseTeam(proposed));
  const plan: string[] = [];
  let created = 0, changed = 0, unchanged = 0;
  for (const bot of after) {
    const old = before.get(bot.name);
    before.delete(bot.name);
    if (!old) {
      created++;
      plan.push(`bot "${bot.name}": create (${bot.model} · Ask · computer off)`);
      continue;
    }
    const parts: string[] = [];
    if (old.model !== bot.model) parts.push(`model ${old.model} → ${bot.model}`);
    if (old.title !== bot.title) parts.push(`title "${old.title}" → "${bot.title}"`);
    if (JSON.stringify(old.soul) !== JSON.stringify(bot.soul)) parts.push("soul changed");
    if (parts.length === 0 && old.fingerprint !== bot.fingerprint) parts.push("settings changed");
    if (parts.length) {
      changed++;
      plan.push(`bot "${bot.name}": update ${parts.join("; ")}`);
    } else unchanged++;
  }
  for (const name of before.keys()) plan.push(`bot "${name}": not in file (kept)`);
  return { plan, created, changed, unchanged, deleted: 0, warnings: [] };
}


// Sample observability snapshot (docs/observability.md). "ready" declares an account pool; every other
// scenario is the same snapshot without one, so both layouts of the screen can be checked.
const usage = (turns: number, input: number, output: number, equiv: number | null, api: number | null = null): Usage => ({
  turns, input, output, cachedInput: Math.round(input * 0.6), reasoning: null, apiReportedUsd: api, subscriptionEquivalentUsd: equiv,
  estimatedApiUsd: null, unclassifiedUsd: null, missingCost: 0, missingTokens: 0,
});
function mockObservation(pool: boolean): Observation {
  const now = Date.now(), today = new Date(now).toISOString().slice(0, 10), from = `${today.slice(0, 7)}-01`;
  const at = (hours: number) => new Date(now + hours * 3600_000).toISOString();
  const days: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${today}T00:00:00Z`); t += 86400000) days.push(new Date(t).toISOString().slice(0, 10));
  const daily = days.flatMap((day, i) => [
    { day, bot: "MausBot", model: "claude-sonnet-5", engine: "claude", ...usage(6 + (i % 4), 42000 + i * 900, 5200 + i * 70, 0.9 + i * 0.02) },
    { day, bot: "Run Operator", model: "claude-haiku-4-5", engine: "claude", ...usage(3 + (i % 3), 15000 + i * 300, 1800, 0.2) },
    ...(i % 2 ? [{ day, bot: "Dispatcher", model: "gpt-5.5", engine: "codex", ...usage(2, 9000, 1100, null, 0.31) }] : []),
  ]);
  const sum = (key: keyof Usage) => daily.reduce<number>((n, r) => n + ((r[key] as number | null) ?? 0), 0);
  const totals = usage(sum("turns"), sum("input"), sum("output"), sum("subscriptionEquivalentUsd"), sum("apiReportedUsd"));
  const window = (instanceId: string, engine: string, name: "fiveHour" | "weekly", usedPercent: number | null, hours: number) =>
    ({ instanceId, engine, plan: engine === "claude" ? "max" : "pro", window: name, usedPercent, resetsAt: usedPercent === null ? null : at(hours), checkedAt: at(-0.05) });
  const subscription = pool
    ? [window("acct-work-claude", "claude", "fiveHour", 34, 2.5), window("acct-work-claude", "claude", "weekly", 61, 70),
      window("acct-home-claude", "claude", "fiveHour", 86, 1.2), window("acct-home-claude", "claude", "weekly", 48, 98)]
    : [window("claude", "claude", "fiveHour", 34, 2.5), window("claude", "claude", "weekly", 61, 70),
      window("codex", "codex", "fiveHour", null, 0), window("codex", "codex", "weekly", 12, 120)];
  const base: Observation = {
    version: 2, collectedAt: at(-0.03), from, to: today,
    sources: { ledger: "ok", traces: "ok", harness: "ok", subscription: "ok", runs: "ok" }, warnings: [], invalidRows: 0,
    coverage: { tracesTruncated: false, runsTruncated: false },
    usage: { totals, groups: [] }, daily, subscription,
    traces: [
      { id: "tr-1", startedAt: now - 40 * 60_000, durationMs: 48_000, running: false, bots: [{ id: "mausbot", name: "MausBot" }], steps: 6, tools: 4, errors: 0, usageStatus: "complete", usage: usage(6, 38000, 4100, 0.8) },
      { id: "tr-2", startedAt: now - 3 * 3600_000, durationMs: 21_000, running: false, bots: [{ id: "dispatcher", name: "Dispatcher" }], steps: 3, tools: 2, errors: 1, usageStatus: "complete", usage: usage(2, 9000, 1100, null, 0.31) },
    ],
    runs: [],
    pricing: { checkedAt: "2026-11-30", sources: [], project: false, priced: 0 },
    alerts: [],
  };
  if (!pool) return base;
  return {
    ...base,
    usage: { ...base.usage, byAccount: {
      "work-claude": usage(184, 1_240_000, 151_000, 28.4), "home-claude": usage(41, 260_000, 30_500, 6.1),
      "biz-codex": usage(22, 198_000, 24_200, null, 4.65),
    } },
    accounts: [
      { id: "work-claude", engine: "claude", kind: "subscription", origin: "local", priority: 1, status: "active",
        fiveHour: { usedPercent: 34, resetsAt: at(2.5) }, weekly: { usedPercent: 61, resetsAt: at(70) }, monthUsd: null,
        cap: { fiveHour: 80, weekly: 85 }, resetsAt: at(2.5) },
      { id: "home-claude", engine: "claude", kind: "subscription", origin: "default", priority: 2, status: "overCap",
        fiveHour: { usedPercent: 86, resetsAt: at(1.2) }, weekly: { usedPercent: 48, resetsAt: at(98) }, monthUsd: null,
        cap: { fiveHour: 80 }, resetsAt: at(1.2) },
      { id: "team-claude", engine: "claude", kind: "subscription", origin: "biz", priority: 3, status: "signedOut",
        fiveHour: null, weekly: null, monthUsd: null, cap: { fiveHour: 90, weekly: 90 }, resetsAt: null },
      { id: "biz-codex", engine: "codex", kind: "api", origin: "biz", priority: 1, status: "overCap",
        fiveHour: null, weekly: null, monthUsd: 25, cap: { monthlyUsd: 25 }, resetsAt: null },
      { id: "spare-codex", engine: "codex", kind: "api", origin: "local", priority: 2, status: "overCap",
        fiveHour: null, weekly: null, monthUsd: 10.2, cap: { monthlyUsd: 10 }, resetsAt: null },
    ],
    alerts: [
      { kind: "subscription", value: 86, limit: 80, engine: "claude", window: "fiveHour", account: "home-claude" },
      { kind: "accountApiBudget", account: "biz-codex", value: 25, limit: 25 },
      { kind: "accountApiBudget", account: "spare-codex", value: 10.2, limit: 10 },
      { kind: "accountsAllOverCap", engine: "codex" },
    ],
  };
}

export function createMockBackend(scenario: Scenario): Backend & { initialDraft: string | null } {
  let team = scenario === "empty" ? EMPTY_TEAM : TEAM;
  let applied = team;
  const runs = new Map<string, MockRun>();
  const latest = new Map<string, MockRun>();
  let seq = 0;
  let pins: string[] = [];
  const installed = new Set(scenario === "empty" ? [] : ["sample"]);
  const skills = new Map<string, ThirdPartySkill>(scenario === "empty" ? [] : [["brand-guidelines", mockSkill("brand-guidelines", "ready")]]);
  const agentsOn = new Set(scenario === "empty" ? [] : ["claude-desktop"]);
  let relayOn: string | null = null;
  const versions = new Map(scenario === "empty" ? [] : [["sample", "v1.2.0"]]);

  const check = (): SetupCheck => {
    const count = listedBots(readBots(parseTeam(team))).length;
    return {
      checkedAt: new Date().toISOString(),
      engines: engines(scenario),
      bots: { count, pending: team === applied ? 0 : 1, ok: team === applied },
      dagu: { ok: true, botsConnected: count },
    };
  };

  const add = (r: MockRun) => {
    runs.set(r.id, r);
    latest.set(r.dag, r);
    return r;
  };

  if (scenario !== "first") {
    const checkAge = scenario === "failed" ? 60_000 : 2 * 3600_000;
    const old = check();
    old.checkedAt = ago(checkAge);
    add({
      dag: DAGS.setupCheck, id: "past-check", createdAt: 0, duration: 0, outcome: "succeeded", done: true,
      outputs: () => ({ check: JSON.stringify(old) }),
      past: { startedAt: ago(checkAge + 9000), finishedAt: ago(checkAge) },
    });
    add({
      dag: DAGS.snapshot, id: "past-snapshot", createdAt: 0, duration: 0, outcome: "succeeded", done: true,
      outputs: () => ({ result: "committed 4f2a9c1" }),
      past: { startedAt: ago(12 * 60_000 + 4000), finishedAt: ago(12 * 60_000) },
    });
  }

  function status(r: MockRun): Run {
    if (r.past) return { id: r.id, statusLabel: r.outcome, ...r.past };
    const t = Date.now() - r.createdAt;
    const startedAt = new Date(r.createdAt + 500).toISOString();
    if (t < 500) return { id: r.id, statusLabel: "queued" };
    if (t < r.duration) return { id: r.id, statusLabel: "running", startedAt };
    if (!r.done) {
      r.done = true;
      if (r.outcome === "succeeded") r.onDone?.();
    }
    return {
      id: r.id, statusLabel: r.outcome, startedAt,
      finishedAt: new Date(r.createdAt + r.duration).toISOString(), error: r.error,
    };
  }

  function connectAgent(dag: string, id: string, createdAt: number, params?: Record<string, string>) {
    const mode = params?.MODE ?? "connect", target = params?.TARGET ?? "";
    if (mode === "status") {
      add({ dag, id, createdAt, duration: 900, outcome: "succeeded", outputs: () => ({ result: JSON.stringify({
        mode, server: `fyso-${PROJECT.slug}`,
        agents: AGENTS.map((a) => ({ ...a, connected: agentsOn.has(a.id) })),
      }) }) });
      return;
    }
    if (mode === "remote") {
      add({ dag, id, createdAt, duration: 1200, outcome: "succeeded", outputs: () => ({ result: JSON.stringify({
        mode, server: `fyso-${PROJECT.slug}`, url: `${location.origin}/mcp`, created: false }) }) });
      return;
    }
    if (mode.startsWith("relay-")) {
      if (mode === "relay-on") relayOn = target;
      if (mode === "relay-off") relayOn = null;
      add({ dag, id, createdAt, duration: 900, outcome: "succeeded", outputs: () => ({ result: JSON.stringify({
        mode, supported: true, state: relayOn ? "enabled" : "off", ...(relayOn && { extension: relayOn }), available: ["biz"],
        calls: [{ time: new Date(createdAt - 120_000).toISOString(), extension: "biz", credential: "0123456789ab", tool: "fyso_status", outcome: "ok" }],
      }) }) });
      return;
    }
    const failed = scenario === "failed" && mode === "connect";
    if (!failed && mode === "connect") agentsOn.add(target);
    if (mode === "disconnect") agentsOn.delete(target);
    add({ dag, id, createdAt, duration: 1800, outcome: failed ? "failed" : "succeeded",
      error: failed ? "Assistant CLI not found on the Dagu host" : undefined,
      outputs: () => ({ result: JSON.stringify({ target, mode, message: "Mock: no assistant configuration was changed" }) }) });
  }

  return {
    initialDraft: scenario === "failed" || scenario === "applyfail" ? DRAFT : null,

    async getBotVersioning() { return {collectedAt:new Date().toISOString(), commit:null, bots:[]}; },
    async getRuntimeBots() { return []; },
    async getAppPins() { await sleep(100); return [...pins]; },
    async getObservability() { await sleep(150); return mockObservation(scenario === "ready"); },
    async getProject() {
      await sleep(150);
      return { ...PROJECT, brand: PROJECT.brand && { ...PROJECT.brand } };
    },
    async getTeam() {
      await sleep(200);
      return team;
    },
    async getApps() {
      await sleep(250);
      return apps(scenario);
    },
    async getExtensions() {
      await sleep(250);
      const base = extensions(scenario);
      const extra = [...installed].filter((id) => !base.some((e) => e.id === id)).map((id): Extension => ({
        id, src: `gh:fyso/fyso-ext-${id}`, version: versions.get(id) ?? null, apps: [], secrets: [], mcpServers: [], workflows: [], skills: [],
      }));
      return [...base.filter((e) => installed.has(e.id)).map((e) => ({ ...e, version: versions.get(e.id) ?? e.version })), ...extra];
    },

    async getSkills() {
      await sleep(200);
      return [...skills.values()];
    },

    async enqueue(dag, params) {
      await sleep(200);
      const id = `mock-${++seq}`;
      const createdAt = Date.now();
      const proposed = params?.TEAM_B64 ? fromBase64Utf8(params.TEAM_B64) : team;
      switch (dag) {
        case DAGS.agentConnect:
          connectAgent(dag, id, createdAt, params);
          break;
        case DAGS.setupCheck:
          add({ dag, id, createdAt, duration: 3500, outcome: "succeeded", outputs: () => ({ check: JSON.stringify(check()) }) });
          break;
        case DAGS.botsPlan:
          add({ dag, id, createdAt, duration: 2200, outcome: "succeeded", outputs: () => ({ plan: JSON.stringify(planFor(applied, proposed)) }) });
          break;
        case DAGS.botsApply: {
          const fail = scenario === "applyfail";
          const p = planFor(applied, proposed);
          add({
            dag, id, createdAt, duration: 4200, outcome: fail ? "failed" : "succeeded",
            error: fail ? 'openmausbot team apply: bot "Driver Desk": model claude/claude-haiku-4-5 is not available for engine claude (exit 4)' : undefined,
            outputs: () => fail ? {} : { apply: JSON.stringify({ created: p.created, changed: p.changed, deleted: p.deleted, commit: "9b7e21d" }) },
            onDone: () => {
              team = proposed;
              applied = proposed;
              add({
                dag: DAGS.snapshot, id: `${id}-snap`, createdAt: 0, duration: 0, outcome: "succeeded", done: true,
                outputs: () => ({ result: "committed 9b7e21d" }),
                past: { startedAt: new Date(createdAt).toISOString(), finishedAt: new Date().toISOString() },
              });
            },
          });
          break;
        }
        case DAGS.snapshot:
          add({ dag, id, createdAt, duration: 2600, outcome: "succeeded", outputs: () => ({ result: "committed 3c81e07" }) });
          break;
        case DAGS.extCatalog:
          add({ dag, id, createdAt, duration: 1800, outcome: "succeeded", outputs: () => ({ catalog: JSON.stringify(marketplace(installed, versions)) }) });
          break;
        case DAGS.extInstall: {
          const ext = params?.ID ?? "";
          const fail = scenario === "failed";
          const latest = marketplace(installed, versions).extensions.find((e) => e.id === ext)?.latest ?? null;
          add({
            dag, id, createdAt, duration: 3800, outcome: fail ? "failed" : "succeeded",
            error: fail ? "error: the project has uncommitted changes; commit or discard them before upgrading" : undefined,
            outputs: () => ({ result: JSON.stringify({ id: ext, mode: params?.MODE ?? "add", version: latest, changed: true, commit: "5e0c1aa" }) }),
            onDone: () => {
              installed.add(ext);
              if (latest) versions.set(ext, latest);
            },
          });
          break;
        }
        case DAGS.extRemove: {
          const ext = params?.ID ?? "";
          add({
            dag, id, createdAt, duration: 2600, outcome: "succeeded",
            outputs: () => ({ result: JSON.stringify({ id: ext, mode: "remove", version: versions.get(ext) ?? null, commit: "7b2d9e4" }) }),
            onDone: () => installed.delete(ext),
          });
          break;
        }
        case DAGS.skillsCatalog: {
          const held = params?.NAME ? skills.get(params.NAME) : undefined;
          const output: SkillCatalog = params?.OP ? { collectedAt: new Date().toISOString(), planId: `mock-${params.OP}-${params.NAME || params.SKILL}`, preview: { ...mockSkill(params.NAME || params.SKILL || "pdf-forms", "review"), skillMd: SKILL_MD.replaceAll("brand-guidelines", params.NAME || params.SKILL || "pdf-forms"), licenseText: "Apache License", files: ["SKILL.md"], installed: !!held } } : held
            ? { collectedAt: new Date().toISOString(), local: { ...held, skillMd: SKILL_MD.replaceAll("brand-guidelines", held?.name || params?.SKILL || "pdf-forms"), files: ["LICENSE.txt", "SKILL.md"] } }
            : params?.SRC
              ? { collectedAt: new Date().toISOString(), preview: { ...mockSkill(params.SKILL || "pdf-forms", "review"), skillMd: SKILL_MD.replaceAll("brand-guidelines", params?.SKILL || "pdf-forms"), licenseText: "Apache License\nVersion 2.0, January 2004", files: ["LICENSE.txt", "SKILL.md"], installed: skills.has(params.SKILL || "pdf-forms") } }
              : { collectedAt: new Date().toISOString(), query: params?.QUERY ?? "", sources: [{ source: "gh:anthropics/skills", count: 1 }, { source: "skills.sh", count: 1 }], installed: [...skills.values()],
                  skills: [{ ...mockSkill("pdf-forms", "review"), origin: "source", installed: skills.has("pdf-forms") },
                    { name: "report-writer", src: "gh:acme/agent-skills", origin: "directory", installs: 1280, url: "https://skills.sh/acme/agent-skills/report-writer", installed: false }] };
          add({ dag, id, createdAt, duration: 1500, outcome: "succeeded", outputs: () => ({ catalog: JSON.stringify(output) }) });
          break;
        }
        case DAGS.skillsInstall: {
          const parts = (params?.PLAN_ID || "").split("-");
          const name = params?.NAME || params?.SKILL || parts.slice(2).join("-") || "";
          const op = params?.OP === "apply-plan" ? parts[1] : params?.OP ?? "";
          add({
            dag, id, createdAt, duration: 2400, outcome: "succeeded",
            outputs: () => ({ result: JSON.stringify({ op, name, commit: "7ad31c2", skill: skills.get(name) ?? null, ...(op === "update" && { changed: false }) }) }),
            onDone: () => {
              if (op === "add") skills.set(name, mockSkill(name, "review"));
              else if (op === "confirm") skills.set(name, mockSkill(name, "ready"));
              else if (op === "remove") skills.delete(name);
            },
          });
          break;
        }
        case DAGS.update: {
          const fail = scenario === "failed";
          add({
            dag, id, createdAt, duration: 4200, outcome: fail ? "failed" : "succeeded",
            error: fail ? "error: the update conflicts with local changes; nothing was applied: ./Caddyfile" : undefined,
            outputs: () => ({ result: JSON.stringify({ from: "58f57cf", to: "73b74c2", commit: "1dcf4be", changed: true }) }),
          });
          break;
        }
        case DAGS.setupFix: {
          const body = "## Summary\nCodex is not signed in on the server, so the bots that use it cannot answer.\n\n## Environment\nmacOS arm64, framework 58f57cf, engine claude.\n\n## Steps to reproduce\n1. Open Puesta a punto.\n2. Verify.\n\n## Cause\n`codex login status` exits 1: no session in ~/.codex.\n\n## Fix\nNothing changed locally: signing in needs a person. Run `codex login --device-auth` on the server.\n\n## Log excerpt\n```\ncodex login status: Not logged in\n```";
          add({ dag, id, createdAt, duration: 6000, outcome: "succeeded", outputs: () => ({ report: JSON.stringify({
            report: { title: "Codex is not signed in on the server", body },
            url: `https://github.com/fyso-dev/agentic-framework/issues/new?title=Codex&body=${encodeURIComponent(body)}`, truncated: false,
            publishable: scenario !== "failed", reason: scenario === "failed" ? "unauthenticated" : null,
          }) }) });
          break;
        }
        case DAGS.appPins: {
          const next = JSON.parse(fromBase64Utf8(params?.PINS_B64 ?? "")) as string[];
          const base = JSON.parse(fromBase64Utf8(params?.BASE_B64 ?? "null")) as string[] | null;
          if (!base || base.join("\n") !== pins.join("\n")) {
            add({ dag, id, createdAt, duration: 300, outcome: "failed", error: "the pinned apps changed since they were loaded; reload and try again", outputs: () => ({}) });
            break;
          }
          add({ dag, id, createdAt, duration: 300, outcome: "succeeded", outputs: () => ({ RESULT: JSON.stringify({ pins: next, versioned: true }) }), onDone: () => { pins = next; } });
          break;
        }
        case DAGS.setupFixPublish:
          add({ dag, id, createdAt, duration: 1500, outcome: "succeeded", outputs: () => ({ result: JSON.stringify({ kind: "published", url: "https://github.com/fyso-dev/agentic-framework/issues/1" }) }) });
          break;
        default:
          throw new Error(`mock: unknown DAG ${dag}`);
      }
      return id;
    },

    async getRun(_dag, runId) {
      await sleep(80);
      const r = runs.get(runId);
      if (!r) throw new Error(`mock: run ${runId} not found`);
      return status(r);
    },

    async getOutputs(_dag, runId) {
      await sleep(80);
      return runs.get(runId)?.outputs() ?? {};
    },

    async lastRun(dag) {
      await sleep(180);
      const r = latest.get(dag);
      return r ? status(r) : null;
    },

    async stepLog(_dag, runId) {
      await sleep(80);
      const r = runs.get(runId);
      if (!r) return "";
      const lines = ["→ Read: .data/logs/omb.log", "→ Bash: codex login status", "Codex has no session on this server.", "→ Write: report.md"];
      return lines.slice(0, Math.min(lines.length, Math.floor((Date.now() - r.createdAt) / 1200))).join("\n");
    },

    async stop(_dag, runId) {
      await sleep(80);
      const r = runs.get(runId);
      if (r && !r.done) {
        r.outcome = "aborted";
        r.duration = Math.max(0, Date.now() - r.createdAt);
      }
    },

    async probe(url) {
      await sleep(500 + Math.random() * 600);
      return !url.includes("deliveries");
    },
  };
}
