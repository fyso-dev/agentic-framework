// Conectores: native screen of the Fyso shell (docs/herdr-shell.md, "Screens"; board
// PantallasRestantes, section CONECTORES). Same endpoints and workflows as the panel's
// screens/Connectors.tsx, through the gateway with the person's session. OAuth consent pages
// and the Composio key page are the browser's: the screen opens them with view.openUrl and says so.
import { div } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { badge, button, card, cardHead, formRow, icon, inputBox, mascot, modal, mono, pageHeader, rule, searchField, tabsRow } from "../ui.js";
import {
  accountConnectionState, appAuthDone, appConnectionState, appLevel, base64Utf8, declaredOnly, failureKey,
  filterApps, grantRows, okStatus, probeLine, runAction, safeUrl, serverEntry, signInDone, sourceOf, stateTone, transportOf,
} from "./connectors-data.js";

const REFRESH_MS = 30000;
const COMPOSIO_KEYS = "https://dashboard.composio.dev/~/project/settings/api-keys";
const enc = encodeURIComponent;

// ---- local UI helpers, shared with the other three screens of this set ----------------------

/** Columns that fit `width` for cards at least `min` wide. */
export function columns(width, min = 300, gap = 12, max = 3) {
  return Math.max(1, Math.min(max, Math.floor(((width ?? 1200) - 56 + gap) / (min + gap))));
}

/** A grid of equal columns from an array of elements. */
export function grid(items, cols, gap = 12) {
  const rows = [];
  for (let i = 0; i < items.length; i += cols) rows.push(items.slice(i, i + cols));
  return v_flex().w_full().gap(gap).children(rows.map((row) => h_flex().w_full().gap(gap).items_start().children([
    ...row.map((item) => div().flex_1().min_w(0).child(item)),
    ...Array.from({ length: cols - row.length }, () => div().flex_1().min_w(0)),
  ])));
}

/** A one-line banner: tone "danger" | "warning" | "info". */
export function banner(t, text, tone = "info", trailing) {
  const color = { danger: t.blocked, warning: t.working, info: t.ansi4 }[tone] ?? t.muted;
  return h_flex().w_full().px(14).py(10).gap(10).items_center().rounded(8).border_1().border_color(`${color}55`).bg(`${color}14`)
    .child(icon(tone === "info" ? "info" : "triangle-alert", 15, color))
    .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(text))
    .when(Boolean(trailing), (el) => el.child(trailing));
}

/** Plain text as rows: newlines are kept, nothing is rendered or interpreted. */
export function plainText(t, lines, { mono: useMono = true } = {}) {
  return v_flex().w_full().min_w(0).p(12).gap(1).rounded(8).bg(t.raised).border_1().border_color(t.input)
    .children(lines.map((line) => {
      const row = div().min_h(16).text_size(12).text_color(t.foreground).child(line === "" ? " " : line);
      return useMono ? mono(row) : row;
    }));
}

/** A small on/off check in a row: a pill with a check glyph. */
export function checkPill(t, id, on, label, onClick) {
  return h_flex().id(id).h(26).px(10).gap(6).items_center().rounded_full().cursor_pointer().border_1()
    .border_color(on ? t.accent : t.input).bg(on ? t.selected : "#00000000").hover((s) => s.bg(on ? t.selected : t.hover))
    .on_click((_e, cx) => onClick(cx)).text_size(12).font_medium().text_color(on ? t.foreground : t.muted)
    .child(icon(on ? "circle-check" : "circle", 13, on ? t.accent : t.muted)).child(label);
}

// ---- state ---------------------------------------------------------------------------------

function init(s) {
  if (s.ready) return s;
  Object.assign(s, {
    ready: true, loading: false, catalog: null, accounts: null, servers: null, declared: null, failures: [],
    notice: null, busy: "", recommendedOnly: true, connectedOnly: false, limit: 24, naming: "", open: new Set(),
    probes: {}, auth: null, gen: 0, checking: false, modal: null, form: { kind: "http" }, argsArea: null,
    composio: { open: false, busy: false, message: null, failed: false },
    botId: "", profile: null, changes: {}, plan: null, botBusy: false, botError: false, botSaved: false,
  });
  return s;
}

const notify = (s, key, error = false) => { s.notice = { key, error }; };

/** A gateway call that throws a notice key on a non-2xx answer; returns the parsed body. */
async function call(view, project, method, path, body) {
  const answer = await view.api(project, method, path, body === undefined ? {} : { body });
  if (!okStatus(answer)) throw Object.assign(new Error("api"), { key: failureKey(answer), status: answer.status });
  return answer.json ?? {};
}
const omb = (view, project, method, route, body) => call(view, project, method, `/api/omb/${route}`, body);
const server = (name) => `mcp/servers/${enc(name)}`;

async function refresh(view, project, s, cx) {
  if (s.loading) return;
  s.loading = true;
  s.failures = [];
  cx.notify();
  if (view.allows(project, "workflow:fyso-bot-architect:run")) {
    cx.spawn(async (cx) => {
      s.declared = await runAction(view.dag(project), "fyso-bot-architect", { OP: "connections" }, "RESULT", (ms) => cx.sleep(ms))
        .then((out) => (Array.isArray(out?.servers) ? out.servers : null)).catch(() => null);
      cx.notify();
    });
  }
  const read = (route) => view.api(project, "GET", `/api/omb/${route}`);
  const [catalog, accounts, servers] = await Promise.all([read("connectors/catalog"), read("connectors/connected"), read("mcp/servers")]);
  s.catalog = okStatus(catalog) ? catalog.json : null;
  s.accounts = okStatus(accounts) ? accounts.json : null;
  s.servers = okStatus(servers) && Array.isArray(servers.json?.servers) ? servers.json.servers : null;
  if (!s.catalog) s.failures.push("apps");
  if (!s.accounts) s.failures.push("accounts");
  if (!s.servers) s.failures.push("mcp");
  s.loading = false;
  cx.notify();
}

/** One action at a time: marks busy, runs `fn`, reloads, turns a failure into a notice. */
function act(view, project, s, cx, id, fn, reload = true) {
  if (s.busy) return;
  s.busy = id;
  s.notice = null;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      await fn(cx);
    } catch (error) {
      notify(s, error?.key ?? "requestFailed", true);
    }
    if (reload) await refresh(view, project, s, cx).catch(() => { s.loading = false; });
    s.busy = "";
    cx.notify();
  });
}

// ---- authorization hand-off (OAuth stays in the browser) ------------------------------------

function startAuth(view, project, s, cx, id, target, task, reload = false) {
  if (s.busy) return;
  const gen = ++s.gen;
  s.auth = { gen, phase: "preparing", kind: target.kind, name: target.name, alias: "", label: target.label, url: null, flowId: null,
    pasteBack: false, opened: false, checkError: false, nextCheck: 0 };
  s.modal = { kind: "auth" };
  view.dropFields("conn.callback");
  act(view, project, s, cx, id, async () => {
    try {
      const flow = await task();
      if (s.auth?.gen === gen) Object.assign(s.auth, flow, { phase: "waiting" });
    } catch (error) {
      if (s.auth?.gen === gen) s.auth.phase = "failed";
      throw error;
    }
  }, reload);
}

function beginApp(view, project, s, cx, slug, label, alias = "") {
  s.naming = "";
  view.dropFields("conn.alias");
  startAuth(view, project, s, cx, `app:${slug}`, { kind: "app", name: slug, label }, async () => {
    const result = await omb(view, project, "POST", `connectors/${enc(slug)}/authorize`, { alias });
    const url = safeUrl(result.url);
    if (!url) throw new Error("url");
    return { alias, url };
  });
}

function beginMcp(view, project, s, cx, name) {
  startAuth(view, project, s, cx, `signin:${name}`, { kind: "mcp", name, label: name }, async () => {
    const { auth } = await omb(view, project, "POST", `${server(name)}/sign-in`, {});
    const url = safeUrl(auth?.authorizationUrl);
    if (!url) throw new Error("url");
    return { url, flowId: auth.flowId, pasteBack: auth.pasteBack === true };
  });
}

/** Ask the provider side whether the person finished; `silent` polls do not complain. */
async function verifyAuth(view, project, s, cx, silent) {
  const a = s.auth;
  if (!a || a.phase !== "waiting" || s.checking) return;
  const gen = a.gen;
  const live = () => s.auth?.gen === gen;
  s.checking = true;
  const complete = async () => {
    a.phase = "complete";
    notify(s, "authorized");
    await refresh(view, project, s, cx);
  };
  try {
    if (a.kind === "app") {
      const accounts = await omb(view, project, "GET", "connectors/connected");
      if (!live()) return;
      s.accounts = accounts;
      if (appAuthDone(accounts, a.name, a.alias)) await complete();
      else if (!silent) notify(s, "authorizationPending");
    } else {
      const field = view.field("conn.callback", { masked: true });
      const pasted = field.value();
      if (pasted) field.set_value("");
      let { auth } = await omb(view, project, "GET", `${server(a.name)}/sign-in/${enc(a.flowId)}`);
      if (!live()) return;
      if (pasted && auth.phase === "waiting") ({ auth } = await omb(view, project, "POST", `${server(a.name)}/sign-in/${enc(a.flowId)}`, { callbackUrl: pasted }));
      if (!live()) return;
      if (signInDone(auth.phase)) {
        const probe = await omb(view, project, "POST", `${server(a.name)}/test`, {});
        if (!live()) return;
        s.probes[a.name] = probe;
        if (probe.ok) {
          await call(view, project, "PATCH", `/api/connectors/mcp/${enc(a.name)}`, { enabled: true });
          if (live()) await complete();
        } else {
          a.phase = "failed";
          notify(s, "testFailed", true);
        }
      } else if (auth.phase === "waiting") {
        a.pasteBack = auth.pasteBack === true;
        if (!silent) notify(s, "authorizationPending");
      } else {
        a.phase = "failed";
        notify(s, "authorizationFailed", true);
      }
    }
    if (live()) a.checkError = false;
  } catch {
    if (live()) a.checkError = true;
  } finally {
    s.checking = false;
    cx.notify();
  }
}

function cancelAuth(view, project, s, cx) {
  const a = s.auth;
  s.gen += 1;
  s.auth = null;
  s.modal = null;
  view.dropFields("conn.callback");
  if (a?.kind === "mcp" && a.flowId) {
    omb(view, project, "DELETE", `${server(a.name)}/sign-in/${enc(a.flowId)}`).catch(() => null);
  }
  cx.notify();
}

// ---- MCP servers -----------------------------------------------------------------------------

async function testServer(view, project, s, name) {
  const probe = await omb(view, project, "POST", `${server(name)}/test`, {});
  s.probes[name] = probe;
  notify(s, probe.ok ? "testPassed" : probe.auth === "required" ? "signInRequired" : "testFailed", !probe.ok);
}

function toggleServer(view, project, s, cx, item) {
  act(view, project, s, cx, `enable:${item.name}`, async () => {
    if (!item.enabled) {
      const probe = await omb(view, project, "POST", `${server(item.name)}/test`, {});
      s.probes[item.name] = probe;
      if (!probe.ok) return notify(s, probe.auth === "required" ? "signInRequired" : "testFailed", true);
    }
    await call(view, project, "PATCH", `/api/connectors/mcp/${enc(item.name)}`, { enabled: !item.enabled });
    notify(s, "saved");
  });
}

function openForm(view, s, cx) {
  s.form = { kind: "http" };
  s.argsArea = TextareaState.new({ placeholder: "", rows: 3 });
  s.modal = { kind: "server" };
  cx.notify();
}

function closeModal(view, s, cx) {
  if (s.modal?.kind === "server") {
    view.dropFields("conn.srv");
    try { s.argsArea?.release?.(); } catch {}
    s.argsArea = null;
  }
  s.modal = null;
  cx.notify();
}

function submitServer(view, project, s, cx) {
  const f = (key) => view.field(`conn.srv.${key}`).value();
  const result = serverEntry({ name: f("name").trim(), kind: s.form.kind, url: f("url"), command: f("command"),
    args: s.argsArea?.value?.() ?? "", header: f("header") || "Authorization", credential: f("credential") });
  if (result.error) { s.form.error = result.error; cx.notify(); return; }
  const { entry } = result;
  view.field("conn.srv.credential").set_value("");
  closeModal(view, s, cx);
  act(view, project, s, cx, "create", async () => {
    await call(view, project, "POST", "/api/connectors/mcp", entry);
    try {
      const probe = await omb(view, project, "POST", `${server(entry.name)}/test`, {});
      s.probes[entry.name] = probe;
      if (probe.ok) await call(view, project, "PATCH", `/api/connectors/mcp/${enc(entry.name)}`, { enabled: true });
      notify(s, probe.ok ? "created" : probe.auth === "required" ? "createdSignIn" : "createdOff", !probe.ok && probe.auth !== "required");
    } catch {
      notify(s, "createdOff", true);
    }
  });
}

function confirmRemove(view, project, s, cx) {
  const target = s.modal;
  s.modal = null;
  act(view, project, s, cx, "remove", async () => {
    if (target.what === "mcp") {
      await call(view, project, "DELETE", `/api/connectors/mcp/${enc(target.name)}`);
      delete s.probes[target.name];
    } else {
      await omb(view, project, "DELETE", `connectors/${enc(target.name)}/accounts/${enc(target.id)}`);
    }
    notify(s, "removed");
  });
}

// ---- Composio ----------------------------------------------------------------------------------

function saveComposio(view, project, s, cx) {
  const c = s.composio;
  const field = view.field("conn.composio.key", { masked: true });
  const value = field.value();
  field.set_value("");
  if (c.busy || value.trim().length < 8) return;
  Object.assign(c, { busy: true, message: null, failed: false });
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const answer = await view.api(project, "POST", "/api/composio/setup", { body: { apiKey: value } });
      const known = ["invalidInput", "invalidKey", "providerUnavailable", "pendingSecrets", "busy", "saveFailed"];
      if (!okStatus(answer)) {
        c.message = known.includes(answer.json?.error) ? answer.json.error : "saveFailed";
        c.failed = true;
      } else {
        c.message = answer.json?.active ? "ready" : "activationPending";
        c.open = !answer.json?.active;
        await refresh(view, project, s, cx);
      }
    } catch {
      c.message = "saveFailed";
      c.failed = true;
    }
    c.busy = false;
    cx.notify();
  });
}

// ---- per-bot app grants (fyso-app-access) ---------------------------------------------------------

async function readBot(view, project, s, cx, id) {
  Object.assign(s, { botId: id, profile: null, changes: {}, plan: null, botError: false, botSaved: false });
  cx.notify();
  if (!id) return;
  s.botBusy = true;
  try {
    const profile = await runAction(view.dag(project), "fyso-app-access", { OP: "read", BOT_ID: id }, "RESULT", (ms) => cx.sleep(ms));
    if (s.botId === id) s.profile = profile ?? null;
    if (!profile) s.botError = true;
  } catch {
    if (s.botId === id) s.botError = true;
  }
  s.botBusy = false;
  cx.notify();
}

function previewGrants(view, project, s, cx) {
  if (!s.profile || s.botBusy) return;
  s.botBusy = true;
  s.botError = false;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const out = await runAction(view.dag(project), "fyso-app-access",
        { OP: "plan", BOT_ID: s.botId, REVISION: s.profile.revision, CHANGES_B64: base64Utf8(JSON.stringify(s.changes)) }, "RESULT", (ms) => cx.sleep(ms));
      if (out?.planId) s.plan = out.planId; else s.botError = true;
    } catch { s.botError = true; }
    s.botBusy = false;
    cx.notify();
  });
}

function applyGrants(view, project, s, cx) {
  if (!s.plan || s.botBusy) return;
  const id = s.botId;
  s.botBusy = true;
  cx.notify();
  cx.spawn(async (cx) => {
    const sleep = (ms) => cx.sleep(ms);
    try {
      await runAction(view.dag(project), "fyso-app-access", { OP: "apply", PLAN_ID: s.plan }, "RESULT", sleep);
      Object.assign(s, { plan: null, changes: {}, botSaved: true });
      const fresh = await runAction(view.dag(project), "fyso-app-access", { OP: "read", BOT_ID: id }, "RESULT", sleep);
      if (s.botId === id && fresh) s.profile = fresh;
    } catch { s.botError = true; }
    s.botBusy = false;
    cx.notify();
  });
}

// ---- rendering -------------------------------------------------------------------------------------

function appCard(view, t, project, ctx, item, accounts, catalog) {
  const s = ctx.state;
  const service = accounts?.services?.[item.slug];
  const state = appConnectionState(catalog, accounts, item.slug);
  const connected = !!service?.connected;
  const list = service?.accounts ?? [];
  const lock = (id, options, cap) => view.gated(t, id, options, ctx.can(cap), cap);
  const blocked = !!s.busy || !!s.auth || !catalog?.configured || !accounts;
  const primary = lock(`conn-app-${item.slug}`, {
    label: view.t(connected ? "conn.addAccount" : "conn.connect"), variant: connected ? "secondary" : "violet", size: "sm", disabled: blocked,
    onClick: (_e, cx) => {
      if (connected) { s.naming = item.slug; view.dropFields("conn.alias"); cx.notify(); }
      else beginApp(view, project, s, cx, item.slug, item.label);
    },
  }, "action:connectors:authorize");
  const body = v_flex().gap(10).p(14)
    .child(h_flex().gap(10).items_center().child(mascot(t, null, item.label, 30))
      .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().text_color(t.foreground).child(item.label))
      .child(badge(t, view.t(`conn.${state}`), stateTone(state), state === "pending")))
    .when(list.length > 0, (el) => el.child(div().text_size(12).text_color(t.muted)
      .child(list.length === 1 ? (list[0].alias || view.t("conn.accountNumber", { number: 1 })) : view.t("conn.accountCount", { count: list.length }))))
    .child(h_flex().gap(8).items_center().child(primary).when(list.length > 0, (row) => row.child(button(t, `conn-acc-${item.slug}`, {
      label: view.t(s.open.has(item.slug) ? "conn.hideAccounts" : "conn.accounts"), variant: "ghost", size: "xs",
      onClick: (_e, cx) => { if (s.open.has(item.slug)) s.open.delete(item.slug); else s.open.add(item.slug); cx.notify(); },
    }))));
  if (s.naming === item.slug) {
    const alias = view.field("conn.alias", { placeholder: view.t("conn.aliasPlaceholder") });
    body.child(formRow(t, view.t("conn.nameAccount", { name: item.label }), inputBox(t, alias)))
      .child(h_flex().gap(8)
        .child(button(t, `conn-alias-go-${item.slug}`, { label: view.t("conn.startAuthorization"), variant: "violet", size: "sm", disabled: !!s.busy,
          onClick: (_e, cx) => {
            const text = alias.value().trim();
            if (!text) { notify(s, "aliasRequired", true); cx.notify(); return; }
            beginApp(view, project, s, cx, item.slug, item.label, text);
          } }))
        .child(button(t, `conn-alias-no-${item.slug}`, { label: view.t("cancel"), variant: "ghost", size: "sm",
          onClick: (_e, cx) => { s.naming = ""; view.dropFields("conn.alias"); cx.notify(); } })));
  }
  if (s.open.has(item.slug)) {
    body.child(rule(t)).children(list.map((account, index) => h_flex().gap(8).items_center()
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(12).font_medium().text_color(t.foreground).truncate().child(account.alias || view.t("conn.accountNumber", { number: index + 1 })))
        .child(div().text_size(11).text_color(t.muted).child(view.t(`conn.${accountConnectionState(account.status)}`))))
      .child(lock(`conn-rm-${item.slug}-${account.id}`, { label: view.t("conn.disconnect"), variant: "ghost", size: "xs", disabled: !!s.busy,
        onClick: (_e, cx) => { s.modal = { kind: "remove", what: "account", name: item.slug, id: account.id, label: item.label }; cx.notify(); } },
      "action:connectors:manage"))));
  }
  return card(t, `conn-app-card-${item.slug}`).child(body);
}

function serverCard(view, t, project, ctx, item, declared) {
  const s = ctx.state;
  const lock = (id, options, cap) => view.gated(t, id, options, ctx.can(cap), cap);
  const probe = probeLine(s.probes[item.name]);
  const source = sourceOf(declared?.find((d) => d.name === item.name));
  const sub = [source?.kind === "project" ? view.t("conn.fromProject") : source ? view.t("conn.fromExtension", { name: source.id }) : null,
    view.t(`conn.transport.${transportOf(item)}`)].filter(Boolean).join(" · ");
  const tools = s.probes[item.name]?.ok ? (s.probes[item.name].tools ?? []).slice(0, 8) : [];
  return card(t, `conn-srv-${item.name}`).child(v_flex().gap(10).p(14)
    .child(h_flex().gap(10).items_center()
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(mono(div()).text_size(13).font_semibold().text_color(t.foreground).truncate().child(item.name))
        .child(div().text_size(12).text_color(t.muted).truncate().child(sub)))
      .child(badge(t, view.t(item.enabled ? "conn.enabled" : "conn.disabled"), item.enabled ? "success" : "neutral")))
    .when(Boolean(probe), (el) => el.child(div().text_size(12).text_color(s.probes[item.name]?.ok ? t.ansi2 : t.working)
      .child(view.t(`conn.${probe.key}`, probe.count !== undefined ? { count: probe.count } : undefined))))
    .when(tools.length > 0, (el) => el.child(h_flex().gap(6).flex_wrap().children(tools.map((tool) => mono(div()).px(6).h(18).flex().items_center().rounded(5)
      .bg(t.raised).text_size(10).text_color(t.muted).child(tool.name)))))
    .child(h_flex().gap(6).flex_wrap()
      .child(lock(`conn-test-${item.name}`, { label: view.t("conn.test"), size: "xs", disabled: !!s.busy,
        onClick: (_e, cx) => act(view, project, s, cx, `test:${item.name}`, () => testServer(view, project, s, item.name), false) }, "action:connectors:test"))
      .when(Boolean(item.type), (row) => row.child(lock(`conn-signin-${item.name}`, { label: view.t("conn.signIn"), size: "xs", disabled: !!s.busy || !!s.auth,
        onClick: (_e, cx) => beginMcp(view, project, s, cx, item.name) }, "action:connectors:authorize")))
      .child(lock(`conn-toggle-${item.name}`, { label: view.t(item.enabled ? "conn.disable" : "conn.enable"), size: "xs", disabled: !!s.busy,
        onClick: (_e, cx) => toggleServer(view, project, s, cx, item) }, "action:connectors:manage"))
      .child(lock(`conn-del-${item.name}`, { label: view.t("conn.remove"), size: "xs", variant: "ghost", disabled: !!s.busy,
        onClick: (_e, cx) => { s.modal = { kind: "remove", what: "mcp", name: item.name, label: item.name }; cx.notify(); } }, "action:connectors:manage"))));
}

function composioCard(view, t, project, ctx) {
  const s = ctx.state, c = s.composio, configured = s.catalog?.configured === true;
  const canConfigure = ctx.can("action:connectors:configure");
  const head = h_flex().gap(12).items_center()
    .child(v_flex().flex_1().min_w(0).gap(2)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Composio"))
      .child(div().text_size(12).text_color(t.muted).child(view.t(configured ? "conn.composioConfigured" : "conn.composioHint"))))
    .child(view.gated(t, "conn-composio-toggle", { label: view.t(configured ? "conn.composioChange" : "conn.composioConfigure"), variant: configured && !c.open ? "ghost" : "violet",
      size: "sm", disabled: c.busy, onClick: (_e, cx) => { c.open = !c.open; c.message = null; view.dropFields("conn.composio"); cx.notify(); } }, canConfigure, "action:connectors:configure"));
  const body = v_flex().gap(10).p(14).child(head)
    .when(Boolean(c.message), (el) => el.child(banner(t, view.t(`conn.composio.${c.message}`), c.failed ? "danger" : "info")));
  if (c.open && canConfigure) {
    const key = view.field("conn.composio.key", { masked: true, placeholder: "" });
    body.child(v_flex().gap(8)
      .child(div().text_size(12).text_color(t.muted).child(view.t("conn.composioSteps")))
      .child(h_flex().gap(8).items_center()
        .child(button(t, "conn-composio-dashboard", { label: view.t("conn.composioDashboard"), icon: "arrow-right", variant: "outline", size: "sm", onClick: () => view.openUrl(COMPOSIO_KEYS) }))
        .child(div().text_size(11).text_color(t.muted).child(view.t("conn.opensBrowser"))))
      .child(formRow(t, view.t("conn.composioKey"), inputBox(t, key), view.t("conn.composioPrivate")))
      .child(h_flex().gap(8)
        .child(button(t, "conn-composio-save", { label: view.t(c.busy ? "conn.composioSaving" : "conn.composioSave"), variant: "violet", size: "sm", disabled: c.busy,
          onClick: (_e, cx) => saveComposio(view, project, s, cx) }))
        .child(button(t, "conn-composio-cancel", { label: view.t("cancel"), variant: "ghost", size: "sm", disabled: c.busy,
          onClick: (_e, cx) => { c.open = false; view.dropFields("conn.composio"); cx.notify(); } }))));
  }
  return card(t, "conn-composio").child(body);
}

function botAccessCard(view, t, project, ctx) {
  const s = ctx.state, canRun = ctx.can("workflow:fyso-app-access:run");
  const bots = (ctx.bots ?? []).filter((bot) => bot.id && bot.name.trim().toLowerCase() !== "bot architect");
  const rows = s.profile ? grantRows(s.profile, s.accounts, s.catalog) : [];
  const level = (slug) => s.changes[slug] ?? appLevel(s.profile, slug);
  const setLevel = (slug, value, cx) => {
    if (value === appLevel(s.profile, slug)) delete s.changes[slug]; else s.changes[slug] = value;
    s.botSaved = false;
    cx.notify();
  };
  const pill = (slug, value, label, disabled) => {
    const on = level(slug) === value;
    return h_flex().id(`conn-lvl-${slug}-${value}`).h(24).px(9).items_center().rounded_full().border_1()
      .border_color(on ? t.accent : t.input).bg(on ? t.selected : "#00000000").text_size(11).font_medium()
      .text_color(on ? t.foreground : t.muted).child(label)
      .when(disabled, (el) => el.opacity(0.45))
      .when(!disabled, (el) => el.cursor_pointer().hover((st) => st.bg(on ? t.selected : t.hover)).on_click((_e, cx) => setLevel(slug, value, cx)));
  };
  const locked = !canRun || s.botBusy || !!s.plan;
  const body = v_flex().gap(10).p(14);
  body.child(bots.length ? tabsRow(t, "conn-bots", bots.map((bot) => ({ id: bot.id, label: bot.name })), s.botId, (id, cx) => { void readBot(view, project, s, cx, id); })
    : div().text_size(12).text_color(t.muted).child(view.t("conn.noBots")));
  if (!canRun) body.child(banner(t, view.t("access.locked", { capability: "workflow:fyso-app-access:run" }), "info"));
  if (s.botError) body.child(banner(t, view.t("conn.botFailed"), "danger"));
  if (s.botSaved) body.child(banner(t, view.t("conn.permissionsSaved"), "info"));
  if (s.botBusy && !s.profile) body.child(div().text_size(12).text_color(t.muted).child(view.t("loadingData")));
  if (s.profile) {
    if (s.accounts && !s.accounts.configured) body.child(div().text_size(12).text_color(t.muted).child(view.t("conn.setupRequired")));
    else if (!rows.length) body.child(div().text_size(12).text_color(t.muted).child(view.t("conn.noGrants")));
    body.children(rows.map((row) => h_flex().gap(10).items_center().py(4)
      .child(mascot(t, null, row.label, 24))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(13).font_medium().text_color(t.foreground).truncate().child(row.label))
        .child(div().text_size(11).text_color(t.muted).truncate().child(view.t(`conn.${row.state}`) + (row.limited ? ` · ${view.t("conn.toolsLimited")}` : ""))))
      .child(h_flex().gap(6).child(pill(row.slug, "off", view.t("conn.level.off"), locked))
        .child(pill(row.slug, "read", view.t("conn.level.read"), locked || !row.connected))
        .child(pill(row.slug, "write", view.t("conn.level.write"), locked || !row.connected)))));
    const pending = Object.keys(s.changes);
    if (pending.length) {
      body.child(rule(t)).child(div().text_size(12).text_color(t.muted).child(view.t(s.plan ? "conn.reviewGrants" : "conn.grantsHint")))
        .children(pending.map((slug) => div().text_size(12).text_color(t.foreground)
          .child(`${rows.find((r) => r.slug === slug)?.label ?? slug}: ${view.t(`conn.level.${s.changes[slug]}`)}`)))
        .child(h_flex().gap(8)
          .child(view.gated(t, "conn-grants-go", { label: view.t(s.plan ? "conn.applyGrants" : "conn.previewGrants"), variant: "violet", size: "sm", disabled: s.botBusy,
            onClick: (_e, cx) => (s.plan ? applyGrants(view, project, s, cx) : previewGrants(view, project, s, cx)) }, canRun, "workflow:fyso-app-access:run"))
          .child(button(t, "conn-grants-cancel", { label: view.t("cancel"), variant: "ghost", size: "sm", disabled: s.botBusy,
            onClick: (_e, cx) => { s.plan = null; s.changes = {}; cx.notify(); } })));
    }
  }
  return card(t, "conn-bots-card").child(cardHead(t, view.t("conn.botAccess"), view.t("conn.botAccessHint"))).child(rule(t)).child(body);
}

function render(view, t, project, ctx) {
  const s = init(ctx.state);
  const page = v_flex().w_full().gap(14);
  const canRead = ctx.can("action:connectors:read");
  page.child(pageHeader(t, {
    eyebrow: `${view.t("environment")} · ${project.name}`, title: view.t("navConnectors"), subtitle: view.t("conn.subtitle"),
    actions: [button(t, "conn-refresh", { label: view.t(s.loading ? "conn.loading" : "refresh"), icon: "rotate-ccw", variant: "secondary", size: "sm",
      disabled: s.loading || !!s.busy || !canRead, onClick: (_e, cx) => { s.until = Date.now() + REFRESH_MS; refresh(view, project, s, cx).catch(() => { s.loading = false; }); } })],
  }));
  if (!canRead) return page.child(banner(t, view.t("access.locked", { capability: "action:connectors:read" }), "info"));
  if (s.notice) page.child(banner(t, view.t(`conn.notice.${s.notice.key}`), s.notice.error ? "danger" : "info"));
  for (const failure of s.failures) page.child(banner(t, view.t(`conn.failed.${failure}`), "danger"));

  page.child(composioCard(view, t, project, ctx));

  // Applications
  const cols = columns(ctx.width);
  const query = view.field("conn.query", { placeholder: view.t("conn.search") });
  const cards = filterApps({ catalog: s.catalog, accounts: s.accounts, query: query.value(), connectedOnly: s.connectedOnly, recommendedOnly: s.recommendedOnly });
  if (!s.queryBound) {
    s.queryBound = true;
    query.on("change", (_e, cx) => { s.limit = 24; cx.notify(); });
  }
  page.child(h_flex().w_full().gap(12).items_center().justify_between()
    .child(div().text_size(16).font_semibold().text_color(t.foreground).child(view.t("conn.apps")))
    .child(tabsRow(t, "conn-scope", [{ id: "recommended", label: view.t("conn.recommended") }, { id: "all", label: view.t("conn.allApps") }],
      s.recommendedOnly ? "recommended" : "all", (id, cx) => { s.recommendedOnly = id === "recommended"; s.limit = 24; cx.notify(); })));
  page.child(h_flex().w_full().gap(10).items_center()
    .child(searchField(t, query))
    .child(checkPill(t, "conn-only", s.connectedOnly, view.t("conn.connectedOnly"), (cx) => { s.connectedOnly = !s.connectedOnly; cx.notify(); })));
  if (s.catalog && !s.catalog.configured) page.child(banner(t, view.t("conn.setupRequired"), "info"));
  if (s.catalog?.pagination?.complete === false) page.child(banner(t, view.t("conn.partialCatalog"), "warning"));
  if (s.accounts?.inventoryComplete === false) page.child(banner(t, view.t("conn.partialAccounts"), "warning"));
  if (s.loading && !s.catalog) page.child(div().text_size(12).text_color(t.muted).child(view.t("conn.loading")));
  if (s.catalog) {
    if (!cards.length) page.child(div().text_size(12).text_color(t.muted).child(view.t("conn.noApps")));
    else page.child(grid(cards.slice(0, s.limit).map((item) => appCard(view, t, project, ctx, item, s.accounts, s.catalog)), cols));
    if (cards.length > s.limit) page.child(h_flex().child(button(t, "conn-more", { label: view.t("conn.more"), variant: "secondary", size: "sm",
      onClick: (_e, cx) => { s.limit += 24; cx.notify(); } })));
  }

  // MCP servers
  page.child(h_flex().w_full().gap(12).items_end().justify_between()
    .child(v_flex().gap(2).child(div().text_size(16).font_semibold().text_color(t.foreground).child(view.t("conn.mcp")))
      .child(div().text_size(12).text_color(t.muted).child(view.t("conn.mcpHint"))))
    .child(view.gated(t, "conn-add-mcp", { label: view.t("conn.addMcp"), icon: "plus", variant: "violet", size: "sm", disabled: !!s.busy,
      onClick: (_e, cx) => openForm(view, s, cx) }, ctx.can("action:connectors:manage"), "action:connectors:manage")));
  if (s.servers) {
    if (!s.servers.length) page.child(div().text_size(12).text_color(t.muted).child(view.t("conn.noMcp")));
    else page.child(grid(s.servers.map((item) => serverCard(view, t, project, ctx, item, s.declared)), cols));
    const only = declaredOnly(s.declared, s.servers);
    if (only.length) page.child(card(t, "conn-declared").child(v_flex().gap(4).p(14)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child(view.t("conn.projectServers")))
      .child(div().text_size(12).text_color(t.muted).child(view.t("conn.projectServersHint")))
      .child(mono(div()).text_size(12).text_color(t.foreground).child(only.join(" · ")))));
  }

  page.child(botAccessCard(view, t, project, ctx));
  return page;
}

// ---- modals -------------------------------------------------------------------------------------------

function authModal(view, t, project, ctx) {
  const s = ctx.state, a = s.auth;
  if (!a) return null;
  const label = a.label;
  const done = a.phase === "complete";
  const body = v_flex().gap(12);
  if (a.phase === "preparing") body.child(div().text_size(13).text_color(t.muted).child(view.t("conn.flow.preparing", { app: label })));
  if (a.phase === "failed") body.child(banner(t, view.t("conn.flow.failed", { app: label }), "danger"));
  if (done) body.child(banner(t, view.t("conn.flow.complete", { app: label }), "info"));
  if (a.phase === "waiting") {
    const step = (n, title, text, extra) => h_flex().gap(10).items_start()
      .child(mono(div()).size(22).flex_none().flex().items_center().justify_center().rounded_full().bg(t.selected).text_size(11).text_color(t.ansi5).child(String(n)))
      .child(v_flex().flex_1().min_w(0).gap(4).child(div().text_size(13).font_semibold().text_color(t.foreground).child(title))
        .child(div().text_size(12).text_color(t.muted).child(text)).when(Boolean(extra), (el) => el.child(extra)));
    body.child(step(1, view.t("conn.flow.openStep", { app: label }), view.t("conn.flow.openHint"),
      button(t, "conn-flow-open", { label: view.t("conn.flow.open", { app: label }), icon: "arrow-right", variant: "violet", size: "sm",
        onClick: (_e, cx) => { view.openUrl(a.url); a.opened = true; a.nextCheck = Date.now() + 3000; cx.notify(); } })))
      .child(step(2, view.t("conn.flow.approveStep"), view.t("conn.flow.approveHint", { app: label })))
      .child(step(3, view.t("conn.flow.returnStep"), view.t("conn.flow.returnHint")));
    if (a.checkError) body.child(banner(t, view.t("conn.flow.checkFailed"), "warning"));
    if (a.opened) body.child(div().text_size(12).text_color(t.muted).child(view.t(a.pasteBack ? "conn.flow.callbackPending" : "conn.flow.waiting", { app: label })));
    if (a.pasteBack) body.child(formRow(t, view.t("conn.callback"), inputBox(t, view.field("conn.callback", { masked: true }))));
  }
  const actions = done
    ? [button(t, "conn-flow-done", { label: view.t("conn.flow.done"), variant: "violet", size: "sm", onClick: (_e, cx) => { s.auth = null; s.modal = null; cx.notify(); } })]
    : [
      ...(a.phase === "waiting" ? [button(t, "conn-flow-check", { label: view.t("conn.flow.check"), variant: "secondary", size: "sm", disabled: s.checking,
        onClick: (_e, cx) => { void verifyAuth(view, project, s, cx, false); } })] : []),
      button(t, "conn-flow-cancel", { label: view.t(a.phase === "failed" ? "back" : "cancel"), variant: "ghost", size: "sm", onClick: (_e, cx) => cancelAuth(view, project, s, cx) }),
    ];
  return modal(t, { id: "conn-flow", title: view.t(done ? "conn.flow.connectedTitle" : "conn.flow.title", { app: label }), body, actions, width: 520,
    onClose: done ? (cx) => { s.auth = null; s.modal = null; cx.notify(); } : undefined });
}

function removeModal(view, t, project, ctx) {
  const s = ctx.state, target = s.modal;
  return modal(t, { id: "conn-remove", title: view.t("conn.removeTitle", { name: target.label }),
    body: div().text_size(13).text_color(t.muted).child(view.t("conn.removeHint")), width: 460,
    actions: [
      button(t, "conn-remove-no", { label: view.t("cancel"), variant: "ghost", size: "sm", onClick: (_e, cx) => closeModal(view, s, cx) }),
      button(t, "conn-remove-yes", { label: view.t("conn.confirmRemove"), variant: "destructive", size: "sm", onClick: (_e, cx) => confirmRemove(view, project, s, cx) })],
    onClose: (cx) => closeModal(view, s, cx) });
}

function serverModal(view, t, project, ctx) {
  const s = ctx.state, kind = s.form.kind;
  const field = (key, placeholder, masked) => view.field(`conn.srv.${key}`, { placeholder, masked });
  const body = v_flex().gap(12)
    .child(formRow(t, view.t("conn.name"), inputBox(t, field("name", "mi-servidor"))))
    .child(formRow(t, view.t("conn.transportLabel"), tabsRow(t, "conn-kind", [
      { id: "http", label: view.t("conn.http") }, { id: "sse", label: view.t("conn.sse") }, { id: "command", label: view.t("conn.command") }],
    kind, (id, cx) => { s.form.kind = id; s.form.error = null; view.field("conn.srv.credential").set_value(""); cx.notify(); })));
  if (kind === "command") {
    body.child(formRow(t, view.t("conn.executable"), inputBox(t, field("command", "npx"))))
      .child(formRow(t, view.t("conn.arguments"), s.argsArea ? h_flex().w_full().h(72).p(6).rounded(8).bg(t.surface).border_1().border_color(t.input)
        .child(Textarea.new(s.argsArea).flex_1().min_w(0).h_full().text_size(13).text_color(t.foreground)) : div()));
  } else {
    body.child(formRow(t, view.t("conn.url"), inputBox(t, field("url", "https://"))))
      .child(h_flex().gap(10).items_start()
        .child(div().flex_1().min_w(0).child(formRow(t, view.t("conn.header"), inputBox(t, view.field("conn.srv.header", { value: "Authorization" })))))
        .child(div().flex_1().min_w(0).child(formRow(t, view.t("conn.credential"), inputBox(t, field("credential", view.t("conn.credentialPlaceholder"), true))))))
      .child(div().text_size(11).text_color(t.muted).child(view.t("conn.secretHint")));
  }
  if (s.form.error) body.child(banner(t, view.t(`conn.notice.${s.form.error}`), "danger"));
  return modal(t, { id: "conn-server", title: view.t("conn.addMcp"), body, width: 560,
    actions: [
      button(t, "conn-srv-cancel", { label: view.t("cancel"), variant: "ghost", size: "sm", onClick: (_e, cx) => closeModal(view, s, cx) }),
      button(t, "conn-srv-save", { label: view.t("conn.saveTest"), variant: "violet", size: "sm", onClick: (_e, cx) => submitServer(view, project, s, cx) })],
    onClose: (cx) => closeModal(view, s, cx) });
}

export default {
  id: "connectors",
  icon: "git-branch",
  label: "navConnectors",
  strings: "connectors",
  access: (view, project) => view.allows(project, "page:panel:connectors"),
  async load(view, project, state, cx) {
    const s = init(state);
    if (!view.allows(project, "action:connectors:read")) return;
    if (s.auth?.phase === "waiting" && s.auth.opened && !s.auth.pasteBack && Date.now() >= s.auth.nextCheck) {
      s.auth.nextCheck = Date.now() + 3000;
      await verifyAuth(view, project, s, cx, true);
    }
    if (Date.now() < s.until) return;
    s.until = Date.now() + REFRESH_MS;
    refresh(view, project, s, cx).catch(() => { s.loading = false; });
  },
  render,
  modal(view, t, project, ctx) {
    const s = init(ctx.state);
    if (!s.modal) return null;
    if (s.modal.kind === "auth") return authModal(view, t, project, ctx);
    if (s.modal.kind === "remove") return removeModal(view, t, project, ctx);
    if (s.modal.kind === "server") return serverModal(view, t, project, ctx);
    return null;
  },
};
