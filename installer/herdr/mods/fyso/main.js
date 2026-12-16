import { todayConversations, workflowConversationGroups } from "./conversation-groups.js";
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, InputState, Input } from "gpui-base";
import {
  agents, appHome, checking, closeOverlay, commands, exec, focused, home, keys, knownAgents, layout, layoutOptions, nextCommand,
  notify, openOverlay, panes, props, readTextFile, run, setBadge, setShared, settings, shared, spaces, terminals, theme,
  window, writeTextFile,
} from "herdr";
import os from "os";
import { randomUUID } from "crypto";
import {
  agentSummary, spaceAgentGroups, persistentBotAgents, bindingFor, botRole, clockLabel, durationSeconds, elapsed, filterEntries, format, formatNumber, formatShortcut,
  inFolder, initials, json, language, parseRegistry, processes, processState, projectInfo, projectWorkflows,
  recentDays, registryPath, setupStep, stackState, stoppedProcesses, switcherState, withProjectEnv,
  botWebPane, botRoster, mergeBots, metricSummary, monthlyUsage, workflowStatus, allowed, hostAllowed, navAllowed,
  addRemote, expandHome, parseMachines, parseRemoteList, projectKey, remoteEnvironments, remoteFolder, remoteId, removeRemote, resolveRemoteList, sameSite, serializeRemoteList, serialized,
  SUBAGENTS_NODE, followParent, layoutNode, readKey, readRound, shownSubagents, subagentParent, subagentRecord, subagentState, visibilityCommand,
} from "./lib.js";
import { api, copyText, hostExec, inventory, startWorkflow as startProjectWorkflow, roles, runtimeMetadata, service, session, logTab, messageTab, processLogTab, sessionJar, botChatConfig, botChatArgs, extensionHost } from "./project.js";
import { dagClient } from "./dag.js";
import { PAGES, pageById } from "./pages/index.js";
import { openExtensionPage, sidebarEntries } from "./pages/extensions.js";
import { localized } from "./pages/extensions-data.js";
import { OMB_COLORS, botTint, mascotName, mascotSvg } from "./mascot.js";
import { badge, button, card, cardHead, chip, dot, eyebrow, icon, kbd, mascot, mono, rule, pageHeader, modal, tabsRow, searchField, subagentCard } from "./ui.js";

const botWebChatsOpening = new Set();
const githubTabsOpening = new Set();
const companionsOpening = new Map();
const POLL_MS = 3000;
const METADATA_MS = 30000;
const ROSTER_MS = 5000;
// The panel re-reads its access every 30 s and on focus (lib/access.ts); so does the shell.
const ACCESS_MS = 30000;
// Keep the report visible after the task exits.
const DOCTOR = ["sh", "-c", 'mise run doctor; exec "${SHELL:-sh}" -i'];
const LAYOUT = "fyso";
// The layout's status copy, the tab bar and the sidebar read these in memory.
let statusSnapshot;
// Bot name -> { path, tint } of the last roster, for the tab bar and the sidebar.
let botDirectory = new Map();
const mascotFiles = new Map();
const homesOpening = new Map();
const spacesOpening = new Set();
const detailCache = new Map();
// Environment folder -> { value, until, pending, generation }: the person's access (session.mjs status).
const accessCache = new Map();
// Edits of the remote environment list run one at a time, each on the list read inside its turn:
// a refresh that waited on SSH never writes back an entry removed meanwhile.
const lockRemoteList = serialized();
// States where the gateway lets the person in: everything else is a denial (fail closed).
const OPEN_STATES = new Set(["signed-in", "unmanaged"]);

// Sub-agents of the focused agent. The subagents block reads and keeps one shared record;
// the status bar shows or hides that block. Reads are keyed by parent so output cannot cross agents.
const subagentMemory = subagentRecord();
const SUBAGENT_TICK_MS = 500;
const SUBAGENT_READ_MS = 1500;
const SUBAGENT_READS = 8;
const SUBAGENT_HC_TIMEOUT_MS = 2000;
const subagentHc = (args) => exec("hc", args, { timeout: SUBAGENT_HC_TIMEOUT_MS });

// Inicio is the shell's own entry; every other entry is a page of the registry (pages/index.js).
const HOME_NAV = { id: "home", icon: "home", label: "home" };

export default class Fyso extends View {
  init(_props, cx) {
    const options = props();
    this.part = options?.part ?? "sidebar";
    this.projectId = options?.projectId;
    this.spaceId = options?.spaceId;
    this.overlay = options?.overlay;
    this.platform = os.platform();
    try {
      const saved = JSON.parse(localStorage.getItem("sidebar.lastUsed") ?? "{}");
      this.agentLastUsed = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
    } catch { this.agentLastUsed = {}; }
    try {
      const saved = JSON.parse(localStorage.getItem("sidebar.folded") ?? "[]");
      this.sidebarFolded = new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : []);
    } catch { this.sidebarFolded = new Set(); }
    this.expandedBotConversations = new Set();
    this.strings = {};
    this.projects = [];
    this.details = new Map();
    this.daily = new Map();
    this.starting = new Set();
    this.stopping = new Set();
    this.installed = [];
    this.scroll = ScrollHandle.new();
    this.logScroll = ScrollHandle.new();
    this.pressed = null;
    this.pageStates = new Map();
    this.fields = new Map();
    this.stubs = new Map();
    this.pendingFields = [];
    this.cx = cx;
    this.dagClients = new Map();
    if (checking()) return;

    if (this.part === "palette") this.initPalette(cx);
    if (this.part === "subagents") {
      this.initSubagents(cx);
      return;
    }
    if (this.part === "status") this.followSubagentsBlock(cx);
    if (this.part === "sidebar") {
      cx.spawn(async (cx) => {
        for (;;) {
          const action = await nextCommand();
          this.command(cx, action);
        }
      });
    }
    if (this.part === "palette" || this.part === "bot-card") {
      cx.spawn(async (cx) => {
        await this.loadStrings();
        cx.notify();
      });
      return;
    }

    cx.spawn(async (cx) => {
      await this.loadStrings();
      for (;;) {
        // Coming back to the window re-reads the access, as the panel does on focus.
        const active = window()?.active === true;
        const focused = active && this.windowActive === false;
        this.windowActive = active;
        if (["sidebar", "home"].includes(this.part)) await this.reload(focused, cx);
        if (this.part === "home") await this.loadPage(cx);
        if (this.part === "sidebar") {
          this.updateAttention();
          const selected = this.selectedProject();
          if (selected && this.can(selected, "open")) await this.ensureAccess(selected, focused, cx);
          const summary = selected && this.can(selected, "open") && this.open(selected) && await service(selected, "consumption");
          if (selected && this.can(selected, "open")) await this.ensureDetail(selected, false);
          statusSnapshot = selected && {
            name: selected.name,
            state: this.stateOf(selected),
            spaces: new Set(this.projectSpaces(selected).map(({ id }) => id)),
            usage: monthlyUsage(summary),
          };
          if (selected && this.open(selected)) {
            // Pages that feed the sidebar (counts) refresh themselves, throttled by their own state.
            for (const page of PAGES) page.background?.(this, selected, cx)?.catch?.(() => null);
          }
          for (const space of spaces()) {
            const project = this.projectFor(space);
            if (project && this.can(project, "open")) this.ensureHome(cx, project, space, false);
          }
        }
        cx.notify();
        await cx.sleep(POLL_MS);
      }
    });
  }

  async loadStrings() {
    const result = await exec("sh", ["-c", 'printf "%s\\n%s\\n%s" "$LANG" "$XDG_CONFIG_HOME" "$FYSO_HOME"']).catch(() => null);
    const [locale, XDG_CONFIG_HOME, FYSO_HOME] = (result?.stdout ?? "").split("\n");
    this.path = registryPath(this.platform, home(), { XDG_CONFIG_HOME, FYSO_HOME });
    this.githubProjectConfigured = !!json(await readTextFile(`${appHome()}/data/fyso/github-project.json`).catch(() => null))?.url;
    const localeDir = `${appHome()}/mods/fyso/locales`;
    const [fallback, chosen] = await Promise.all(["es", language(locale)].map((lang) =>
      readTextFile(`${localeDir}/${lang}.json`).catch(() => null)));
    // Each page may ship its own strings: locales/pages/<name>.<lang>.json (es is the fallback).
    const pageFiles = [...new Set(PAGES.map((page) => page.strings).filter(Boolean))];
    const pageStrings = await Promise.all(pageFiles.map(async (name) => {
      const [base, own] = await Promise.all(["es", language(locale)].map((lang) =>
        readTextFile(`${localeDir}/pages/${name}.${lang}.json`).catch(() => null)));
      return { ...json(base), ...json(own) };
    }));
    this.strings = { ...json(fallback), ...json(chosen), ...Object.assign({}, ...pageStrings) };
    this.lang = language(locale);
  }

  // ---- router and helpers for the native screens ---------------------------------------

  /** The page the person chose for this environment: `{id, arg}`; the shared key is per environment. */
  routeOf(projectId) {
    const chosen = shared(`fyso.page.${projectId}`);
    return chosen && typeof chosen.id === "string" ? { id: chosen.id, arg: chosen.arg ?? null } : { id: "home", arg: null };
  }

  /** A page's persistent state (inputs, filters, loaded data). Survives renders; lost with the tab. */
  pageState(id) {
    let state = this.pageStates.get(id);
    if (!state) {
      state = { until: 0 };
      this.pageStates.set(id, state);
    }
    return state;
  }

  /**
   * A text field kept on the view, created on first use: `key` names it, `options` are InputState's
   * plus `masked` for credentials. Returns the retained state (read `value()`, `set_value()`).
   */
  field(key, options = {}) {
    let state = this.fields.get(key);
    if (state) return state;
    if (!this.rendering) {
      state = this.makeField(options);
      this.fields.set(key, state);
      return state;
    }
    // InputState.new cannot run while rendering: hand back a stand-in that remembers what the page
    // asks of it (value, handlers), create the real state right after this render and replay them.
    let stub = this.stubs.get(key);
    if (stub) {
      // A later call may know more (a placeholder, masking) than the first one did.
      for (const [name, value] of Object.entries(options)) if (value !== undefined && name !== "value" && stub.options[name] === undefined) stub.options[name] = value;
    } else {
      const calls = [];
      const own = { ...options };
      stub = { __stub: true, calls, options: own, value: () => own.value ?? "", set_value: (v) => { own.value = String(v); },
        on: (event, handler) => { calls.push([event, handler]); return true; }, focus() {}, blur() {}, release() { return true; } };
      this.stubs.set(key, stub);
      this.pendingFields.push([key, own, stub]);
      this.cx?.spawn(async (cx) => { this.flushFields(); cx.notify(); });
    }
    return stub;
  }

  makeField(options) {
    const state = InputState.new({ placeholder: options.placeholder ?? "", value: options.value ?? "" });
    if (options.masked) state.set_masked(true);
    return state;
  }

  flushFields() {
    for (const [key, options, stub] of this.pendingFields.splice(0)) {
      if (this.fields.has(key)) continue;
      const state = this.makeField({ ...options, value: stub.value() });
      for (const [event, handler] of stub.calls) state.on(event, handler);
      this.fields.set(key, state);
      this.stubs.delete(key);
    }
  }

  /** Frees a field (or every field whose key starts with `prefix`), e.g. when a form closes. */
  dropFields(prefix) {
    for (const key of [...this.stubs.keys()]) if (key === prefix || key.startsWith(`${prefix}.`)) this.stubs.delete(key);
    for (const [key, state] of [...this.fields]) {
      if (key === prefix || key.startsWith(`${prefix}.`)) {
        try { state.release(); } catch {}
        this.fields.delete(key);
      }
    }
  }

  /** Request to the project's gateway with the person's session; `{status, json, text}` (status 0 = no answer). */
  api(project, method, path, options) {
    return api(project, method, path, options);
  }

  /** Dagu through the gateway for this project (dag.js). */
  dag(project) {
    let client = this.dagClients.get(project.id);
    if (!client) {
      client = dagClient((method, path, body) => api(project, method, path, body === undefined ? {} : { body }));
      this.dagClients.set(project.id, client);
    }
    return client;
  }

  /** The mascot SVG path (mods/fyso/mascots/*.svg) of a bot by name, drawn by mascot.js; null until the roster loaded. */
  mascotOf(name) {
    return botDirectory.get(name)?.path ?? null;
  }

  /** Copies text to the clipboard with the platform's tool and says so. */
  async copy(text) {
    const ok = await copyText(text, this.platform);
    notify({ title: this.t(ok ? "copied" : "copyFailed"), level: ok ? "success" : "error" });
    return ok;
  }

  toast(key, level = "info", values) {
    notify({ title: this.t(key, values), level });
  }

  async close() {
    if (this.part === "sidebar" && this.badge) setBadge(null);
    if (this.hoverCard) closeOverlay(this.hoverCard);
  }

  /** A string; with a numeric `count` it picks `<key>.one` for 1 and formats the count for the UI language. */
  t(key, values) {
    if (values && typeof values.count === "number") {
      const text = values.count === 1 && `${key}.one` in this.strings ? this.strings[`${key}.one`] : this.strings[key] ?? "";
      return format(text, { ...values, count: formatNumber(values.count, this.lang) });
    }
    return format(this.strings[key] ?? "", values);
  }

  n(value) {
    return formatNumber(value, this.lang);
  }

  // ---- data ---------------------------------------------------------------------------

  async reload(focused = false, cx = null) {
    if (this.part === "home" && this.spaceId) {
      const focused = this.focusedSpace();
      if (focused?.id !== this.spaceId || !this.homeTab(focused)?.active) return;
    }
    const registry = this.path
      ? parseRegistry(await readTextFile(this.path).catch(() => null))
      : { error: "unsupportedOs" };
    this.error = registry.error;
    const previous = new Map(this.projects.map((project) => [project.id, project]));
    const own = (registry.environments ?? []).filter(({ id }) => !this.projectId || id === this.projectId);
    const remote = (await this.remoteEnvironments()).filter(({ id }) => !this.projectId || id === this.projectId);
    this.projects = await Promise.all([...own, ...remote].map((environment) => this.probe(environment, previous.get(environment.id))));
    if (this.part === "home") {
      const project = this.projects[0];
      if (project && this.can(project, "open")) {
        await this.ensureAccess(project, focused, cx);
        await this.loadDetail(project);
      }
    }
    const wanted = this.projects.find(({ id }) => id === this.selectedId)?.machine ?? null;
    if (["home", "sidebar"].includes(this.part) && (Date.now() >= (this.agentsUntil ?? 0) || (this.installedFor ?? null) !== wanted)) {
      const machine = this.projects.find(({ id }) => id === this.selectedId)?.machine;
      this.installed = (await knownAgents(machine ? { on: machine } : undefined).catch(() => [])).filter((agent) => agent.installed);
      this.installedFor = machine ?? null;
      this.agentsUntil = Date.now() + METADATA_MS;
    }
  }

  /** One environment's state: its files, address and stack, here or on its machine (D113). */
  async probe(environment, old) {
    const machine = environment.machine ?? null;
    const on = machine ? { on: machine } : undefined;
    if (environment.distribution) return { ...environment, state: "wsl" };
    if (machine && !environment.operable) return { ...environment, unavailable: true, state: "unsupported" };
    if (machine && environment.machineState !== "connected") return { ...old, ...environment, unavailable: true, state: "offline" };
    const read = (file) => readTextFile(`${environment.folder}/${file}`, on).catch(() => null);
    const [answers, panel] = await Promise.all([read(".copier-answers.yml"), read(".data/panel/project.json")]);
    if (answers === null) return { ...environment, missing: true, state: "missing" };
    const refresh = !old?.metadataAt || Date.now() - old.metadataAt >= METADATA_MS;
    const needsRuntime = !environment.port || (!json(panel)?.urls?.panel && !json(panel)?.urls?.dagu);
    const runtime = refresh && needsRuntime ? await runtimeMetadata(environment.folder, machine) : old?.runtime;
    const sized = { ...environment, port: environment.port ?? Number(runtime?.port) };
    if (!Number.isInteger(sized.port)) return { ...environment, unavailable: true, state: "offline" };
    const info = projectInfo(sized, answers, panel, runtime);
    const probe = await exec("curl", ["-fsS", "--max-time", "2", "--unix-socket", info.socket, "http://localhost/processes"], on)
      .catch(() => ({ code: 1, stdout: "" }));
    const state = stackState(probe.code, probe.stdout);
    if (this.part === "sidebar" && state === "failed" && old && old.state !== "failed") {
      notify({ title: this.t("stackFailed", environment), level: "error" });
    }
    return { ...sized, ...info, state, processes: processes(probe.code, probe.stdout), runtime, metadataAt: refresh ? Date.now() : old.metadataAt };
  }

  get remoteListPath() {
    return `${appHome()}/data/fyso/remote-environments.json`;
  }

  /**
   * Environments on other machines (D113, ADR 0008): the person's own `{machine, folder}` list plus
   * the desktop registry read on each SSH machine that answers. Machines come from `hc machine ls`.
   */
  async remoteEnvironments() {
    const cache = (this.remoteCache ??= { at: 0, machines: [], registries: {}, homes: {} });
    if (Date.now() - cache.at < METADATA_MS) return cache.environments ?? [];
    cache.at = Date.now();
    const listed = await exec("hc", ["machine", "ls", "--json"]).catch(() => null);
    cache.machines = listed?.code === 0 ? parseMachines(listed.stdout) : [];
    const script = 'printf "%s\\n" "$HOME"; cat "${FYSO_HOME:-$HOME/Library/Application Support/Fyso}/environments.json" 2>/dev/null || cat "${XDG_CONFIG_HOME:-$HOME/.config}/Fyso/environments.json" 2>/dev/null; true';
    await Promise.all(cache.machines.filter((m) => m.operable && m.state === "connected").map(async (m) => {
      const result = await exec("sh", ["-c", script], { on: m.name, timeout: 15000 }).catch(() => null);
      if (result?.code !== 0) return;
      const at = result.stdout.indexOf("\n");
      cache.homes[m.name] = result.stdout.slice(0, at).trim();
      const text = result.stdout.slice(at + 1).trim();
      if (text) cache.registries[m.name] = text; else delete cache.registries[m.name];
    }));
    // Record each `~` folder's expansion while its machine answers: the id stays the same later.
    const resolved = await lockRemoteList(async () => {
      const list = parseRemoteList(await readTextFile(this.remoteListPath).catch(() => null));
      const next = resolveRemoteList(list, cache.homes);
      if (next !== list) await writeTextFile(this.remoteListPath, serializeRemoteList(next), null).catch(() => null);
      return next;
    });
    const folders = resolved.map((entry) => ({ machine: entry.machine, folder: remoteFolder(entry, cache.homes) }));
    cache.environments = remoteEnvironments(folders, cache.registries, cache.machines);
    this.remoteListIds = folders.map(({ machine, folder }) => remoteId(machine, folder));
    return cache.environments;
  }

  /** Remembers `{machine, folder}` (data/fyso/remote-environments.json under the Herdr app home). */
  async addRemoteEnvironment(machine, folder) {
    const cache = this.remoteCache;
    const info = cache?.machines.find(({ name }) => name === machine);
    if (!info?.operable) return notify({ title: this.t("remote.notOperable", { name: machine }), level: "error" });
    let added;
    try {
      added = await lockRemoteList(async () => {
        // Only a missing list starts empty: an unreadable or invalid one stays as it is.
        const text = await readTextFile(this.remoteListPath).catch(async (error) => {
          if ((await exec("test", ["-e", this.remoteListPath]).catch(() => null))?.code === 1) return null;
          throw error;
        });
        if (text != null && json(text) === null) throw new Error("remote list");
        const current = parseRemoteList(text);
        const next = addRemote(current, machine, folder.trim());
        if (next.length === current.length) return false;
        await exec("mkdir", ["-p", `${appHome()}/data/fyso`]).catch(() => null);
        await writeTextFile(this.remoteListPath, serializeRemoteList(next), null);
        // Confirmed only once the list reads back with the new entry.
        const after = parseRemoteList(await readTextFile(this.remoteListPath));
        if (after.length !== next.length) throw new Error("remote list");
        return true;
      });
    } catch {
      return notify({ title: this.t("remote.addFailed", { name: machine }), level: "error" });
    }
    if (!added) return notify({ title: this.t("remote.exists"), level: "info" });
    // Added again after a removal: its status reads may run again (session.mjs `retired`).
    const id = remoteId(machine, remoteFolder({ machine, folder: folder.trim() }, cache?.homes ?? {}));
    await exec("rm", ["-f", `${appHome()}/data/fyso/sessions/${id}.removed`]).catch(() => null);
    if (cache) cache.at = 0;
    notify({ title: this.t("remote.added", { name: machine }), level: "success" });
  }

  /** The shown page's own data, once per poll (the page throttles itself with `state.until`). */
  async loadPage(cx) {
    const project = this.projects[0];
    if (!project || !this.can(project, "open") || !this.open(project) || project.state !== "running") return;
    const route = this.routeOf(project.id);
    const page = pageById(route.id);
    if (!page?.load || !page.access(this, project)) return;
    const focused = this.focusedSpace();
    if (this.spaceId && (focused?.id !== this.spaceId || !this.homeTab(focused)?.active)) return;
    await page.load(this, project, this.pageState(page.id), cx).catch(() => null);
  }

  /** The project's inventory, roles and bot roster, loaded once for every part that asks. */
  async ensureDetail(project, force) {
    let entry = detailCache.get(projectKey(project));
    if (!entry) {
      entry = { data: undefined, roles: [], roster: null, until: 0, rosterUntil: 0 };
      detailCache.set(projectKey(project), entry);
    }
    if (entry.pending) return entry.pending.then(() => entry);
    const stale = force || Date.now() >= entry.until;
    const rosterStale = force || Date.now() >= entry.rosterUntil;
    if (!stale && !rosterStale) return entry;
    entry.pending = (async () => {
      if (stale) {
        const [data, projectRoles] = await Promise.all([inventory(project), roles(project.folder, project.machine)]);
        Object.assign(entry, { data, roles: projectRoles, until: Date.now() + METADATA_MS });
      }
      if (project.state === "running" && rosterStale && this.open(project)) {
        const freshRoster = botRoster(await service(project, "roster"));
        entry.roster = freshRoster ?? entry.roster?.map((bot) => ({ ...bot, state: "unavailable" })) ?? null;
        entry.rosterUntil = Date.now() + ROSTER_MS;
        await this.writeMascots(mergeBots(entry.data?.bots, entry.roster));
      }
    })().finally(() => { entry.pending = null; });
    await entry.pending;
    return entry;
  }

  /** One SVG per distinct mascot under mods/fyso/mascots; the tab bar and the home draw them as images. */
  async writeMascots(bots) {
    const dir = `${appHome()}/mods/fyso/mascots`;
    const directory = new Map();
    for (const bot of bots) {
      const spec = { body: bot.mascotBody ?? undefined, color: bot.color ?? undefined,
        tint: botTint(bot.color) ?? OMB_COLORS.silver, face: bot.mascotFace ?? undefined };
      const name = mascotName(spec);
      if (!mascotFiles.has(name)) {
        mascotFiles.set(name, null);
        await exec("mkdir", ["-p", dir]).catch(() => null);
        const written = await writeTextFile(`${dir}/${name}`, mascotSvg(spec), null).then(() => true, () => true);
        if (written) mascotFiles.set(name, `mods/fyso/mascots/${name}`);
      }
      directory.set(bot.name, { path: mascotFiles.get(name) ?? null, tint: botTint(bot.color) });
      bot.mascotPath = mascotFiles.get(name) ?? null;
    }
    botDirectory = directory;
  }

  async loadDetail(project) {
    const entry = await this.ensureDetail(project, false);
    this.details.set(project.id, { data: entry.data, roles: entry.roles, folder: project.folder });
    let daily = this.daily.get(project.id);
    if (daily?.folder !== project.folder) {
      daily = { folder: project.folder, runs: new Map(), pending: new Set() };
      this.daily.set(project.id, daily);
    }
    const workflows = projectWorkflows(entry.data?.workflows);
    const names = ["fyso-setup-check", "fyso-snapshot", ...workflows.map(({ name }) => name)];
    const [summary] = await Promise.all([
      this.open(project) && service(project, "consumption"),
      project.state === "running" && this.open(project) && this.refreshRuns(project, daily, names),
    ]);
    daily.usage = monthlyUsage(summary);
    daily.roster = entry.roster;
    daily.merged = mergeBots(entry.data?.bots, entry.roster);
  }

  async refreshRuns(project, daily, names) {
    const requests = names.filter((name) => !daily.pending.has(name)).map((name) => {
      const previous = daily.runs.get(name);
      const active = previous?.id && workflowStatus(previous.status) === "running";
      return { name, id: active ? previous.id : undefined, previous };
    });
    if (!requests.length) return;
    const results = await service(project, "runs", JSON.stringify(
      requests.map(({ name, id }) => ({ name, id }))));
    await Promise.all(requests.map(async ({ name, previous }, index) => {
      const current = () => !daily.pending.has(name) && daily.runs.get(name) === previous;
      if (!current()) return;
      const run = results?.[index];
      if (run === undefined || run?.unavailable) {
        daily.runs.set(name, { ...previous, unavailable: true });
        return;
      }
      if (run && ["fyso-setup-check", "fyso-snapshot"].includes(name) &&
          ["completed", "partial"].includes(workflowStatus(run.status))) {
        run.output = run.id === previous?.id && previous.output !== undefined
          ? previous.output : await service(project, "output", name, run.id);
      }
      if (current()) daily.runs.set(name, run);
    }));
  }

  startWorkflow(cx, project, daily, name) {
    if (daily.pending.has(name) || workflowStatus(daily.runs.get(name)?.status) === "running") return;
    if (!this.allows(project, `workflow:${name}:run`)) return this.lockedNotice(`workflow:${name}:run`);
    daily.pending.add(name);
    cx.notify();
    cx.spawn(async (cx) => {
      const run = await startProjectWorkflow(project, name);
      if (run) daily.runs.set(name, run);
      else notify({ title: this.t("workflowStartFailed"), level: "error" });
      daily.pending.delete(name);
      cx.notify();
    });
  }

  // ---- identity and access (docs/herdr-shell.md, "Identity and access") ----------------

  /** The person's access to the environment, as the gateway last told it. */
  accessOf(project) {
    return (project && accessCache.get(projectKey(project))?.value) ?? { state: "checking" };
  }

  /** Whether the gateway lets the person in at all; data is only asked for then. */
  open(project) {
    return OPEN_STATES.has(this.accessOf(project).state);
  }

  allows(project, capability) {
    return allowed(this.accessOf(project), capability);
  }

  /**
   * Host actions outside the gateway. With the stack stopped the gateway cannot answer: the last
   * access this window knew applies, and with none known only starting is possible (the gateway
   * it starts is what tells the access). These gates are policy, not a security boundary.
   */
  hostAllows(project, kind) {
    const access = this.accessOf(project);
    if (access.state === "checking" && project.state !== "running") return kind === "machine:write";
    return hostAllowed(access, kind);
  }

  lockedNotice(capability) {
    notify({ title: this.t("access.locked", { capability }), level: "info" });
  }

  /** Re-read the access (every 30 s, on focus, after a sign-in); only while the stack runs. */
  async ensureAccess(project, force, cx) {
    let entry = accessCache.get(projectKey(project));
    if (!entry) {
      entry = { value: { state: "checking" }, until: 0, generation: 0 };
      accessCache.set(projectKey(project), entry);
    }
    if (entry.signingIn || project.state !== "running") return entry;
    if (entry.pending) {
      await entry.pending;
      return entry;
    }
    if (!force && Date.now() < entry.until) return entry;
    const generation = entry.generation;
    // A call cancelled by a reload of the mod never settles: give up after 45 s so the loop goes on.
    const asked = session(project, "status").catch(() => ({ state: "unreachable" }));
    const bounded = cx ? Promise.race([asked, cx.sleep(45000).then(() => ({ state: "unreachable" }))]) : asked;
    entry.pending = bounded.then((value) => {
      if (generation !== entry.generation || entry.signingIn) return;
      const was = entry.value.state;
      entry.value = value;
      entry.until = Date.now() + ACCESS_MS;
      // A change of access invalidates what the previous person could read.
      if (was !== value.state) detailCache.delete(projectKey(project));
    }).finally(() => { entry.pending = null; });
    await entry.pending;
    return entry;
  }

  signIn(cx, project) {
    const entry = accessCache.get(projectKey(project)) ?? { value: { state: "checking" }, until: 0, generation: 0 };
    accessCache.set(projectKey(project), entry);
    if (entry.signingIn) return;
    const generation = ++entry.generation;
    entry.signingIn = true;
    entry.failed = null;
    entry.value = { ...entry.value, state: "signing-in" };
    cx.notify();
    cx.spawn(async (cx) => {
      const answer = await session(project, "sign-in");
      if (generation !== entry.generation) return;
      entry.signingIn = false;
      entry.until = 0;
      if (!["already", "claimed", "signed-in", "unsupported"].includes(answer.result)) {
        entry.failed = { refused: "signin.refused", "no-password": "signin.noPassword", "ssh-unavailable": "signin.sshUnavailable", "logout-failed": "signin.logoutFailed" }[answer.result] ?? "signin.failed";
      }
      entry.value = answer.state ? answer : { state: "signed-out" };
      if (answer.state) entry.until = Date.now() + ACCESS_MS;
      detailCache.delete(projectKey(project));
      cx.notify();
    });
  }

  /** Stop waiting for the browser; the helper's late answer is ignored. */
  cancelSignIn(cx, project) {
    const entry = accessCache.get(projectKey(project));
    if (!entry?.signingIn) return;
    entry.generation += 1;
    entry.signingIn = false;
    entry.failed = "signin.failed";
    entry.value = { state: "signed-out" };
    entry.until = 0;
    cx.notify();
  }

  signOut(cx, project, then) {
    const entry = accessCache.get(projectKey(project));
    const generation = entry ? ++entry.generation : 0;
    this.accountOpen = false;
    cx.spawn(async (cx) => {
      await session(project, "sign-out");
      detailCache.delete(projectKey(project));
      // A sign-in started meanwhile owns the entry now: this late answer does not overwrite it.
      if (entry && generation === entry.generation) {
        entry.value = { state: "signed-out" };
        entry.until = 0;
      }
      if (then) then(cx);
      cx.notify();
    });
  }

  // ---- project and window state -------------------------------------------------------

  focusedSpace() {
    return spaces().find((space) => space.active);
  }

  projectFor(space) {
    return this.projects.filter((project) => !project.distribution && (project.machine ?? null) === (space.machine || null) && inFolder(space.folder, project.folder))
      .sort((a, b) => b.folder.length - a.folder.length)[0];
  }

  projectSpaces(project) {
    return spaces().filter((space) => this.projectFor(space)?.id === project.id);
  }

  updateAttention() {
    const ids = new Set(spaces().filter((space) => this.projectFor(space)).map((space) => space.id));
    const { blocked } = agentSummary(agents(), ids);
    const badge = blocked ? String(blocked) : null;
    if (badge !== this.badge) {
      setBadge(badge);
      this.badge = badge;
    }
  }

  can(project, action) {
    if (project.missing || project.distribution || project.unavailable) return false;
    if (action === "start") return !this.starting.has(project.id) && !this.stopping.has(project.id) && project.state === "stopped";
    if (action === "stop") return !this.stopping.has(project.id) && ["running", "starting", "failed"].includes(this.stateOf(project));
    return true;
  }

  task(cx, project, which) {
    if (!this.can(project, which === "up" ? "start" : "stop")) return;
    if (!this.hostAllows(project, "machine:write")) return this.lockedNotice("framework:machine:write");
    const active = which === "up" ? this.starting : this.stopping;
    active.add(project.id);
    if (which === "down" && this.starting.has(project.id)) {
      (this.interrupted ??= new Set()).add(project.id);
    }
    cx.notify();
    cx.spawn(async (cx) => {
      const result = await hostExec(project, "mise", ["run", which], { cwd: project.folder, timeout: 600000 }).catch(() => null);
      active.delete(project.id);
      if (which !== "up" || !this.interrupted?.delete(project.id)) {
        const ok = result?.code === 0;
        const key = which === "up" ? (ok ? "started" : "startFailed") : (ok ? "stopped" : "stopFailed");
        notify({ title: this.t(key, project), level: ok ? "success" : "error" });
      }
      cx.notify();
    });
  }

  /** Restart the failed processes through process-compose's own socket. */
  restartFailed(cx, project) {
    const names = stoppedProcesses(project.processes);
    if (!names.length) return;
    if (!this.hostAllows(project, "machine:write")) return this.lockedNotice("framework:machine:write");
    cx.spawn(async (cx) => {
      const results = await Promise.all(names.map((name) =>
        hostExec(project, "curl", ["-fsS", "--max-time", "5", "--unix-socket", project.socket, "-X", "POST",
          `http://localhost/process/restart/${encodeURIComponent(name)}`]).catch(() => ({ code: 1 }))));
      const ok = results.every((result) => result.code === 0);
      notify({ title: this.t(ok ? "restarted" : "restartFailed", { count: names.length }), level: ok ? "success" : "error" });
      cx.notify();
    });
  }

  /** Web extension pages use the same native pane and project session as the chat. */
  openEmbeddedPage(cx, project, { url, name, key }) {
    if (!url) return;
    if (project.machine && project.runtime?.scheme !== "https" && sameSite(url, project.panelUrl)) return this.openUrl(url);
    if (!commands().some((command) => command.name === "web.open") || !["darwin", "macos"].includes(this.platform)) return this.openUrl(url);
    cx.spawn(async (cx) => {
      const space = await this.paneSpace(cx, project);
      // No pane is possible: the page still opens in the browser, as without web.open.
      if (!space) return this.openUrl(url);
      run("web.open", { url, name, key: JSON.stringify([project.id, "extension", key ?? url]), space: space.id, ...(sameSite(url, project.panelUrl) ? { cookieJar: sessionJar(project) } : {}) });
      if (this.overlay) closeOverlay(this.overlay);
    });
  }

  /** One dedicated native Project tab per environment; reuse is independent of its title. */
  openGithubProject(cx, project) {
    if (githubTabsOpening.has(project.id)) return;
    githubTabsOpening.add(project.id);
    if (this.routeOf(project.id).id === "github-project") this.goto(project, "home");
    cx.spawn(async (cx) => {
      try {
        const ownedSpaces = () => project.machine
          ? spaces().filter((space) => !space.machine && space.name === `${project.name} (local)` && space.folder === appHome())
          : this.projectSpaces(project);
        const existing = () => {
          const tabs = new Set(panes().filter((pane) => pane.mod === "fyso-github-project").map((pane) => pane.tab));
          for (const space of ownedSpaces()) {
            const tab = space.tabs.find((tab) => tabs.has(tab.id));
            if (tab) return { space, tab };
          }
          return null;
        };
        const found = existing();
        if (found) {
          run("space.select", { id: found.space.id }); run("tab.select", { id: found.tab.id });
          if (this.overlay) closeOverlay(this.overlay);
          return;
        }
        const space = await this.paneSpace(cx, project);
        if (!space) { notify({ title: this.t("spaceFailed", project), level: "error" }); return; }
        run("tab.new", { space: space.id, name: this.t("githubProject.tasks"), focus: true, mod: "fyso-github-project",
          props: { lang: this.lang, project: { id: project.id, name: project.name, folder: project.folder, panelUrl: project.panelUrl, machine: project.machine ?? null } } });
        for (let attempt = 0; attempt < 30; attempt += 1) {
          if (existing()) { if (this.overlay) closeOverlay(this.overlay); return; }
          await cx.sleep(100);
        }
        notify({ title: this.t("tabFailed", project), level: "error" });
      } finally { githubTabsOpening.delete(project.id); }
    });
  }

  openUrl(url) {
    if (!url) return;
    // A remote environment without a public address has no URL this computer's browser can reach.
    if (this.projects.some((project) => project.machine && project.runtime?.scheme !== "https" && sameSite(url, project.panelUrl))) {
      return notify({ title: this.t("remote.noPublicUrl"), level: "info" });
    }
    exec(this.platform === "macos" || this.platform === "darwin" ? "open" : "xdg-open", [url]).catch(() => null).then((result) => {
      if (result?.code !== 0) notify({ title: this.t("openFailed"), level: "error" });
    });
  }

  homeTab(space) {
    const modTabs = new Set(panes().filter((pane) => pane.mod === "fyso").map((pane) => pane.tab));
    return space?.tabs.find((tab) => modTabs.has(tab.id));
  }

  ensureHome(cx, project, space, focus) {
    const home = this.homeTab(space);
    if (home) {
      if (home.index !== 1) run("tab.move", { id: home.id, index: 1 });
      if (focus) run("tab.select", { id: home.id });
      return;
    }
    if (homesOpening.has(space.id)) {
      if (focus) homesOpening.set(space.id, true);
      return;
    }
    homesOpening.set(space.id, focus);
    cx.spawn(async (cx) => {
      try {
        run("tab.new", {
          name: this.t("home"), space: space.id, mod: "fyso", focus,
          props: { part: "home", projectId: project.id, spaceId: space.id },
        });
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const home = this.homeTab(spaces().find(({ id }) => id === space.id));
          if (home) {
            if (home.index !== 1) run("tab.move", { id: home.id, index: 1 });
            if (!focus && homesOpening.get(space.id) && this.focusedSpace()?.id === space.id) {
              run("tab.select", { id: home.id });
            }
            return;
          }
          await cx.sleep(100);
        }
        if (homesOpening.get(space.id)) notify({ title: this.t("tabFailed", project), level: "error" });
      } finally {
        homesOpening.delete(space.id);
      }
    });
  }

  async projectSpace(cx, project) {
    const named = () => this.projectSpaces(project).find((space) =>
      space.folder === project.folder && space.name === project.name);
    const existing = named();
    if (existing) return existing;
    // Herdr's space.new always starts a terminal on the space's machine (the agent, else its shell):
    // only with the policy's `framework:shell`. Without it Home opens as a window (openProject).
    if (!this.hostAllows(project, "shell")) return null;
    if (!spacesOpening.has(project.id)) {
      const engine = { claude: "claude", codex: "codex", pi: "pi" }[project.engine];
      if (!engine) {
        notify({ title: this.t("engineUnknown", project), level: "error" });
        return null;
      }
      spacesOpening.add(project.id);
      try {
        run("space.new", { name: project.name, folder: project.folder, machine: project.machine ?? "", argv: withProjectEnv([engine]) });
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const created = named();
          if (created) return created;
          await cx.sleep(100);
        }
      } finally {
        spacesOpening.delete(project.id);
      }
      return null;
    }
    for (let attempt = 0; attempt < 30 && spacesOpening.has(project.id); attempt += 1) {
      await cx.sleep(100);
      if (named()) return named();
    }
    return null;
  }

  openProject(cx, project) {
    cx.spawn(async (cx) => {
      if (project.state === "running") await this.ensureAccess(project, false, cx);
      const space = this.projectSpaces(project).find((item) => item.active) ?? await this.projectSpace(cx, project);
      if (!space && !this.hostAllows(project, "shell")) {
        // No space without a terminal: Home opens as a window of the mod, with no terminal or agent.
        openOverlay({ mod: "fyso", kind: "window", key: `fyso-home-${project.id}`, width: 0.8, height: 0.85,
          props: { part: "home", projectId: project.id } });
        if (this.overlay) closeOverlay(this.overlay);
        return;
      }
      if (!space) {
        notify({ title: this.t("spaceFailed", project), level: "error" });
        return;
      }
      run("space.select", { id: space.id });
      this.ensureHome(cx, project, space, true);
      if (this.overlay) closeOverlay(this.overlay);
    });
  }

  openBotChat(cx, project, bot, threadId = null) {
    // The chat reaches OpenMausBot only through the gateway's omb host (app:omb), with the session.
    if (!this.allows(project, "app:omb")) return this.lockedNotice("app:omb");
    this.markAgentUsed(`fyso-${project.id}-${bot.id}`);
    cx.spawn(async (cx) => {
      const key = JSON.stringify([project.machine ?? null, project.folder, bot.id, threadId]);
      if (botWebChatsOpening.has(key)) return;
      if ((this.platform === "darwin" || this.platform === "macos") && !project.machine && commands().some((command) => command.name === "web.open")) {
        botWebChatsOpening.add(key);
        try {
          const pane = botWebPane(project, bot.id, threadId);
          // An open space of the environment is reused; else paneSpace creates one, with no shell
          // when the policy has no `framework:shell`, so the original client always gets its pane.
          const space = pane && await this.paneSpace(cx, project);
          if (pane && space) {
            run("web.open", { ...pane, cookieJar: sessionJar(project), key: pane.key + (threadId ? `:thread-open:${randomUUID()}` : ":conversation-v2"), space: space.id, name: threadId ? `${bot.name} · ${threadId}` : `${this.t("message")} · ${bot.name}` });
            if (this.overlay) closeOverlay(this.overlay);
            return;
          }
        } finally { botWebChatsOpening.delete(key); }
        // No pane is possible: the authenticated fallback below (herdr-chat or the message helper).
      }
      const name = `${this.t("message")} · ${bot.name}`;
      // Without `framework:shell` and no open space, the chat's space can only start with a command
      // (Herdr's space.new takes no mod): the message helper, as without herdr-chat.
      const viewerOnly = !this.projectSpaces(project).length && !this.hostAllows(project, "shell");
      if (project.machine || viewerOnly || !(await botChatConfig())) {
        if (threadId) { notify({ title: this.t("chatNeedsHerdrChat"), level: "info" }); return; }
        if (!viewerOnly) notify({ title: this.t("chatNeedsHerdrChat"), level: "info" });
        this.openTab(cx, project, name,
          messageTab(project, bot.id, this.t("messagePrompt"), this.t("actionUnavailable"), this.t("closeTab")), null, null, true);
        return;
      }
      this.openTab(cx, project, name, null, null, {
        mod: "chat",
        props: { chat: `c-${randomUUID()}`, cwd: project.folder, provider: "omb", ...(threadId ? { session: threadId } : {}), agentArgs: botChatArgs(project, bot.id) },
      });
    });
  }

  /** A terminal or coding agent on this machine: the policy's `framework:shell`. */
  shellTab(cx, project, name, argv, task) {
    if (!this.hostAllows(project, "shell")) return this.lockedNotice("framework:shell");
    this.openTab(cx, project, name, argv, task);
  }

  /**
   * An extension's native Herdr view (slot C, docs/extensions-contract.md §9) as a tab of the
   * environment's space: an open one is selected, else the synced mod opens with the facts it is
   * allowed to know and the host command that is its only road to the project.
   */
  openExtensionView(cx, project, { mod, name, ext, page }) {
    for (const space of this.projectSpaces(project)) {
      const open = space.tabs.find((tab) => tab.name === name && panes().some((pane) => pane.tab === tab.id && pane.mod === mod));
      if (open) {
        run("space.select", { id: space.id });
        run("tab.select", { id: open.id });
        return;
      }
    }
    this.openTab(cx, project, name, null, null, {
      mod,
      props: { ext, page, project: { id: project.id, name: project.name, folder: project.folder }, panelUrl: project.urls?.panel ?? project.panelUrl,
        lang: this.lang, host: extensionHost(project, ext) },
    });
  }

  /**
   * A tab of the environment's space. `local` is for tabs that run this computer's helper (workflow
   * logs, bot messages): a remote environment's go to a local companion space, since its own space
   * runs on the other machine. Herdr's space.new always starts a terminal, so a space this creates
   * for a viewer (the companion, or any space without `framework:shell`) starts with the viewer's
   * own command and holds no interactive terminal.
   */
  openTab(cx, project, name, argv, task, modTab, local = false) {
    const companion = local && project.machine;
    cx.spawn(async (cx) => {
      const projectSpaces = this.projectSpaces(project);
      const folder = companion ? appHome() : project.folder;
      const viewer = !modTab && argv && (companion || !this.hostAllows(project, "shell"));
      let space = companion ? this.companionSpace(project) : this.spaceId
        ? projectSpaces.find(({ id }) => id === this.spaceId)
        : projectSpaces.find((item) => item.active) ?? await this.projectSpace(cx, project) ?? projectSpaces[0];
      if (!space && viewer) {
        space = await this.viewerSpace(cx, companion ? `${project.name} (local)` : name,
          folder, companion ? "" : project.machine ?? "", name, argv, task);
        if (space) {
          if (this.overlay) closeOverlay(this.overlay);
          return;
        }
      } else if (space) {
        const before = new Set(space.tabs.map(({ id }) => id));
        run("tab.new", { space: space.id, folder, name, focus: true, ...(modTab ?? { argv }), ...(task ? { task } : {}) });
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const current = spaces().find(({ id }) => id === space.id);
          const opened = current?.tabs.find((tab) => tab.name === name && !before.has(tab.id));
          if (opened) {
            if (this.overlay) closeOverlay(this.overlay);
            return;
          }
          await cx.sleep(100);
        }
      }
      if (!space && !this.hostAllows(project, "shell")) return this.lockedNotice("framework:shell");
      notify({ title: this.t("tabFailed", project), level: "error" });
    });
  }

  /** The local space of a remote environment ("<name> (local)"), once a viewer created it. */
  companionSpace(project) {
    const name = `${project.name} (local)`;
    return spaces().find((space) => !space.machine && space.name === name && space.folder === appHome());
  }

  /**
   * The companion space, created when no viewer created it yet. Herdr's space.new always starts a
   * terminal: this one only prints what the space is for and waits, with no shell to type into.
   */
  ensureCompanionSpace(cx, project) {
    const existing = this.companionSpace(project);
    if (existing) return Promise.resolve(existing);
    if (!companionsOpening.has(project.id)) {
      const name = `${project.name} (local)`;
      const holder = ["sh", "-c", 'printf "%s\\n" "$0"; exec tail -f /dev/null', this.t("remote.companionHolder", project)];
      companionsOpening.set(project.id, this.viewerSpace(cx, name, appHome(), "", this.t("remote.companionTab"), holder)
        .finally(() => companionsOpening.delete(project.id)));
    }
    return companionsOpening.get(project.id);
  }

  /**
   * The space for a native pane (web page, GitHub Project tab), which needs no terminal. A remote
   * environment's is the companion; a local one reuses an open space of the environment, else
   * creates the project space with `framework:shell`, else a space whose only process prints what it
   * is for and waits, with no shell to type into.
   */
  paneSpace(cx, project) {
    if (project.machine) return this.ensureCompanionSpace(cx, project);
    const open = this.projectSpaces(project);
    const existing = open.find((space) => space.active) ?? open[0];
    if (existing) return Promise.resolve(existing);
    if (this.hostAllows(project, "shell")) return this.projectSpace(cx, project);
    if (!companionsOpening.has(project.id)) {
      const holder = ["sh", "-c", 'printf "%s\\n" "$0"; exec tail -f /dev/null', this.t("paneHolder", project)];
      companionsOpening.set(project.id, this.viewerSpace(cx, project.name, project.folder, "", this.t("paneTab"), holder)
        .finally(() => companionsOpening.delete(project.id)));
    }
    return companionsOpening.get(project.id);
  }

  /** A space whose first and only process is `argv` (a log viewer, the message helper); its tab is `tab`. */
  async viewerSpace(cx, name, folder, machine, tab, argv, task) {
    const find = () => spaces().find((space) => (space.machine || "") === machine && space.name === name && space.folder === folder);
    run("space.new", { name, folder, machine, argv, ...(task ? { task } : {}) });
    for (let attempt = 0; attempt < 30 && !find(); attempt += 1) await cx.sleep(100);
    const space = find();
    const first = space?.tabs?.[0];
    if (first && first.name !== tab) run("tab.rename", { id: first.id, name: tab });
    return space;
  }

  /**
   * Forgets a remote environment: its tunnel, grant, jar and state, then its list entry. The entry
   * stays when the cleanup or a read or write of the list fails; success is confirmed only after the
   * list is read back without it.
   */
  async removeRemoteEnvironment(project) {
    if (!project?.machine) return;
    let ok = false;
    try {
      // The helper's cleanup needs no SSH target: a machine gone from `hc` is still forgotten.
      const forgotten = (await session(project, "forget").catch(() => null))?.result === "forgotten";
      if (forgotten) {
        const homes = this.remoteCache?.homes ?? {};
        ok = await lockRemoteList(async () => {
          const current = parseRemoteList(await readTextFile(this.remoteListPath));
          const next = removeRemote(current, project.id, homes);
          if (next.length !== current.length) await writeTextFile(this.remoteListPath, serializeRemoteList(next), null);
          const text = await readTextFile(this.remoteListPath);
          const after = parseRemoteList(text);
          return json(text) !== null && removeRemote(after, project.id, homes).length === after.length;
        });
      }
    } catch {
      ok = false;
    }
    // A status read or sign-in of this environment still running finds its generation changed.
    const entry = accessCache.get(projectKey(project));
    if (entry) { entry.generation += 1; entry.signingIn = false; }
    accessCache.delete(projectKey(project));
    detailCache.delete(projectKey(project));
    if (this.remoteCache) this.remoteCache.at = 0;
    notify({ title: this.t(ok ? "remote.removed" : "remote.removeFailed", { name: project.name }), level: ok ? "success" : "error" });
  }

  stateOf(project) {
    if (this.stopping.has(project.id)) return "stopping";
    if (this.starting.has(project.id) && project.state === "stopped" && !this.interrupted?.has(project.id)) return "starting";
    return project.state;
  }

  selectedProject() {
    const active = this.focusedSpace();
    const changed = active?.id !== this.lastSpace;
    this.lastSpace = active?.id;
    const project = switcherState(this.projects, this.selectedId, active && this.projectFor(active)?.id, changed);
    this.selectedId = project?.id;
    return project;
  }

  /** Bots of the selected project: declared and live, with the facts the cards draw. */
  botsOf(project) {
    const entry = project && detailCache.get(projectKey(project));
    return entry ? mergeBots(entry.data?.bots, entry.roster) : [];
  }

  compact() {
    return layoutOptions()?.density === "compact";
  }

  // ---- commands (palette, keys, nav) ----------------------------------------------------

  command(cx, action) {
    const project = this.selectedProject();
    if (action === "palette") return this.openPalette("root");
    if (["chat", "runflow", "newAgent", "attention"].includes(action)) return this.openPalette(action);
    if (action === "open" && this.projects.length > 1) return this.openPalette("env");
    if (action === "addRemote") return this.openPalette("machine");
    if (action === "removeRemote") return this.openPalette("remote");
    const direct = {
      open: () => project && this.can(project, "open") && this.openProject(cx, project),
      start: () => project && this.task(cx, project, "up"),
      stop: () => project && this.task(cx, project, "down"),
      panel: () => project && this.openUrl(project.urls.panel),
      doctor: () => project && this.shellTab(cx, project, this.t("doctor"), DOCTOR),
      save: () => project && this.saveSnapshot(cx, project),
    };
    if (direct[action]) return direct[action]();
    const match = /^(start|stop)\/(.+)$/.exec(action);
    if (match) {
      const target = this.projects.find(({ id }) => id === match[2]);
      if (target) this.task(cx, target, match[1] === "start" ? "up" : "down");
      return;
    }
    const pick = /^do\/([a-z]+)(?:\/(.+))?$/.exec(action);
    if (pick?.[1] === "machine") return this.pickMachine(decodeURIComponent(pick[2] ?? ""));
    if (pick?.[1] === "removeremote") {
      const target = this.projects.find(({ id }) => id === decodeURIComponent(pick[2] ?? ""));
      if (target) this.removeRemoteEnvironment(target);
      return;
    }
    if (pick?.[1] === "addremote") {
      const [machine, folder] = String(pick[2] ?? "").split("/").map(decodeURIComponent);
      if (machine && folder) this.addRemoteEnvironment(machine, folder);
      return;
    }
    if (!pick || !project) return;
    const [, kind, arg] = pick;
    if (kind === "chat") {
      const bot = this.botsOf(project).find((item) => item.id === arg);
      if (bot) this.openBotChat(cx, project, bot);
    } else if (kind === "flow") {
      // The palette's command reaches the sidebar copy, which keeps no run state of its own.
      let daily = this.daily.get(project.id);
      if (!daily) {
        daily = { folder: project.folder, runs: new Map(), pending: new Set() };
        this.daily.set(project.id, daily);
      }
      this.startWorkflow(cx, project, daily, arg);
    } else if (kind === "agent") {
      const agent = this.installed.find((item) => item.key === arg);
      if (agent) this.shellTab(cx, project, agent.name, withProjectEnv(agent.run));
    } else if (kind === "role") {
      const role = (detailCache.get(projectKey(project))?.roles ?? []).find((item) => item.name === arg);
      if (role) this.shellTab(cx, project, role.name, withProjectEnv(role.argv), role.instructions);
    } else if (kind === "page") {
      // `<page>` or `<page>/<argument>` (an extension id, `<ext>/<page>`).
      const [pageId, ...rest] = String(arg).split("/");
      if (pageById(pageId)) this.navigate(cx, project, pageId, rest.length ? rest.join("/") : null);
    } else if (kind === "env") {
      const target = this.projects.find(({ id }) => id === arg);
      if (target && this.can(target, "open")) {
        this.selectedId = target.id;
        this.openProject(cx, target);
      }
    } else if (kind === "focus") {
      run("agent.focus", { terminal: arg });
    } else if (kind === "all") {
      run("app.palette");
    } else if (kind === "settings") {
      run("app.settings");
    }
  }

  saveSnapshot(cx, project) {
    const daily = this.daily.get(project.id);
    if (daily && project.state === "running") this.startWorkflow(cx, project, daily, "fyso-snapshot");
  }

  shortcut(action) {
    const mac = this.platform === "macos" || this.platform === "darwin";
    const binding = bindingFor(keys(), LAYOUT, action);
    return binding ? formatShortcut(binding, mac) : null;
  }

  /** The entries a palette mode lists, as plain data the palette overlay can receive. */
  paletteEntries(mode) {
    if (mode === "machine") {
      return (this.remoteCache?.machines ?? []).map((machine) => ({
        id: `machine/${encodeURIComponent(machine.name)}`, label: machine.name,
        hint: machine.operable ? machine.state : this.t("remote.viaHint"), icon: machine.operable ? "terminal" : "lock", group: this.t("remote.machines"),
      }));
    }
    if (mode === "remote") {
      // Only the person's own list entries can be removed; a machine's desktop registry is read-only here.
      const own = new Set((this.remoteListIds ?? []));
      return this.projects.filter((item) => item.machine && own.has(item.id)).map((item) => ({
        id: `removeremote/${encodeURIComponent(item.id)}`, label: item.name, hint: `${item.machine}:${item.folder}`, icon: "x", group: this.t("remote.machines"),
      }));
    }
    const project = this.selectedProject();
    if (!project) return [];
    const live = project.state === "running";
    const running = this.can(project, "stop");
    const bots = this.botsOf(project);
    const group = this.t("paletteGroup");
    if (mode === "chat") {
      return bots.filter((bot) => bot.id).map((bot) => ({
        id: `chat/${bot.id}`, label: bot.name, hint: botRole(bot) ?? undefined, mascot: bot.mascotPath ?? undefined,
        tint: botTint(bot.color) ?? undefined, words: botRole(bot) ?? "", group: this.t("bots"),
      }));
    }
    if (mode === "runflow") {
      const workflows = projectWorkflows(detailCache.get(projectKey(project))?.data?.workflows);
      return workflows.filter((flow) => flow.runnable).map((flow) => ({
        id: `flow/${flow.name}`, label: flow.name, icon: "workflow", group: this.t("workflows"),
      }));
    }
    if (mode === "newAgent") {
      const roleEntries = (detailCache.get(projectKey(project))?.roles ?? []).map((role) => ({
        id: `role/${role.name}`, label: role.name, hint: role.description || undefined, chip: initials(role.name), group: this.t("roles"),
      }));
      return [
        ...this.installed.map((agent) => ({ id: `agent/${agent.key}`, label: agent.name, chip: initials(agent.name), group: this.t("newAgent") })),
        ...roleEntries,
        { id: "doctor", label: this.t("doctor"), icon: "activity", group: this.t("newAgent") },
      ];
    }
    if (mode === "env") {
      return this.projects.filter((item) => this.can(item, "open")).map((item) => ({
        id: `env/${item.id}`, label: item.name, hint: `${item.slug} · :${item.port}`, chip: initials(item.name), group: this.t("environments"),
      }));
    }
    if (mode === "attention") {
      const ids = new Set(this.projectSpaces(project).map(({ id }) => id));
      return agents().filter((agent) => ids.has(agent.space) && agent.status === "blocked").map((agent) => ({
        id: `focus/${agent.address}`, label: agent.title?.trim() || agent.program.name, hint: this.t("agent.blocked"), icon: "circle", group: this.t("needsYou"),
      }));
    }
    return [
      { id: "panel", label: this.t("pal.panel"), icon: "play", group, always: true },
      { id: "chat", label: this.t("pal.chat"), icon: "message", shortcut: this.shortcut("fyso.chat") ?? undefined, group, words: "bot", sub: "chat" },
      { id: "runflow", label: this.t("pal.runflow"), icon: "workflow", shortcut: this.shortcut("fyso.runflow") ?? undefined, group, words: "flujo workflow", sub: "runflow" },
      { id: "newAgent", label: this.t("pal.newAgent"), icon: "plus", shortcut: this.shortcut("fyso.newAgent") ?? undefined, group, sub: "newAgent" },
      ...(live ? [{ id: "save", label: this.t("pal.save"), icon: "save", group }] : []),
      ...(project && this.can(project, "start") ? [{ id: "start", label: this.t("pal.start"), icon: "play", group }] : []),
      ...(running ? [{ id: "stop", label: this.t("pal.stop"), icon: "square", group }] : []),
      { id: "doctor", label: this.t("pal.doctor"), icon: "activity", group },
      ...PAGES.filter((page) => page.access(this, project)).map((page) => ({
        id: `page/${page.id}`, label: `Fyso: ${this.t(page.label)}`, icon: page.icon, group, words: this.t(page.label),
      })),
      ...(this.projects.length > 1 ? [{ id: "open", label: this.t("pal.open"), icon: "home", group, sub: "open" }] : []),
      { id: "do/settings", label: this.t("settings"), icon: "sliders", shortcut: this.shortcut("app.settings") ?? undefined, group: this.t("paletteApp") },
      { id: "do/all", label: this.t("pal.all"), icon: "search", group: this.t("paletteApp") },
    ];
  }

  openPalette(mode, extra = {}) {
    const entries = this.paletteEntries(mode);
    openOverlay({
      mod: "fyso", kind: "dialog", width: 560, height: 470,
      props: { part: "palette", mode, entries, placeholder: this.t(`palette.mode.${mode}`), ...extra },
    });
  }

  /** A machine chosen to add an environment from: SSH machines go on to the folder; `--via` ones are not operable. */
  async pickMachine(name) {
    const machine = this.remoteCache?.machines.find((item) => item.name === name);
    if (!machine?.operable) return notify({ title: this.t("remote.notOperable", { name }), level: "info" });
    this.openPalette("folder", { machine: name });
  }

  initPalette(cx) {
    const options = props();
    this.mode = options?.mode ?? "root";
    this.machine = options?.machine ?? null;
    this.entries = Array.isArray(options?.entries) ? options.entries : [];
    this.at = 0;
    this.filter = "";
    this.palette = { scroll: ScrollHandle.new() };
    this.input = InputState.new({ placeholder: options?.placeholder ?? "" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.choose(this.shown()[this.at], cx));
    this.input.focus();
    cx.timer.after(400, () => this.input.focus());
    this.handle = cx.focus_handle();
  }

  shown() {
    // The folder is typed, not picked: the one entry is what was typed.
    if (this.mode === "folder") {
      const folder = this.filter.trim();
      return folder ? [{ id: `addremote/${encodeURIComponent(this.machine)}/${encodeURIComponent(folder)}`, label: folder, hint: this.machine, icon: "plus" }] : [];
    }
    return filterEntries(this.entries, this.filter);
  }

  choose(entry, cx) {
    if (!entry) return;
    if (entry.sub) {
      // A sub-list replaces this dialog, as the root palette does for chat, flows and agents.
      closeOverlay(this.overlay);
      run(`fyso.${entry.sub}`);
      return;
    }
    closeOverlay(this.overlay);
    const id = entry.id;
    run(`fyso.${id.startsWith("do/") || !id.includes("/") ? id : `do/${id}`}`);
  }

  // ---- parts ----------------------------------------------------------------------------

  render() {
    this.rendering = true;
    try { return this.renderPart(); } finally { this.rendering = false; }
  }

  renderPart() {
    const t = theme();
    const root = v_flex().id(`fyso-${this.part}`).size_full().min_h(0).bg(t.chrome);
    if (!this.strings.title) return root;
    switch (this.part) {
      case "status": return this.statusBar(t);
      case "sidebar-head": return this.sidebarHead(t);
      case "sidebar": return this.sidebar(t, root);
      case "tabs": return this.tabBar(t);
      case "palette": return this.paletteView(t);
      case "bot-card": return this.botCardView(t);
      case "subagents": return this.subagentsView(t);
      default: break;
    }
    return this.homeView(t);
  }

  /** General stays visible; other sidebar sections remember their folded state. */
  markAgentUsed(address) {
    this.agentLastUsed = { ...(shared("fyso.agentLastUsed") ?? this.agentLastUsed ?? {}), [address]: Date.now() };
    setShared("fyso.agentLastUsed", this.agentLastUsed);
    try { localStorage.setItem("sidebar.lastUsed", JSON.stringify(this.agentLastUsed)); } catch {}
  }

  sidebarSection(t, id, label, count = null) {
    const folded = this.sidebarFolded.has(id);
    return h_flex().id(`sidebar-section-${id}`).h(24).px(10).gap(6).items_center().flex_1().min_w(0)
      .cursor_pointer().hover((s) => s.bg(t.hover)).rounded(6)
      .on_click((_e, cx) => {
        folded ? this.sidebarFolded.delete(id) : this.sidebarFolded.add(id);
        localStorage.setItem("sidebar.folded", JSON.stringify([...this.sidebarFolded]));
        cx.notify();
      })
      .child(icon(folded ? "chevron-right" : "chevron-down", 12, t.muted))
      .child(eyebrow(t, label))
      .when(count !== null, (el) => el.child(div().text_size(10).text_color(t.dim).child(this.n(count))));
  }

  hiddenSidebar() {
    const find = (node) => node?.id === "sidebar" ? node : (node?.children ?? []).map(find).find(Boolean);
    return Boolean(find(layout())?.hidden);
  }

  toggleButton(t, id) {
    return h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(8).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => run("layout.toggle", { id: "sidebar" }))
      .tooltip(this.t("hideSidebar"))
      .child(icon("panel-left", 16, t.muted));
  }

  sidebarHead(t) {
    return h_flex().size_full().px(12).items_center().justify_end().bg(t.chrome)
      .border_b(1).border_color(t.input).border_r(1)
      .child(this.toggleButton(t, "toggle-sidebar"));
  }

  tabBar(t) {
    const space = spaces().find((item) => item.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex((tab) => tab.active);
    if (shown[active]?.id !== this.selected || active !== this.selectedIndex) {
      this.selected = shown[active]?.id;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const w = window();
    const hidden = this.hiddenSidebar();
    const lights = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && hidden ? 76 : 0;
    const stop = (_e, cx) => cx.stop_propagation();
    const blocked = agents().filter((agent) => agent.status === "blocked").length;
    const item = (tab, i) => {
      const lead = panes().find((pane) => pane.tab === tab.id && pane.program?.agent) ?? panes().find((pane) => pane.tab === tab.id);
      const isHome = lead?.mod === "fyso";
      const botName = tab.name.includes(" · ") ? tab.name.split(" · ").slice(1).join(" · ") : null;
      const bot = botName ? botDirectory.get(botName) : null;
      const mark = lead?.mod === "fyso-github-project" ? icon("git-branch", 14, t.muted) : isHome ? icon("home", 14, tab.active ? t.foreground : t.muted)
        : bot || lead?.mod === "chat" ? mascot(t, bot?.path, botName ?? "?", 16, bot?.tint)
        : lead?.program?.agent ? icon("bot", 14, t.muted) : icon("terminal", 14, t.muted);
      return h_flex().id(`tab-${tab.id}`).h(30).pl(12).pr(tab.active ? 6 : 12).gap(8).rounded(8).items_center().flex_none()
        .text_size(13).font_medium()
        .when(i <= active, (el) => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border_1().border_color(tab.active ? t.border : "#00000000").bg(tab.active ? t.surface : "#00000000")
        .text_color(tab.active ? t.foreground : t.muted)
        .hover((s) => s.bg(tab.active ? t.surface : t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2 && !isHome) run("tab.rename", { id: tab.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex((x) => x.id === tab.id) + 1 });
          else run("tab.select", { id: tab.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: tab.id, space: space.id } } }); })
        .child(mark)
        .child(div().max_w(190).truncate().child(tab.zoomed ? `${tab.name} Z` : tab.name))
        .when(tab.status === "working", (el) => el.child(icon("rotate-ccw", 12, t.working).spin(900)))
        .when(tab.status === "blocked" || tab.status === "done", (el) => el.child(dot(t[tab.status])))
        .when(tab.active && !isHome, (el) => el.child(h_flex().id(`close-${tab.id}`).size(18).items_center().justify_center().rounded(6)
          .hover((s) => s.bg(t.hover)).on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: tab.id }); })
          .tooltip(this.t("closeTabTip")).child(icon("x", 14, t.muted))));
    };
    const iconButton = (id, name, tip, action) => h_flex().id(id).size(28).flex_none().items_center().justify_center().rounded(8)
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(action).tooltip(tip)
      .child(icon(name, 16, t.muted));
    return h_flex().size_full().min_w(0).px(12).pl(12 + lights).gap(6).items_center().bg(t.canvas)
      .border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .when(hidden, (el) => el.child(this.toggleButton(t, "show-sidebar")))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(4).overflow_x_scroll().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(iconButton("tab-new", "plus", this.t("newTab"), () => run("fyso.newAgent")))
      .child(h_flex().id("search").w(280).h(30).flex_none().px(10).gap(8).items_center().rounded(8).bg(t.surface)
        .border_1().border_color(t.input).cursor_pointer().hover((s) => s.bg(t.raised)).on_mouse_down("left", stop)
        .on_click(() => run("fyso.palette"))
        .child(icon("search", 14, t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.muted).child(this.t("searchPlaceholder")))
        .child(kbd(t, this.shortcutLabel("fyso.palette", "cmd-k"))))
      .child(h_flex().id("attention").size(28).flex_none().relative().items_center().justify_center().rounded(8)
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_mouse_down("left", stop).on_click(() => run("fyso.attention"))
        .tooltip(this.t("attention"))
        .child(icon("bell", 16, t.muted))
        .when(blocked > 0, (el) => el.child(div().absolute().top(4).right(4).size(7).rounded_full().bg(t.blocked))));
  }

  shortcutLabel(action, fallback) {
    const mac = this.platform === "macos" || this.platform === "darwin";
    return formatShortcut(bindingFor(keys(), LAYOUT, action) ?? fallback, mac);
  }

  botConversations(t, project, bot) {
    const key = JSON.stringify([project.id, bot.id]);
    const tasks = todayConversations(bot.tasks);
    const expanded = this.expandedBotConversations.has(key);
    const toggle = h_flex().id(`bot-conversations-${key}`).h(22).px(4).gap(4).items_center().rounded(6)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        expanded ? this.expandedBotConversations.delete(key) : this.expandedBotConversations.add(key);
        cx.notify();
      })
      .child(mono(div()).px(5).rounded_full().bg(t.raised).text_size(10).text_color(t.muted).child(this.n(tasks.length)))
      .child(icon(expanded ? "chevron-down" : "chevron-right", 12, t.muted));
    const rows = expanded ? tasks.map((task) => {
      const ago = elapsed(new Date(Math.max(task.updatedAt, task.createdAt)).toISOString());
      return h_flex().id(`bot-thread-${key}-${task.threadId}`).min_h(28)
      .pl(36).pr(10).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); this.openBotChat(cx, project, bot, task.threadId); })
      .child(dot(task.activity === "waiting-on-you" || task.waitingForTeammates ? t.blocked : task.busy ? t.working : t.idle, 6))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(task.title || this.t("message")))
      .child(div().flex_none().text_size(10).text_color(t.dim).child(ago ? this.t(ago.key, { count: ago.count }) : "—"));
    }) : [];
    return { toggle, rows };
  }

  /** Logical task parents, then their exact phase threads across bots. */
  workflowSpaces(t, project, bots) {
    const list = v_flex().gap(4);
    for (const group of workflowConversationGroups(project.id, bots)) {
      const fold = `workflow-${group.key}`;
      list.child(this.sidebarSection(t, fold, `${group.taskId} · ${group.workflow}`, group.members.length));
      if (this.sidebarFolded.has(fold)) continue;
      for (const task of group.members) {
        const color = t[task.status] ?? t.idle;
        list.child(h_flex().id(`workflow-thread-${task.threadId}`).min_h(32).pl(22).pr(8).gap(8).items_center()
          .rounded(8).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.openBotChat(cx, project, task.bot, task.threadId))
          .tooltip(task.title)
          .child(dot(color, 6))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(`${task.phase} · ${task.bot.name}`))
          .child(div().text_size(10).text_color(t.muted).child(this.t(`agentGroup.${task.status}`))));
      }
    }
    return list;
  }

  sidebar(t, root) {
    const project = this.selectedProject();
    const compact = this.compact();
    root.border_r(1).border_color(t.input);
    if (this.error) {
      const key = { newer: "registryNewer", unsupportedOs: "unsupportedOs" }[this.error] ?? "registryCorrupt";
      return root.p(12).child(div().text_size(12).text_color(t.blocked).child(this.t(key)));
    }
    if (!project) {
      return root.p(12).child(div().text_size(12).text_color(t.muted).child(this.t("empty")));
    }
    const liveAgents = agents();
    const entry = detailCache.get(projectKey(project));
    const bots = this.botsOf(project);
    const flows = projectWorkflows(entry?.data?.workflows);
    const selected = this.focusedSpace();
    const onHome = selected && this.homeTab(selected)?.active;
    const route = this.routeOf(project.id);
    // Entries with a count read it from the page itself (pages/index.js).
    const counts = { bots: bots.length, flows: flows.length, processes: project.processes?.length ?? 0 };

    const switcherRow = (item, onClick, trailing) => {
      const state = this.stateOf(item);
      return h_flex().id(`environment-${item.id}`).p(8).gap(10).rounded(8).items_center().flex_none()
        .bg(item.id === project.id ? t.surface : "#00000000").border_1().border_color(item.id === project.id ? t.border : "#00000000")
        .cursor_pointer().hover((s) => s.bg(t.surface)).on_click(onClick)
        .child(h_flex().size(28).flex_none().items_center().justify_center().rounded(7).bg(t.accent)
          .child(mono(div()).text_size(13).font_semibold().text_color(t.accent_foreground).child(Array.from(item.name)[0]?.toUpperCase() ?? "")))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child(item.name))
          .child(mono(div()).text_size(11).text_color(t.muted).truncate()
            .child(state === "running" || !this.can(item, "open") ? `${item.slug ?? ""} · :${item.port}` : `${this.t(`state.${state}`)} · :${item.port}`)))
        .when(Boolean(trailing), (el) => el.child(trailing));
    };

    const list = v_flex().w_full().p(12).gap(14).flex_shrink_0();
    list.child(switcherRow(project, (_ev, cx) => { this.switcherOpen = !this.switcherOpen; cx.notify(); },
      icon("chevrons-up-down", 14, t.muted)));
    if (this.switcherOpen) {
      list.child(v_flex().id("environment-options").gap(4).children(this.projects.filter(({ id }) => id !== project.id).map((item) =>
        switcherRow(item, (_ev, cx) => {
          this.selectedId = item.id;
          this.switcherOpen = false;
          if (this.can(item, "open")) this.openProject(cx, item);
          cx.notify();
        }))));
    }

    const navH = compact ? 26 : 31;
    const navItem = (nav) => {
      const on = onHome && (nav.id === route.id || (nav.id === "home" && !pageById(route.id)));
      const count = nav.id in counts ? counts[nav.id] : nav.count?.(this, project) ?? null;
      return h_flex().id(`nav-${nav.id}`).h(navH).px(10).gap(10).rounded(8).items_center().flex_none()
        .bg(on ? t.selected : "#00000000").cursor_pointer().hover((s) => s.bg(on ? t.selected : t.hover))
        .on_click((_e, cx) => this.navigate(cx, project, nav.id))
        .child(icon(nav.icon, 16, on ? t.ansi5 : t.muted))
        .child(div().flex_1().text_size(13).font_medium().text_color(on ? t.foreground : t.muted).child(this.t(nav.label)))
        .when(count !== null && count > 0, (el) => el.child(mono(div()).h(15).px(7).flex().items_center().rounded_full().bg(t.raised)
          .text_size(10).font_medium().text_color(t.muted).child(this.n(count))));
    };
    // Pages the person may not read are hidden, as in the panel.
    const shownNav = [HOME_NAV, ...PAGES.filter((page) => page.nav !== false)]
      .filter((nav) => nav.id === "home" || (this.open(project) && nav.access(this, project)));
    list.child(v_flex().gap(2).children(shownNav.map(navItem)));
    // Pages the installed extensions declare, with their counters (docs/extensions-contract.md §9).
    const extEntries = this.open(project) ? sidebarEntries(this, project) : [];
    if (extEntries.length) {
      list.child(v_flex().gap(2).child(this.sidebarSection(t, "extensions", this.t("navExtensions"), extEntries.length))
        .children((this.sidebarFolded.has("extensions") ? [] : extEntries).map((entry) => {
          const on = onHome && route.id === "extpage" && route.arg === entry.key;
          const name = localized(this.lang, entry.name, entry.name_i18n);
          const counter = entry.counter?.count > 0 ? entry.counter : null;
          return h_flex().id(`ext-nav-${entry.key}`).h(navH).px(10).gap(10).rounded(8).items_center().flex_none()
            .bg(on ? t.selected : "#00000000").cursor_pointer().hover((s) => s.bg(on ? t.selected : t.hover))
            .on_click((_e, cx) => openExtensionPage(this, cx, project, entry))
            .child(chip(t, Array.from(name)[0]?.toUpperCase() ?? "?", 18))
            .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(on ? t.foreground : t.muted).child(name))
            .when(Boolean(counter), (el) => el.child(mono(div()).h(15).px(7).flex().items_center().rounded_full()
              .bg(counter.warn ? `${t.working}33` : t.raised).text_size(10).font_medium().text_color(counter.warn ? t.working : t.muted).child(this.n(counter.count))))
            .when(Boolean(entry.herdr), (el) => el.child(icon("arrow-right", 12, t.dim)));
        })));
    }

    if (this.githubProjectConfigured) {
    const githubSection = v_flex().gap(2).child(this.sidebarSection(t, "github-project", this.t("githubProject.title")));
    if (!this.sidebarFolded.has("github-project")) {
      githubSection.child(h_flex().id("github-project-board").h(navH).px(10).gap(10).rounded(8).items_center().flex_none()
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.openGithubProject(cx, project))
        .child(icon("git-branch", 16, t.muted))
        .child(div().text_size(13).text_color(t.foreground).child(this.t("githubProject.tasks"))));
    }
    list.child(githubSection);
    }

    // Agents across every Herdr space, followed by this environment's non-agent tabs.
    const spaceAgents = [...agents(), ...persistentBotAgents(project, bots)];
    const agentTabs = new Set(spaceAgents.map((agent) => agent.tab));
    const entries = [];
    for (const space of this.projectSpaces(project)) {
      for (const tab of space.tabs) {
        const lead = panes().find((pane) => pane.tab === tab.id);
        if (lead?.mod === "fyso" || agentTabs.has(tab.id)) continue;
        const botName = tab.name.includes(" · ") ? tab.name.split(" · ").slice(1).join(" · ") : null;
        const bot = botName && bots.find((item) => item.name === botName);
        if (bot?.id) {
          const row = spaceAgents.find((agent) => agent.fysoBot && agent.bot.id === bot.id);
          if (row && space.active && tab.active) row.focused = true;
        } else entries.push({ space, tab, lead });
      }
    }
    for (const agent of spaceAgents) agent.lastUsedAt = (shared("fyso.agentLastUsed") ?? this.agentLastUsed)?.[agent.address] ?? 0;
    const header = h_flex().h(24).pr(4).items_center().justify_between()
      .child(this.sidebarSection(t, "spaces", this.t("spaces")))
      .child(h_flex().id("space-new").size(22).items_center().justify_center().rounded(8).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(this.t("newAgent")).on_click((_e, cx) => { cx.stop_propagation(); run("fyso.newAgent"); })
        .child(icon("plus", 14, t.muted)));
    const spaceH = compact ? 26 : 30;
    const spaceList = v_flex().gap(4).child(header);
    if (!this.sidebarFolded.has("spaces")) {
    if (!entries.length && !spaceAgents.length) spaceList.child(div().px(10).text_size(12).text_color(t.muted).child(this.t("noSpaces")));
    for (const group of spaceAgentGroups(spaceAgents)) {
      spaceList.child(this.sidebarSection(t, `state-${group.status}`, this.t(`agentGroup.${group.status}`), group.members.length));
      for (const agent of this.sidebarFolded.has(`state-${group.status}`) ? [] : group.members) {
        const label = agent.pane_name || agent.title || agent.tab_name || agent.program?.name || agent.address;
        const tone = t[group.status] ?? t.idle;
        const conversations = agent.fysoBot ? this.botConversations(t, project, agent.bot) : null;
        spaceList.child(h_flex().id(`space-agent-${agent.address}`).h(spaceH).px(10).gap(8).rounded(8).items_center().flex_none()
          .bg(agent.focused ? t.hover : "#00000000").cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { if (agent.fysoBot) this.openBotChat(cx, project, agent.bot);
            else { this.markAgentUsed(agent.address); run("pane.focus", { pane: agent.pane }); cx.notify(); } })
          .tooltip(`${agent.space_name} · ${label}`)
          .child(agent.fysoBot ? (botDirectory.get(agent.botName)?.path
            ? mascot(t, botDirectory.get(agent.botName).path, label, 18, botDirectory.get(agent.botName)?.tint)
            : image("mods/fyso/icons/openmausbot.svg").w(18).h(18).flex_none())
            : agent.program?.icon ? (agent.program.tint ? svg(agent.program.icon).size(16).flex_none().text_color(t.foreground)
              : image(agent.program.icon).w(16).h(16).flex_none()) : icon("terminal", 14, tone))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().text_size(12).text_color(t.foreground).child(label))
            .child(div().truncate().text_size(10).text_color(t.muted).child(agent.fysoBot ? `Fyso · ${agent.space_name}` : `${agent.program?.name ?? "CLI"} · ${agent.space_name}`)))
          .when(Boolean(conversations), (el) => el.child(conversations.toggle))
          .when(group.status === "working", (el) => el.child(icon("rotate-ccw", 11, t.working).spin(900)))
          .when(group.status !== "working", (el) => el.child(dot(tone, 6))));
        for (const row of conversations?.rows ?? []) spaceList.child(row);
      }
    }
    for (const { space, tab, lead } of entries) {
      const botName = tab.name.includes(" · ") ? tab.name.split(" · ").slice(1).join(" · ") : null;
      const bot = botName ? botDirectory.get(botName) : null;
      const label = botName ?? tab.name;
      const shell = !lead?.program?.agent && lead?.mod !== "chat";
      const stateKey = tab.status ? `space.${tab.status}` : shell ? (tab.active && space.active ? "space.active" : null) : "space.idle";
      const tone = tab.status === "working" ? t.working : tab.status === "blocked" ? t.blocked : tab.status === "done" ? t.done
        : shell && tab.active ? t.ansi4 : t.idle;
      spaceList.child(h_flex().id(`space-${tab.id}`).h(spaceH).px(10).gap(10).rounded(8).items_center().flex_none()
        .bg(tab.active && space.active && !onHome ? t.hover : "#00000000").cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => { run("space.select", { id: space.id }); run("tab.select", { id: tab.id }); })
        .child(bot || lead?.mod === "chat" ? (bot?.path ? mascot(t, bot.path, label, 18, bot.tint)
            : image("mods/fyso/icons/openmausbot.svg").w(18).h(18).flex_none())
          : h_flex().size(18).flex_none().items_center().justify_center().rounded(5).bg(t.raised).child(icon("terminal", 12, t.muted)))
        .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(label))
        .when(tab.status === "working", (el) => el.child(icon("rotate-ccw", 11, t.working).spin(900)))
        .when(tab.status !== "working" && Boolean(stateKey), (el) => el.child(dot(tone, 6)))
        .when(Boolean(stateKey), (el) => el.child(div().text_size(11).text_color(t.muted).child(this.t(stateKey)))));
    }
    }
    list.child(spaceList);

    const viewport = v_flex().id("sidebar-list").flex_1().min_h(0).overflow_y_scrollbar().child(list);

    const state = this.stateOf(project);
    const footer = v_flex().flex_none().px(12).pt(10).pb(12).gap(2).border_t(1).border_color(t.input)
      .child(this.identity(t, project))
      .child(h_flex().id("settings").h(33).px(10).gap(10).rounded(8).items_center().cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click(() => run("app.settings"))
        .child(icon("sliders", 16, t.muted))
        .child(div().flex_1().text_size(13).font_medium().text_color(t.muted).child(this.t("settings")))
        .child(kbd(t, this.shortcutLabel("app.settings", "cmd-,"))));
    const machine = this.hostAllows(project, "machine:write");
    if (this.can(project, "stop")) {
      footer.child(this.footerAction(t, "stop-env", "square", this.t("stopEnv"), (_e, cx) => this.task(cx, project, "down"), !machine && "framework:machine:write"));
    } else if (this.can(project, "start")) {
      footer.child(this.footerAction(t, "start-env", "play", this.t("startEnv"), (_e, cx) => this.task(cx, project, "up"), !machine && "framework:machine:write"));
    } else {
      footer.child(h_flex().h(31).px(10).gap(10).items_center().child(dot(t.working, 6, true))
        .child(div().text_size(13).text_color(t.muted).child(this.t(`state.${state}`))));
    }
    return root.child(viewport).child(footer);
  }

  /** A footer action; `locked` (the capability it needs) shows it disabled with a lock and the reason. */
  footerAction(t, id, glyph, label, onClick, locked) {
    const row = h_flex().id(id).h(31).px(10).gap(10).rounded(8).items_center()
      .child(icon(glyph, 16, t.muted))
      .child(div().flex_1().text_size(13).font_medium().text_color(t.muted).child(label));
    if (locked) return row.opacity(0.55).tooltip(this.t("access.locked", { capability: locked })).child(icon("lock", 13, t.muted));
    return row.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick);
  }

  /** A button that, without `capability` granted, is shown locked with the reason (PermisosEstados). */
  gated(t, id, options, ok, capability) {
    if (ok) return button(t, id, options);
    return button(t, id, { ...options, onClick: undefined, disabled: true, leading: icon("lock", 12, t.muted),
      tooltip: this.t("access.locked", { capability }) });
  }

  /** One line under the department: role and freedom preset. */
  identityLine(access) {
    const preset = access.policy?.preset ? this.t(`preset.${access.policy.preset}`) : null;
    if (access.admin) return this.t("identity.admin");
    const first = access.departments?.[0];
    if (first && preset) return this.t("identity.member", { department: first.name, preset });
    if (preset) return this.t("identity.memberPlain", { preset });
    return access.person?.email ?? "Fyso Business";
  }

  /** The person in the sidebar footer: signed in, signed out, local access, or checking. */
  identity(t, project) {
    const access = this.accessOf(project);
    const row = (id) => h_flex().id(id).min_h(40).px(8).py(4).gap(10).rounded(8).items_center();
    if (access.state === "unmanaged") {
      return row("identity").child(h_flex().size(28).flex_none().items_center().justify_center().rounded_full().bg(t.raised)
        .child(icon("check", 14, t.muted)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(this.t("identity.local")));
    }
    if (access.state === "signed-in" || access.state === "no-access" || access.state === "revoked") {
      const name = access.person?.name ?? access.person?.user ?? "—";
      const el = v_flex().gap(4).child(row("identity").cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.accountOpen = !this.accountOpen; cx.notify(); })
        .child(h_flex().size(28).flex_none().items_center().justify_center().rounded_full().bg(t.accent)
          .child(mono(div()).text_size(11).font_semibold().text_color(t.accent_foreground).child(initials(name))))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child(name))
          .child(div().text_size(11).text_color(t.muted).truncate().child(this.identityLine(access))))
        .child(icon("chevrons-up-down", 14, t.muted)));
      if (this.accountOpen) el.child(this.accountMenu(t, project, access));
      return el;
    }
    if (access.state === "checking" || access.state === "signing-in") {
      return row("identity").child(dot(t.working, 6, true))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(this.t(access.state === "checking" ? "identity.checking" : "signin.waiting")));
    }
    return row("identity").cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.signIn(cx, project))
      .child(h_flex().size(28).flex_none().items_center().justify_center().rounded(7).bg(t.accent)
        .child(mono(div()).text_size(13).font_semibold().text_color(t.accent_foreground).child("F")))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_medium().text_color(t.foreground).child(this.t("identity.signIn")));
  }

  accountMenu(t, project, access) {
    const menu = v_flex().p(8).gap(6).rounded(10).border_1().border_color(t.border).bg(t.surface);
    menu.child(eyebrow(t, this.t("account.departments")));
    if (!access.departments?.length) menu.child(div().text_size(12).text_color(t.muted).child(this.t("account.noDepartments")));
    for (const [index, department] of (access.departments ?? []).entries()) {
      menu.child(h_flex().id(`department-${index}`).gap(8).items_center().justify_between()
        .child(div().min_w(0).truncate().text_size(12).text_color(t.foreground).child(department.name))
        .when(Boolean(department.role), (el) => el.child(div().flex_none().text_size(11).text_color(t.muted).child(department.role))));
    }
    if (access.policy?.preset) {
      menu.child(h_flex().pt(4).gap(8).items_center().justify_between().border_t(1).border_color(t.border)
        .child(div().text_size(12).text_color(t.muted).child(this.t("account.freedom")))
        .child(badge(t, this.t(`preset.${access.policy.preset}`), "violet")));
    }
    const item = (id, glyph, label, onClick) => h_flex().id(id).h(28).px(6).gap(8).rounded(6).items_center().cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(onClick)
      .child(icon(glyph, 14, t.muted)).child(div().text_size(12).text_color(t.foreground).child(label));
    return menu
      .child(item("account-switch", "rotate-ccw", this.t("account.switch"), (_e, cx) => this.signOut(cx, project, (cx) => this.signIn(cx, project))))
      .child(item("account-sign-out", "log-out", this.t("account.signOut"), (_e, cx) => this.signOut(cx, project)));
  }

  /** Nav items: the home, a section of the home, or a tab of logs. */
  navigate(cx, project, id, arg = null) {
    const space = this.focusedSpace() ?? this.projectSpaces(project)[0];
    if (space) this.ensureHome(cx, project, space, true);
    else this.openProject(cx, project);
    this.goto(project, id, arg);
  }

  /** Select a page (and an argument such as a bot id) for this environment; every part of the mod sees it. */
  goto(project, id, arg = null) {
    setShared(`fyso.page.${project.id}`, { id, arg, n: Date.now() });
  }

  statusBar(t) {
    const bar = h_flex().size_full().px(12).gap(12).items_center().overflow_hidden().bg(t.chrome)
      .border_t(1).border_color(t.input).text_size(11);
    if (!statusSnapshot) return bar.child(div().text_color(t.muted).child(this.t("selectSpace")));
    const counts = agentSummary(agents(), statusSnapshot.spaces);
    const metric = metricSummary(statusSnapshot.state, counts, statusSnapshot.usage);
    const sep = () => div().w(1).h(12).flex_none().bg(t.input);
    const item = (color, label) => h_flex().gap(6).items_center().flex_none()
      .child(dot(color)).child(div().text_color(t.muted).child(label));
    const stateColor = { running: t.done, starting: t.working, stopping: t.working, failed: t.blocked }[metric.state] ?? t.idle;
    const branch = spaces().find((space) => space.active)?.branch;
    return bar
      .child(h_flex().gap(6).items_center().flex_none().child(dot(stateColor))
        .child(div().font_medium().text_color(t.foreground).child(`${statusSnapshot.name} · ${this.t(`state.${metric.state}`)}`)))
      .child(sep())
      .child(item(t.working, this.t("workingCount", { count: metric.working })))
      .child(item(t.blocked, this.t("needCount", { count: metric.blocked })))
      .child(div().flex_1())
      .child(div().flex_none().text_color(t.muted).child(this.usageLabel(metric)))
      .when(Boolean(branch), (el) => el.child(sep()).child(h_flex().gap(5).items_center().flex_none()
        .child(icon("git-branch", 12, t.muted)).child(mono(div()).text_color(t.muted).child(branch))))
      .child(sep())
      .child(h_flex().id("status-commands").gap(6).items_center().flex_none().cursor_pointer().on_click(() => run("fyso.palette"))
        .child(div().text_color(t.muted).child(this.t("commands")))
        .child(kbd(t, this.shortcutLabel("fyso.palette", "cmd-k"))));
  }

  // ---- sub-agents of the focused agent (read-only) --------------------------------------

  /** Show the block only while the focused agent has direct children. */
  followSubagentsBlock(cx) {
    cx.spawn(async (cx) => {
      let last = null;
      for (;;) {
        const want = shownSubagents(subagentMemory, terminals(), subagentParent(focused())).length > 0;
        const command = visibilityCommand(layoutNode(layout(), SUBAGENTS_NODE), want, last, Date.now());
        if (command) {
          last = { want, at: Date.now() };
          run(command, { id: SUBAGENTS_NODE });
        }
        await cx.sleep(SUBAGENT_TICK_MS);
      }
    });
  }

  initSubagents(cx) {
    cx.spawn(async (cx) => {
      await this.loadStrings();
      cx.notify();
      let readAt = 0;
      for (;;) {
        const switched = followParent(subagentMemory, subagentParent(focused()));
        if (switched) cx.notify();
        const { parent, generation } = subagentMemory;
        // Skip reads while the window is hidden; resume on the next visible tick.
        if (parent && window()?.visible !== false && (switched || Date.now() - readAt >= SUBAGENT_READ_MS)) {
          readAt = Date.now();
          await readRound(subagentMemory, parent, generation, terminals(), subagentHc, SUBAGENT_READS);
          cx.notify();
        }
        await cx.sleep(SUBAGENT_TICK_MS);
      }
    });
  }

  subagentsView(t) {
    const parent = subagentParent(focused());
    const own = subagentMemory.parent === parent;
    const children = shownSubagents(subagentMemory, terminals(), parent);
    // Read-only: presses stop here, so the block never takes focus from the parent's pane.
    const root = v_flex().id("fyso-subagents").size_full().min_h(0).px(12).pb(12).gap(8).bg(t.canvas)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    if (!parent || !children.length) return root;
    const owner = terminals().find((x) => x?.address === parent);
    const ownerName = owner?.name || owner?.template || owner?.program?.name || parent;
    return root
      .child(h_flex().flex_none().h(28).gap(8).items_center()
        .child(eyebrow(t, this.t("subagents.title")))
        .child(mono(div()).text_size(11).text_color(t.dim).child(this.n(children.length)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(this.t("subagents.of", { name: ownerName })))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(this.t("subagents.readOnly"))))
      .child(h_flex().id("subagents-row").flex_1().min_h(0).gap(12).overflow_x_scroll().children(children.map((child) => {
        const read = own ? subagentMemory.reads.get(readKey(parent, child.address)) : null;
        const state = subagentState(child);
        const note = !read ? this.t("subagents.reading")
          : read.error === "unreadable" ? this.t("subagents.unreadable")
          : this.t("subagents.noOutput");
        return subagentCard(t, `subagent-${child.address}`, {
          name: child.name, machine: child.machine, state, lines: read?.lines, note,
          stateLabel: this.t(`subagents.state.${state}`, { code: child.exitCode ?? "" }),
        });
      })));
  }

  usageLabel(metric) {
    return metric.turns === null ? this.t("usageUnavailable") : this.t("turnCount", { count: metric.turns });
  }

  // ---- home -----------------------------------------------------------------------------

  setupItems(t, project, daily) {
    const setup = daily?.runs.get("fyso-setup-check");
    const out = setup?.output;
    const items = [];
    for (const engine of out?.engines ?? []) items.push({ id: `engine-${engine.id}`, label: engine.label, ok: engine.ok === true, fix: engine.ok ? null : engine.fixHint });
    items.push({ id: "bots", label: this.t("setupBots"), ok: out?.bots === true });
    items.push({ id: "dagu", label: this.t("setupDagu"), ok: out?.dagu === true });
    return items;
  }

  statusBadge(t, state, live) {
    const map = { running: "success", completed: "success", starting: "warning", stopping: "warning", failed: "danger", missing: "danger",
      partial: "warning", blocked: "danger", working: "info", waiting: "warning" };
    return badge(t, this.t(`state.${state}`), map[state] ?? "neutral", live ?? ["starting", "stopping"].includes(state));
  }

  homeView(t) {
    const project = this.projects[0];
    const viewport = v_flex().id("fyso-home-scroll").size_full().min_h(0).bg(t.canvas).overflow_y_scrollbar()
      .track_scroll(this.scroll).px(28).py(20).gap(14)
      .on_size_change((size, cx) => {
        const width = size.width / (Number(settings()?.zoom) || 1);
        if (Math.abs((this.width ?? 0) - width) > 1) { this.width = width; cx.notify(); }
      });
    if (!project || !this.can(project, "open")) {
      return viewport.child(div().text_size(13).text_color(t.muted).child(this.t("selectSpace")));
    }
    const access = this.accessOf(project);
    if (["signed-out", "signing-in", "no-access", "revoked"].includes(access.state)) {
      return viewport.child(this.accessPanel(t, project, access));
    }
    const can = (capability) => this.allows(project, capability);
    const shell = this.hostAllows(project, "shell");
    const compact = this.compact();
    const detail = this.details.get(project.id);
    const daily = this.daily.get(project.id);
    const route = this.routeOf(project.id);
    const page = pageById(route.id);
    if (page) {
      // A native screen: the page gets the same facts the home draws from.
      const online = project.state === "running" && !!daily;
      const ctx = {
        state: this.pageState(page.id), route, width: this.width ?? 1200, wide: (this.width ?? 1200) >= 860, compact, can, shell, online,
        detail, daily, access, bots: daily?.merged ?? mergeBots(detail?.data?.bots, daily?.roster),
        flows: projectWorkflows(detail?.data?.workflows),
      };
      viewport.pb(24);
      if (page.access(this, project)) {
        const body = viewport.child(page.render(this, t, project, ctx));
        const layer = page.modal?.(this, t, project, ctx);
        // A modal sits above the scroll area, over the whole tab.
        return layer ? v_flex().id("fyso-home-layer").size_full().min_h(0).relative().child(body).child(layer) : body;
      }
      return viewport.child(this.lockedPage(t, page));
    }
    const usage = daily?.usage;
    const spaceIds = new Set(this.projectSpaces(project).map(({ id }) => id));
    const live = agents().filter((agent) => spaceIds.has(agent.space));
    const snapshot = daily?.runs.get("fyso-snapshot");
    const online = project.state === "running" && !!daily;
    const metric = metricSummary(project.state, agentSummary(live, spaceIds), usage, snapshot, daily?.pending.has("fyso-snapshot"));
    const bots = daily?.merged ?? mergeBots(detail?.data?.bots, daily?.roster);
    const flows = projectWorkflows(detail?.data?.workflows);
    const wide = (this.width ?? 1200) >= 860;
    const inner = (this.width ?? 1200) - 56;
    const sections = {};
    const children = [];
    const add = (ids, el) => { for (const id of [].concat(ids)) sections[id] = children.length; children.push(el.flex_shrink_0()); };

    // Header
    const running = project.state === "running";
    const subtitle = running ? this.t("homeRunning") : project.state === "stopped" ? this.t("homeStopped") : this.t(`state.${this.stateOf(project)}`);
    const saving = daily?.pending.has("fyso-snapshot") || workflowStatus(snapshot?.status) === "running";
    add("home", h_flex().w_full().gap(16).items_end().justify_between()
      .child(v_flex().min_w(0).gap(4)
        .child(mono(div()).text_size(11).font_medium().text_color(t.muted).child(`${this.t("environment").toUpperCase()} · ${project.name.toUpperCase()}`))
        .child(div().text_size(22).font_semibold().text_color(t.foreground).child(this.t("home")))
        .child(div().text_size(13).text_color(t.muted).child(subtitle)))
      .child(h_flex().gap(8).flex_none()
        .when(online, (el) => el.child(this.gated(t, "save", { label: this.t("save"), icon: "save", size: "md", disabled: saving,
          onClick: (_e, cx) => this.startWorkflow(cx, project, daily, "fyso-snapshot") }, can("workflow:fyso-snapshot:run"), "workflow:fyso-snapshot:run")))
        .child(this.gated(t, "new-agent", { label: this.t("newAgent"), icon: "plus", variant: "violet", size: "md", onClick: () => run("fyso.newAgent") }, shell, "framework:shell"))));
    // Access notices under the header (PermisosEstados): the session ended, or the gateway could not say.
    if (access.state === "expired" || access.state === "unreachable") add("notice", this.accessNotice(t, project, access));

    // Stat cards
    const stat = (id, label, glyph, body) => card(t, id).flex_1().min_w(150).px(16).py(12).gap(6)
      .child(h_flex().h(16).items_center().justify_between().child(eyebrow(t, label)).when(Boolean(glyph), (el) => el.child(icon(glyph, 14, t.dim))))
      .child(body);
    const stateColor = { running: t.done, starting: t.working, stopping: t.working, failed: t.blocked }[this.stateOf(project)] ?? t.idle;
    const procCount = project.processes?.length ?? 0;
    const botCount = bots.length;
    const available = bots.filter((bot) => bot.state === "idle").length;
    const turns = metric.turns;
    const tokens = usage && usage.input !== null && usage.output !== null ? usage.input + usage.output : null;
    const saved = clockLabel(snapshot?.finishedAt);
    const savedText = saved ? (saved.when ? `${this.t(`when.${saved.when}`)}, ${saved.time}` : saved.date) : this.t("noSave");
    const result = snapshot?.output;
    const bars = recentDays(usage?.daily);
    const peak = Math.max(1, ...bars.map((bar) => bar.turns));
    add("stats", h_flex().w_full().gap(12)
      .child(stat("stack", this.t("stack"), "activity", v_flex().gap(6)
        .child(h_flex().gap(8).items_center().child(dot(stateColor, 8, ["starting", "stopping"].includes(this.stateOf(project))))
          .child(div().text_size(22).font_semibold().text_color(t.foreground).child(this.t(`state.${this.stateOf(project)}`))))
        .child(mono(div()).text_size(11).text_color(t.muted).truncate().child(this.t("stackLine", { slug: project.slug, port: project.port, count: procCount })))))
      .child(stat("bots-stat", this.t("bots"), "bot", v_flex().gap(6)
        .child(h_flex().gap(6).items_end().child(div().text_size(24).font_semibold().text_color(t.foreground).child(this.n(available || (daily?.roster ? 0 : botCount))))
          .child(div().pb(2).text_size(13).text_color(t.muted).child(this.t("botsAvailable"))))
        .child(div().text_size(11).text_color(t.muted).child(`${this.t("workingCount", { count: metric.working })} · ${this.t("needCount", { count: metric.blocked })}`))))
      .child(stat("usage-stat", this.t("turnsMonth"), "bar-chart", v_flex().gap(6)
        .child(h_flex().items_center().justify_between()
          .child(div().text_size(24).font_semibold().text_color(t.foreground).child(turns === null ? "—" : this.n(turns)))
          .when(turns > 0, (el) => el.child(h_flex().h(24).gap(2).items_end().children(bars.map((bar) =>
            div().w(8).h(Math.max(2, Math.round(24 * bar.turns / peak))).rounded(2).bg(bar.turns ? t.accent : t.raised))))))
        .child(mono(div()).text_size(11).text_color(t.muted).child(tokens === null ? this.t("noTokens") : this.t("tokensLine", { count: tokens })))))
      .child(stat("save-stat", this.t("lastSave"), null, v_flex().gap(6)
        .child(div().text_size(22).font_semibold().text_color(t.foreground).truncate().child(savedText))
        .child(h_flex().gap(6).items_center().when(Boolean(snapshot) || saving, (el) => el.child(this.statusBadge(t, saving ? "running" : metric.saveState)))
          .when(result === "no changes", (el) => el.child(div().text_size(11).text_color(t.muted).child(this.t("noChanges"))))
          .when(Boolean(result) && result !== "no changes", (el) => el.child(mono(div()).text_size(11).text_color(t.muted).child(this.t("savedCommit", { hash: String(result).split(" ")[1] ?? "" }))))))));

    // Needs you
    const blocked = live.filter((agent) => agent.status === "blocked");
    if (blocked.length) {
      add("needs", card(t, "needs-you").border_color(`${t.blocked}66`)
        .child(cardHead(t, this.t("needsYou"), this.t("needsYouHint")))
        .children(blocked.map((agent) => h_flex().id(agent.address).h(34).px(16).gap(10).items_center().border_t(1).border_color(t.border)
          .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => run("agent.focus", { terminal: agent.address }))
          .child(dot(t.blocked)).child(div().flex_1().text_size(13).text_color(t.foreground).truncate().child(agent.title?.trim() || agent.program.name))
          .child(badge(t, this.t("agent.blocked"), "danger")))));
    }

    // Bots and setup
    const rowH = compact ? 30 : 37;
    const chiefs = bots.filter((bot) => bot.chief).map((bot) => bot.name);
    const botSub = botCount ? this.t("botsSub", { count: botCount }) + (chiefs.length ? ` · ${this.t("chiefIs", { name: chiefs[0] })}` : "") : null;
    const botCard = card(t, "bots").child(cardHead(t, this.t("bots"), botSub,
      button(t, "bots-all", { label: this.t("seeAll"), icon: "arrow-right", variant: "ghost", onClick: (_e, cx) => this.navigate(cx, project, "bots") })));
    if (!detail?.data) botCard.child(div().px(16).py(12).text_size(12).text_color(t.muted).child(this.t(detail ? "inventoryUnavailable" : "loading")));
    else if (!bots.length) botCard.child(div().px(16).py(12).text_size(12).text_color(t.muted).child(this.t("emptyBots")));
    bots.forEach((bot, index) => {
      const row = h_flex().id(`bot-${index}`).h(rowH).pl(16).pr(12).gap(12).items_center().flex_none()
        .border_t(1).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_mouse_move((e) => { this.pointer = e.position; })
        .on_hover((hovered, cx) => this.hoverBotCard(cx, project, bot, hovered))
        .on_click((_e, cx) => bot.id && online && this.openBotChat(cx, project, bot))
        .child(h_flex().flex_1().min_w(0).gap(10).items_center()
          .child(mascot(t, bot.mascotPath, bot.name, 22, botTint(bot.color)))
          .child(div().text_size(13).font_medium().text_color(t.foreground).flex_none().child(bot.name))
          .when(Boolean(botRole(bot)), (el) => el.child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(botRole(bot)))))
        .when(Boolean(bot.model), (el) => el.child(mono(div()).flex_none().text_size(11).text_color(t.muted).child(bot.model)))
        .child(this.botBadge(t, bot))
        .child(this.gated(t, `chat-${index}`, { label: this.t("message"), icon: "message", variant: "ghost", disabled: !(online && bot.id),
          onClick: (_e, cx) => { cx.stop_propagation(); this.openBotChat(cx, project, bot); } }, can("app:omb"), "app:omb"));
      botCard.child(row);
    });

    const items = this.setupItems(t, project, daily);
    const saveOk = ["completed", "partial"].includes(workflowStatus(snapshot?.status));
    const ready = items.filter((item) => item.ok).length + (saveOk ? 1 : 0);
    const total = items.length + 1;
    const setupCard = card(t, "setup").child(cardHead(t, this.t("setup"), this.t("setupHint"),
      h_flex().gap(8).items_center()
        .child(mono(div()).text_size(12).text_color(t.ansi5).child(`${ready}/${total}`))
        .when(online && !daily?.pending.has("fyso-setup-check"), (el) => el.child(this.gated(t, "check-now", { label: this.t("checkNow"), variant: "ghost", size: "xs",
          onClick: (_e, cx) => this.startWorkflow(cx, project, daily, "fyso-setup-check") }, can("workflow:fyso-setup-check:run"), "workflow:fyso-setup-check:run")))));
    setupCard.child(div().px(16).pt(12).pb(4).child(h_flex().h(6).w_full().rounded_full().bg(t.raised).overflow_hidden()
      .child(div().h(6).flex_basis(0).flex_grow(ready).bg(t.accent))
      .child(div().h(6).flex_basis(0).flex_grow(Math.max(0, total - ready)))));
    const stepRow = (id, ok, label, extra) => h_flex().id(id).min_h(35).gap(10).items_center().border_b(1).border_color(t.border)
      .child(icon(ok ? "circle-check" : "circle", 16, ok ? t.done : t.dim))
      .child(div().flex_1().min_w(0).text_size(13).text_color(t.foreground).truncate().child(label))
      .child(extra ?? badge(t, this.t(setupStep(ok)), ok ? "success" : "neutral"));
    const steps = v_flex().px(16).pb(8);
    for (const item of items) {
      steps.child(stepRow(item.id, item.ok, item.label, !item.ok && item.fix && ["claude /login", "codex login --device-auth", "pi auth login openai-codex", "mise run engine:pi"].includes(item.fix)
        ? this.gated(t, `fix-${item.id}`, { label: this.t("fixEngine"), variant: "secondary", size: "xs", onClick: (_e, cx) => {
          const argv = item.fix.split(" ");
          this.shellTab(cx, project, this.t("fixEngine"), argv[0] === "mise" ? argv : withProjectEnv(argv));
        } }, shell, "framework:shell") : undefined));
    }
    steps.child(stepRow("save-step", saveOk, this.t("lastSave"), h_flex().gap(8).items_center()
      .child(saving ? badge(t, this.t("state.running"), "warning", true) : badge(t, this.t(setupStep(saveOk)), saveOk ? "success" : "neutral"))
      .when(online && !saving, (el) => el.child(this.gated(t, "save-step-button", { label: this.t("save"), icon: "save", size: "xs",
        onClick: (_e, cx) => this.startWorkflow(cx, project, daily, "fyso-snapshot") }, can("workflow:fyso-snapshot:run"), "workflow:fyso-snapshot:run")))));
    setupCard.child(steps);

    // Cards of pages the person may not read are left out, as the panel hides those pages.
    const showBots = can("action:bots:list");
    const showSetup = can("page:panel:setup");
    if (wide && showBots && showSetup) {
      const botsW = Math.floor((inner - 12) * 755 / 1144);
      add("bots", h_flex().w_full().gap(12).items_stretch()
        .child(botCard.w(botsW).flex_none()).child(setupCard.flex_1()));
    } else {
      if (showBots) add("bots", botCard);
      if (showSetup) add("setup", setupCard);
    }

    // Workflows, new agent, processes, usage
    const col = { name: 96, state: 104 };
    const flowCard = card(t, "flows").child(cardHead(t, this.t("workflows"), this.t("flowsSub", { count: flows.length }),
      button(t, "flow-new", { label: this.t("newFlow"), icon: "plus", variant: "ghost", onClick: () => this.openUrl(`${project.urls.panel.replace(/\/+$/, "")}/#/apps/dagu`) })));
    if (detail?.data && !flows.length) flowCard.child(div().px(16).py(12).text_size(12).text_color(t.muted).child(this.t("emptyWorkflows")));
    if (flows.length) {
      flowCard.child(h_flex().h(34).px(16).gap(12).items_center().border_t(1).border_color(t.border)
        .child(eyebrow(t, this.t("colName")).w(col.name).flex_none())
        .child(eyebrow(t, this.t("colState")).w(col.state).flex_none())
        .child(eyebrow(t, this.t("colLast")).flex_1().min_w(0)));
    }
    for (const { name, runnable } of flows) {
      const run_ = daily?.runs.get(name);
      const pending = daily?.pending.has(name) || workflowStatus(run_?.status) === "running";
      const status = pending ? "running" : run_?.unavailable || run_ === undefined ? "unknown" : workflowStatus(run_?.status);
      const ago = elapsed(run_?.finishedAt);
      flowCard.child(h_flex().id(`workflow-${name}`).min_h(compact ? 34 : 45).px(16).gap(12).items_center().border_t(1).border_color(t.border)
        .child(mono(div()).w(col.name).flex_none().text_size(12).text_color(t.foreground).truncate().child(name))
        .child(div().w(col.state).flex_none().child(this.statusBadge(t, status, pending)))
        .child(mono(div()).flex_1().min_w(40).text_size(11).text_color(t.muted).truncate().child(ago ? this.t(ago.key, { count: ago.count }) : "—"))
        .child(h_flex().gap(4).flex_none()
          .child(!runnable ? button(t, `flow-config-${name}`, { label: this.t("workflowParameters"), variant: "ghost", onClick: () => this.openUrl(`${project.urls.panel.replace(/\/+$/, "")}/#/apps/dagu`) })
            : this.gated(t, `flow-run-${name}`, { label: this.t("runWorkflow"), icon: "play", disabled: !online || pending, onClick: (_e, cx) => this.startWorkflow(cx, project, daily, name) },
              can(`workflow:${name}:run`), `workflow:${name}:run`))
          .when(online && Boolean(run_?.id) && can(`workflow:${name}:read`), (el) => el.child(button(t, `flow-log-${name}`, { icon: "file-text", variant: "ghost", tooltip: this.t("logs"),
            onClick: (_e, cx) => this.openTab(cx, project, `${this.t("logs")} · ${name}`, logTab(project, name, run_.id, this.t("actionUnavailable"), this.t("closeTab")), null, null, true) })))));
    }

    const agentCard = card(t, "launchers").child(cardHead(t, this.t("newAgent"), null, kbd(t, this.shortcutLabel("fyso.newAgent", "cmd-n"))));
    const chips = h_flex().px(16).pt(4).pb(14).gap(6).flex_wrap().border_t(1).border_color(t.border).pt(12);
    if (!this.installed.length && !(detail?.roles?.length)) chips.child(div().text_size(12).text_color(t.muted).child(this.t("noAgents")));
    const launcher = (id, label, onClick) => {
      const el = h_flex().id(id).h(28).pl(3).pr(10).gap(7).items_center().rounded(8).bg(t.raised).border_1().border_color(t.input)
        .child(chip(t, initials(label), 22)).child(div().text_size(12).font_medium().text_color(t.foreground).child(label));
      return shell ? el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(onClick)
        : el.opacity(0.55).tooltip(this.t("access.locked", { capability: "framework:shell" })).child(icon("lock", 12, t.muted));
    };
    for (const agent of this.installed) chips.child(launcher(agent.key, agent.name, (_e, cx) => this.shellTab(cx, project, agent.name, withProjectEnv(agent.run))));
    for (const role of detail?.roles ?? []) chips.child(launcher(`role-${role.name}`, role.name, (_e, cx) => this.shellTab(cx, project, role.name, withProjectEnv(role.argv), role.instructions)));
    chips.child(this.gated(t, "doctor", { label: this.t("doctor"), icon: "activity", variant: "outline",
      onClick: (_e, cx) => this.shellTab(cx, project, this.t("doctor"), DOCTOR) }, shell, "framework:shell"));
    agentCard.child(chips);

    const list = (project.processes ?? []).filter((process) => typeof process.name === "string")
      .sort((a, b) => a.name.localeCompare(b.name));
    const runningCount = list.filter((process) => processState(process) === "running").length;
    const failed = stoppedProcesses(list);
    const processCard = card(t, "processes").child(cardHead(t, this.t("processes"), list.length ? this.t("processesSub", { running: this.n(runningCount), total: this.n(list.length) }) : null,
      failed.length ? this.gated(t, "restart", { label: this.t("restart"), icon: "history", variant: "ghost", onClick: (_e, cx) => this.restartFailed(cx, project) },
        this.hostAllows(project, "machine:write"), "framework:machine:write") : null));
    if (!list.length) processCard.child(div().px(16).py(12).text_size(12).text_color(t.muted).child(this.t("noProcesses")));
    for (const process of list) {
      const state = processState(process);
      const color = { running: t.done, failed: t.blocked, starting: t.working }[state] ?? t.idle;
      processCard.child(h_flex().id(process.name).h(compact ? 26 : 31).pl(16).pr(8).gap(10).items_center().border_t(1).border_color(t.border)
        .child(dot(color, 6, state === "starting"))
        .child(mono(div()).flex_1().min_w(0).text_size(12).text_color(t.foreground).truncate().child(process.name))
        .child(div().flex_none().text_size(11).text_color(state === "running" ? t.ansi2 : color).child(this.t(`state.${state}`)))
        .child(button(t, `logs-${process.name}`, { label: this.t("logs"), variant: "ghost", size: "xs",
          onClick: (_e, cx) => this.openTab(cx, project, `${this.t("logs")} · ${process.name}`, processLogTab(project, process.name, this.t("actionUnavailable"))) })));
    }

    const months = this.lang === "en"
      ? ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
      : ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
    const month = months[new Date().getUTCMonth()];
    // The mod runtime has no Intl: group thousands by hand.
    const number = (value) => value === null || value === undefined ? "—" : this.n(value);
    const usageCard = card(t, "consumption").child(cardHead(t, this.t("consumptionTitle"), `UTC · ${month}`,
      button(t, "usage-detail", { label: this.t("detail"), variant: "ghost", onClick: (_e, cx) => this.navigate(cx, project, "usage") })));
    const body = v_flex().px(16).py(12).gap(12).border_t(1).border_color(t.border);
    if (!usage) body.child(div().text_size(12).text_color(t.muted).child(this.t("noConsumption")));
    else {
      body.child(h_flex().gap(12)
        .child(v_flex().flex_1().gap(2).child(eyebrow(t, this.t("turns"))).child(div().text_size(22).font_semibold().text_color(t.foreground).child(number(usage.turns))))
        .child(v_flex().flex_1().gap(2).child(eyebrow(t, this.t("tokens"))).child(div().text_size(22).font_semibold().text_color(t.foreground).child(number(tokens)))));
      body.child(h_flex().h(109).gap(6).items_end().children(bars.map((bar, index) =>
        v_flex().flex_1().h_full().gap(6).justify_end().items_center()
          .child(v_flex().flex_1().w_full().justify_end().child(div().w_full().h(Math.max(2, Math.round(90 * bar.turns / peak))).rounded_t(3).bg(bar.turns && index === bars.length - 1 ? t.accent : bar.turns ? t.accent : t.raised)))
          .child(mono(div()).text_size(10).text_color(t.muted).child(bar.label)))));
      if (!usage.turns) body.child(div().text_size(11).text_color(t.muted).child(this.t("noConsumptionMonth")));
      else if (usage.api !== null || usage.estimated !== null || usage.equivalent !== null) {
        body.child(div().text_size(11).text_color(t.muted).child(this.t("usageCosts", Object.fromEntries(
          ["api", "estimated", "equivalent", "unclassified"].map((key) => [key, usage[key]?.toFixed(2) ?? "—"])))));
      }
    }
    usageCard.child(body);

    const showFlows = can("action:workflows:list");
    const showProcesses = this.hostAllows(project, "machine:read");
    const showUsage = can("page:panel:observability");
    if (wide && showFlows && showProcesses && showUsage) {
      const avail = inner - 24;
      const leftW = Math.floor(avail * 441 / 1119);
      const midW = Math.floor(avail * 339 / 1119);
      add(["flows", "processes", "usage"], h_flex().w_full().gap(12).items_stretch()
        .child(v_flex().w(leftW).flex_none().gap(12).child(flowCard).child(agentCard))
        .child(processCard.w(midW).flex_none())
        .child(usageCard.flex_1()));
    } else if (wide) {
      const columns = [v_flex().flex_1().min_w(0).gap(12).when(showFlows, (el) => el.child(flowCard)).child(agentCard)];
      if (showProcesses) columns.push(processCard.flex_1());
      if (showUsage) columns.push(usageCard.flex_1());
      add(["flows", "processes", "usage"], h_flex().w_full().gap(12).items_stretch().children(columns));
    } else {
      if (showFlows) add("flows", flowCard);
      add("launchers", agentCard);
      if (showProcesses) add("processes", processCard);
      if (showUsage) add("usage", usageCard);
    }

    // Jump to the section the sidebar asked for, once per request.
    const request = shared("fyso.section");
    if (request && request.n !== this.seen) {
      this.seen = request.n;
      if (request.n > Date.now() - 4000 && sections[request.id] !== undefined) this.scroll.scroll_to_item(sections[request.id]);
    }
    return viewport.children(children);
  }

  /** A page the person's access does not include: say which capability, never show its data. */
  lockedPage(t, page) {
    return h_flex().w_full().pt(48).justify_center().child(v_flex().id("page-locked").w_full().max_w(520).p(24).gap(10).rounded(12)
      .border_1().border_color(t.border).bg(t.surface)
      .child(icon("lock", 20, t.ansi5))
      .child(div().text_size(18).font_semibold().text_color(t.foreground).child(this.t(page.label)))
      .child(div().text_size(13).text_color(t.muted).child(this.t("access.pageLocked"))));
  }

  /** The main area while there is no usable session (PermisosEstados: sign in, waiting, no access, revoked). */
  accessPanel(t, project, access) {
    const entry = accessCache.get(projectKey(project));
    const panel = v_flex().id("access-panel").w_full().max_w(520).p(24).gap(14).rounded(12).border_1().border_color(t.border).bg(t.surface)
      .child(h_flex().size(40).items_center().justify_center().rounded(10).bg(t.selected)
        .child(icon(access.state === "signed-out" || access.state === "signing-in" ? "lock" : "triangle-alert", 20, t.ansi5)));
    if (access.state === "no-access" || access.state === "revoked") {
      const key = access.state === "revoked" ? "revoked" : "noAccess";
      panel.child(div().text_size(18).font_semibold().text_color(t.foreground).child(this.t(`access.${key}Title`)))
        .child(div().text_size(13).text_color(t.muted).child(this.t(`access.${key}Body`)))
        .child(h_flex().gap(8)
          .child(button(t, "access-retry", { label: this.t("access.retry"), variant: "secondary", onClick: (_e, cx) => { if (entry) entry.until = 0; cx.notify(); } }))
          .child(button(t, "access-switch", { label: this.t("account.switch"), variant: "ghost", onClick: (_e, cx) => this.signOut(cx, project, (cx) => this.signIn(cx, project)) })));
      // A new sign-in that could not end the previous session started nothing: say so; "Switch account" retries it.
      if (entry?.failed === "signin.logoutFailed") panel.child(div().text_size(12).text_color(t.blocked).child(this.t(entry.failed)));
    } else {
      panel.child(div().text_size(18).font_semibold().text_color(t.foreground).child(this.t("signin.title", { name: project.name })))
        .child(div().text_size(13).text_color(t.muted).child(this.t("signin.body")));
      if (access.state === "signing-in") {
        panel.child(h_flex().gap(10).items_center().child(dot(t.working, 8, true))
          .child(div().flex_1().text_size(13).text_color(t.foreground).child(this.t("signin.waiting")))
          .child(button(t, "signin-cancel", { label: this.t("cancel"), variant: "ghost", onClick: (_e, cx) => this.cancelSignIn(cx, project) })));
      } else {
        panel.child(button(t, "signin", { label: this.t("identity.signIn"), variant: "violet", size: "md", onClick: (_e, cx) => this.signIn(cx, project) }))
          .child(div().text_size(12).text_color(t.muted).child(this.t("signin.hint")));
      }
      if (entry?.failed && access.state !== "signing-in") {
        panel.child(div().text_size(12).text_color(t.blocked).child(this.t(entry.failed)));
      }
    }
    return h_flex().w_full().pt(48).justify_center().child(panel);
  }

  accessNotice(t, project, access) {
    const expired = access.state === "expired";
    const entry = accessCache.get(projectKey(project));
    return h_flex().id("access-notice").w_full().px(16).py(10).gap(12).items_center().rounded(10)
      .border_1().border_color(`${expired ? t.working : t.blocked}66`).bg(`${expired ? t.working : t.blocked}14`)
      .child(icon("triangle-alert", 16, expired ? t.working : t.blocked))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(this.t(expired ? "access.expiredTitle" : "access.unreachableTitle")))
        .child(div().text_size(12).text_color(t.muted).child(this.t(expired ? "access.expiredBody" : "access.unreachableBody"))))
      .child(expired
        ? button(t, "notice-signin", { label: this.t("access.signInAgain"), variant: "violet", onClick: (_e, cx) => this.signIn(cx, project) })
        : button(t, "notice-retry", { label: this.t("access.retry"), variant: "secondary", onClick: (_e, cx) => { if (entry) entry.until = 0; cx.notify(); } }));
  }

  botBadge(t, bot) {
    const map = { blocked: ["danger", "bot.blocked"], working: ["info", "bot.working"], waiting: ["warning", "bot.waiting"],
      idle: ["success", "bot.idle"], unavailable: ["neutral", "bot.unavailable"] };
    const [tone, key] = map[bot.state] ?? map.unavailable;
    return badge(t, this.t(key), tone, bot.state === "working");
  }

  hoverBotCard(cx, project, bot, hovered) {
    if (!bot.id) return;
    const close = () => { if (this.hoverCard) { closeOverlay(this.hoverCard); this.hoverCard = null; } };
    if (!hovered) {
      this.hoverTarget = null;
      close();
      return;
    }
    this.hoverTarget = bot.id;
    cx.timer.after(450, () => {
      if (this.hoverTarget !== bot.id || this.hoverCard) return;
      const at = this.pointer ? { x: Math.max(8, this.pointer.x - 24), y: this.pointer.y + 26 } : "pointer";
      this.hoverCard = openOverlay({
        mod: "fyso", kind: "popup", width: 300, height: 160, at, frame: "none",
        props: { part: "bot-card", bot: { name: bot.name, state: bot.state, model: bot.model, title: bot.title, description: bot.description,
          path: bot.mascotPath, color: bot.color }, projectId: project.id },
      });
    });
  }

  /** The popover of a bot: identity, model, state and what it does. */
  botCardView(t) {
    const bot = props()?.bot;
    if (!bot) return div();
    const text = bot.description ?? bot.title;
    return v_flex().id("bot-card").w_full().p(14).gap(10).rounded(12).bg(t.surface).border_1().border_color(t.input)
      .child(h_flex().gap(10).items_center()
        .child(mascot(t, bot.path, bot.name, 32, botTint(bot.color)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child(bot.name))
          .when(Boolean(bot.model), (el) => el.child(mono(div()).text_size(11).text_color(t.muted).truncate().child(bot.model))))
        .child(this.botBadge(t, bot)))
      .when(Boolean(text), (el) => el.child(div().text_size(12).text_color(t.muted).child(text)))
      .child(h_flex().pt(10).border_t(1).border_color(t.border).items_center().justify_end().gap(6)
        .child(div().text_size(11).text_color(t.muted).child(this.t("message")))
        .child(kbd(t, "↵")));
  }

  // ---- palette --------------------------------------------------------------------------

  paletteView(t) {
    if (!this.input) return div();
    const entries = this.shown();
    this.at = Math.max(0, Math.min(this.at, entries.length - 1));
    const rows = v_flex().id("palette-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.palette.scroll).p(8).gap(2);
    let lastGroup = null;
    const children = [];
    entries.forEach((entry, index) => {
      if (entry.group && entry.group !== lastGroup) {
        lastGroup = entry.group;
        children.push(div().px(10).pt(8).pb(4).child(eyebrow(t, entry.group)));
      }
      const on = index === this.at;
      children.push(h_flex().id(`pal-${entry.id}`).h(36).px(10).gap(10).items_center().rounded(8).flex_none()
        .bg(on ? t.raised : "#00000000").cursor_pointer().hover((s) => s.bg(t.raised))
        .on_click((_e, cx) => this.choose(entry, cx))
        .child(entry.mascot || entry.tint ? mascot(t, entry.mascot, entry.label, 18, entry.tint)
          : entry.chip ? chip(t, entry.chip, 20) : icon(entry.icon ?? "circle", 16, on ? t.accent : t.muted))
        .child(div().text_size(13).text_color(t.foreground).truncate().child(entry.label))
        .when(Boolean(entry.hint), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(entry.hint)))
        .when(!entry.hint, (el) => el.child(div().flex_1()))
        .when(Boolean(entry.shortcut), (el) => el.child(kbd(t, entry.shortcut)))
        .when(Boolean(entry.sub), (el) => el.child(icon("chevron-down", 14, t.dim))));
    });
    if (!entries.length) children.push(div().p(16).text_size(13).text_color(t.muted).child(this.t("noResults")));
    return v_flex().id("palette").size_full().min_h(0).bg(t.popover).text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        const key = e.key;
        if (key === "escape") return closeOverlay(this.overlay);
        if (key === "down") this.at = (this.at + 1) % Math.max(1, entries.length);
        else if (key === "up") this.at = (this.at + Math.max(1, entries.length) - 1) % Math.max(1, entries.length);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(52).flex_none().px(16).gap(10).items_center().border_b(1).border_color(t.border)
        .child(icon("search", 16, t.muted))
        .child(Input.new(this.input).flex_1().h_full().text_size(14).text_color(t.foreground))
        .child(kbd(t, "Esc")))
      .child(rows.children(children));
  }
}
