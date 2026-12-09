// Conectar tu IA: native screen of the Fyso shell (board PantallasRestantes, CONECTAR TU IA).
// Same sources as the panel's screens/Mcp.tsx and ManagedMcp.tsx: the fyso-agent-connect workflow
// (MODE=status|connect|disconnect|open|remote) for the apps of this computer, and the remote MCP
// endpoint with its commands (D65), which appear only on an explicit click and are dropped after
// two minutes. Opening a conversation in Claude Code uses a Herdr tab.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { badge, button, card, icon, mascot, mono, pageHeader } from "../ui.js";
import { clockLabel, withProjectEnv } from "../lib.js";
import { banner, columns, grid, plainText } from "./connectors.js";
import { failureKey, okStatus, runAction } from "./connectors-data.js";
import { AGENTS, REVEAL_MS, clientState, credentialPath, isHttps, isLocalPanel, mcpEndpoint, parseCredential, parseRemote, parseStatus, remoteErrorCode } from "./mcp-data.js";

const DAG = "fyso-agent-connect";
const NAMES = { "claude-desktop": "Claude Desktop", codex: "Codex", "claude-code": "Claude Code" };

function init(s) {
  if (s.ready) return s;
  Object.assign(s, { ready: true, status: null, statusPhase: "idle", statusError: false, busy: null, last: null, failed: null,
    remote: { busy: false, data: null, error: null, at: 0 }, managed: { busy: false, cred: null, error: false, at: 0, path: undefined, checked: false } });
  return s;
}

const url = (project) => project.urls?.panel ?? project.panelUrl;

function loadStatus(view, project, s, cx) {
  if (s.statusPhase === "loading") return;
  s.statusPhase = "loading";
  s.statusError = false;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const out = await runAction(view.dag(project), DAG, { MODE: "status" }, "result", (ms) => cx.sleep(ms));
      s.status = parseStatus(out);
      s.statusError = !s.status;
    } catch {
      s.statusError = true;
    }
    s.statusPhase = "done";
    cx.notify();
  });
}

function runClient(view, project, s, cx, target, mode) {
  if (s.busy) return;
  s.busy = `${target}:${mode}`;
  s.failed = null;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await runAction(view.dag(project), DAG, { TARGET: target, MODE: mode }, "result", (ms) => cx.sleep(ms));
      s.last = mode === "connect" ? target : null;
      if (mode !== "open") await runAction(view.dag(project), DAG, { MODE: "status" }, "result", (ms) => cx.sleep(ms)).then((out) => { s.status = parseStatus(out) ?? s.status; });
    } catch {
      s.failed = target;
    }
    s.busy = null;
    cx.notify();
  });
}

/** Remote (HTTPS) commands: make sure the token exists through the workflow, then ask the adapter. */
function revealRemote(view, project, s, cx) {
  const r = s.remote;
  if (r.busy) return;
  Object.assign(r, { busy: true, error: null, data: null });
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await runAction(view.dag(project), DAG, { MODE: "remote" }, "result", (ms) => cx.sleep(ms));
      const answer = await view.api(project, "POST", "/api/agent/remote", { body: {} });
      if (okStatus(answer)) {
        r.data = parseRemote(answer.json);
        r.at = Date.now();
        if (!r.data) r.error = "failed";
      } else {
        r.error = answer.status === 401 ? "unauthorized" : remoteErrorCode(answer.json);
      }
    } catch {
      r.error = "failed";
    }
    r.busy = false;
    cx.notify();
  });
}

/** Managed projects: one personal, expiring credential per person (ManagedMcp). */
function issueCredential(view, project, s, cx, path) {
  const m = s.managed;
  if (m.busy) return;
  Object.assign(m, { busy: true, error: false, cred: null });
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const answer = await view.api(project, "POST", path, { body: {} });
      m.cred = okStatus(answer) ? parseCredential(answer.json) : null;
      m.error = !m.cred;
      m.at = Date.now();
    } catch {
      m.error = true;
    }
    m.busy = false;
    cx.notify();
  });
}

function sweep(s) {
  const now = Date.now();
  if (s.remote.data && now - s.remote.at > REVEAL_MS) s.remote.data = null;
  if (s.managed.cred && now - s.managed.at > REVEAL_MS) s.managed.cred = null;
}

function copyButton(view, t, id, text, label) {
  return button(t, id, { label: label ?? view.t("mcp.copy"), icon: "file-text", variant: "secondary", size: "xs", onClick: () => { void view.copy(text); } });
}

function copyLine(view, t, id, text) {
  return h_flex().w_full().gap(8).items_start()
    .child(div().flex_1().min_w(0).child(plainText(t, String(text).split("\n"))))
    .child(copyButton(view, t, id, text));
}

function clientCard(view, t, project, ctx, def) {
  const s = ctx.state;
  const status = s.status?.agents.find((a) => a.id === def.id);
  const state = clientState(s.status ? status ?? { found: false, connected: false } : null);
  const running = s.busy?.startsWith(`${def.id}:`);
  const locked = s.busy !== null;
  const can = ctx.can("workflow:fyso-agent-connect:run");
  const run = (mode) => (_e, cx) => runClient(view, project, s, cx, def.id, mode);
  const tone = { on: "success", off: "neutral", missing: "warning", loading: "neutral" }[state];
  const actions = h_flex().gap(8).items_center().flex_wrap();
  if (running) actions.child(badge(t, view.t(`mcp.busy.${s.busy.split(":")[1]}`), "info", true));
  else if (state === "off") actions.child(view.gated(t, `mcp-connect-${def.id}`, { label: view.t("mcp.connect"), icon: "plus", variant: "violet", size: "sm", disabled: locked, onClick: run("connect") }, can, "workflow:fyso-agent-connect:run"));
  else if (state === "on" && def.open) actions.child(view.gated(t, `mcp-open-${def.id}`, { label: view.t("mcp.open"), icon: "message", variant: "violet", size: "sm", disabled: locked, onClick: run("open") }, can, "workflow:fyso-agent-connect:run"));
  else if (state === "on") {
    actions.child(view.gated(t, `mcp-tab-${def.id}`, { label: view.t("mcp.openTab"), icon: "terminal", variant: "violet", size: "sm",
      onClick: (_e, cx) => view.shellTab(cx, project, NAMES[def.id], withProjectEnv(["claude"]), view.t("mcp.prompt")) }, view.hostAllows(project, "shell"), "framework:shell"));
  } else if (state === "missing") actions.child(div().text_size(12).text_color(t.muted).child(view.t("mcp.missingHint")));
  if (state === "on" && !running) {
    actions.child(div().flex_1());
    actions.child(view.gated(t, `mcp-off-${def.id}`, { label: view.t("mcp.disconnect"), variant: "ghost", size: "xs", disabled: locked, onClick: run("disconnect") }, can, "workflow:fyso-agent-connect:run"));
  }
  return card(t, `mcp-card-${def.id}`).child(v_flex().gap(10).p(14)
    .child(h_flex().gap(10).items_center()
      .child(mascot(t, null, NAMES[def.id], 32, def.tone === "warm" ? t.ansi3 : t.ansi4))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child(NAMES[def.id]))
        .child(div().text_size(12).text_color(t.muted).truncate().child(view.t(`mcp.kind.${def.id}`))))
      .child(state === "loading" ? div().text_size(11).text_color(t.muted).child("…") : badge(t, view.t(`mcp.state.${state}`), tone)))
    .when(s.last === def.id && state === "on", (el) => el.child(banner(t, view.t(`mcp.after.${def.id}`), "info")))
    .when(s.failed === def.id, (el) => el.child(banner(t, view.t("mcp.actionFailed"), "danger")))
    .child(actions));
}

function localSection(view, t, project, ctx) {
  const s = ctx.state;
  const box = v_flex().w_full().gap(12);
  if (s.statusError) {
    box.child(banner(t, view.t("mcp.statusError"), "danger", button(t, "mcp-retry", { label: view.t("retry"), size: "xs", onClick: (_e, cx) => loadStatus(view, project, s, cx) })));
  }
  box.child(grid(AGENTS.map((def) => clientCard(view, t, project, ctx, def)), columns(ctx.width, 260)));
  box.child(div().text_size(12).text_color(t.muted).child(view.t("mcp.workflowNote")));
  return box;
}

function remoteSection(view, t, project, ctx) {
  const s = ctx.state, r = s.remote, panel = url(project);
  const body = v_flex().gap(10).p(14);
  if (!isHttps(panel)) {
    return card(t, "mcp-remote").child(body.child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("mcp.remoteTitle")))
      .child(div().text_size(12).text_color(t.muted).child(view.t("mcp.remoteBody"))));
  }
  body.child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("mcp.remoteReadyTitle")))
    .child(div().text_size(12).text_color(t.muted).child(view.t("mcp.remoteReadyBody")))
    .child(h_flex().gap(8).items_center()
      .child(view.gated(t, "mcp-remote-run", { label: view.t(r.busy ? "mcp.remoteRunning" : r.data ? "mcp.remoteRefresh" : "mcp.remoteRun"), icon: "play", variant: "violet", size: "sm", disabled: r.busy,
        onClick: (_e, cx) => revealRemote(view, project, s, cx) }, ctx.can("workflow:fyso-agent-connect:run"), "workflow:fyso-agent-connect:run"))
      .when(Boolean(r.data), (row) => row.child(button(t, "mcp-remote-hide", { label: view.t("mcp.hide"), variant: "ghost", size: "sm",
        onClick: (_e, cx) => { r.data = null; cx.notify(); } }))));
  if (r.error) body.child(banner(t, view.t(`mcp.remoteError.${r.error}`), "danger"));
  if (r.data) {
    body.child(banner(t, view.t("mcp.remoteSecret"), "warning"));
    for (const client of r.data.clients) {
      body.child(v_flex().gap(6)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(client.id === "other" ? view.t("mcp.remoteOther") : client.label))
        .when(Boolean(client.note), (el) => el.child(div().text_size(12).text_color(t.muted).child(view.t(`mcp.remoteNote.${client.note}`))))
        .children(client.commands.map((command, at) => v_flex().gap(3)
          .when(client.note === "oauth" || client.note === "oauthHub", (el) => el.child(div().text_size(11).text_color(t.muted).child(view.t(`mcp.remoteField.${["url", "clientId", "clientSecret"][at] ?? "url"}`))))
          .child(copyLine(view, t, `mcp-cmd-${client.id}-${at}`, command)))));
    }
  } else {
    body.child(div().text_size(12).text_color(t.muted).child(view.t("mcp.remoteAddress")))
      .child(copyLine(view, t, "mcp-endpoint", mcpEndpoint(panel) ?? ""));
  }
  return card(t, "mcp-remote").child(body);
}

function managedSection(view, t, project, ctx) {
  const s = ctx.state, m = s.managed, path = m.path;
  const body = v_flex().gap(10).p(14);
  if (!path) return card(t, "mcp-managed").child(body.child(div().text_size(12).text_color(t.muted).child(view.t(m.checked ? "mcp.personal.unavailable" : "loadingData"))));
  body.child(div().text_size(12).text_color(t.muted).child(view.t("mcp.personal.description")))
    .child(h_flex().gap(8).child(view.gated(t, "mcp-personal-issue", { label: view.t(m.busy ? "loadingData" : "mcp.personal.issue"), icon: "plus", variant: "violet", size: "sm", disabled: m.busy,
      onClick: (_e, cx) => issueCredential(view, project, s, cx, path) }, ctx.can("app:mcp"), "app:mcp")));
  if (m.error) body.child(banner(t, view.t("mcp.personal.failed"), "danger"));
  if (m.cred) {
    const when = clockLabel(new Date(m.cred.expiresAt).toISOString());
    body.child(div().text_size(12).text_color(t.muted).child(view.t("mcp.personal.endpoint")))
      .child(copyLine(view, t, "mcp-personal-endpoint", mcpEndpoint(url(project)) ?? ""))
      .child(div().text_size(12).text_color(t.muted).child(view.t("mcp.personal.token", { expiry: when ? `${when.date} ${when.time}` : "" })))
      .child(h_flex().gap(8).items_center()
        .child(mono(div()).flex_1().min_w(0).text_size(12).text_color(t.muted).child("••••••••••••••••"))
        .child(copyButton(view, t, "mcp-personal-copy", m.cred.token, view.t("mcp.copyToken"))));
  }
  return card(t, "mcp-managed").child(body);
}

export default {
  id: "mcp",
  icon: "message",
  label: "navMcp",
  nav: false,
  strings: "mcp",
  access: (view, project) => view.allows(project, "app:mcp"),
  async load(view, project, state, cx) {
    const s = init(state);
    const managed = view.accessOf(project).state === "signed-in";
    if (managed && !s.managed.checked && !s.managed.loading) {
      s.managed.loading = true;
      view.api(project, "GET", "/api/panel-access").then((answer) => {
        s.managed.path = okStatus(answer) ? credentialPath(answer.json) ?? undefined : undefined;
        s.managed.checked = true;
        s.managed.loading = false;
        cx.notify();
      }).catch(() => { s.managed.checked = true; s.managed.loading = false; });
    }
    if (!managed && isLocalPanel(url(project)) && s.statusPhase === "idle" && view.allows(project, "workflow:fyso-agent-connect:run")) loadStatus(view, project, s, cx);
    sweep(s);
  },
  render(view, t, project, ctx) {
    const s = init(ctx.state);
    sweep(s);
    const managed = ctx.access?.state === "signed-in";
    const local = isLocalPanel(url(project));
    const server = s.status?.server ?? `fyso-${project.slug ?? project.name}`;
    const page = v_flex().w_full().gap(14);
    page.child(pageHeader(t, {
      eyebrow: `${view.t("environment")} · ${project.name}`, title: view.t("mcp.title"),
      subtitle: view.t("mcp.intro", { server }),
      actions: managed || !local ? [] : [button(t, "mcp-refresh", { label: view.t("refresh"), icon: "rotate-ccw", variant: "secondary", size: "sm",
        disabled: s.statusPhase === "loading" || s.busy !== null, onClick: (_e, cx) => loadStatus(view, project, s, cx) })],
    }));
    if (!managed) page.child(h_flex().gap(8).items_center().child(mono(div()).text_size(12).text_color(t.muted).child(server))
      .child(copyButton(view, t, "mcp-server-copy", server, view.t("mcp.copyServer"))));
    page.child(managed ? managedSection(view, t, project, ctx) : local ? localSection(view, t, project, ctx) : remoteSection(view, t, project, ctx));
    page.child(card(t, "mcp-try").child(v_flex().gap(8).p(14)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(view.t("mcp.tryTitle")))
      .child(copyLine(view, t, "mcp-prompt", view.t("mcp.prompt")))));
    page.child(card(t, "mcp-help").child(v_flex().gap(6).p(14)
      .child(h_flex().gap(8).items_center().child(icon("info", 14, t.muted)).child(div().text_size(13).font_semibold().text_color(t.foreground).child(view.t("mcp.troubleTitle"))))
      .children([1, 2, 3].map((n) => div().text_size(12).text_color(t.muted).child(`${n}. ${view.t(`mcp.trouble${n}`)}`)))));
    return page;
  },
};
