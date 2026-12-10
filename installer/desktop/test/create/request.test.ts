import assert from "node:assert/strict";
import { test } from "node:test";
import { PANEL_USER, PUBLISHED_SOURCE, generatePanelPassword, installSource, parseForm, requestLine, type CreateForm } from "../../src/create/request.ts";

const good: CreateForm = { name: "  Mi proyecto ", engine: "codex", port: "" };

test("a valid form is trimmed; the folder is checked too", () => {
  const parsed = parseForm(good, "/srv/ana/Fyso");
  assert.deepEqual(parsed, { ok: true, form: { ...good, name: "Mi proyecto" } });
  assert.deepEqual(parseForm(good, ""), { ok: false, fields: ["folder"] });
});

test("the same limits as install.py and the Qt wizard, reported per field", () => {
  const wrong = (patch: Partial<Record<keyof CreateForm, unknown>>) => {
    const parsed = parseForm({ ...good, ...patch }, "/f");
    return parsed.ok ? [] : parsed.fields;
  };
  assert.deepEqual(wrong({ name: " " }), ["name"]);
  assert.deepEqual(wrong({ name: "two\nlines" }), ["name"]);
  assert.deepEqual(wrong({ engine: "gemini" }), ["engine"]);
  assert.deepEqual(wrong({ port: "8405" }), ["port"]);
  assert.deepEqual(wrong({ port: "80" }), ["port"]);
  assert.deepEqual(wrong({ port: "8600" }), []);
  assert.deepEqual(wrong({ name: 3, engine: null }), ["name", "engine"], "non-strings are refused, not coerced");
  assert.deepEqual(parseForm(null, "/f").ok, false);
});

test("a chosen password follows install.py's rule: 12 to 72 bytes, one line; only for a local environment", () => {
  const chosen = (value: unknown, origin: "local" | "biz" = "local") => parseForm({ ...good, chosenPassword: value }, "/f", origin);
  assert.deepEqual(chosen("doce bytes!!"), { ok: true, form: { ...good, name: "Mi proyecto", chosenPassword: "doce bytes!!" } }, "kept as typed, spaces included");
  assert.deepEqual(chosen(" doce bytes ").ok, true);
  for (const bad of ["", "once bytes!", "ñ".repeat(37), "doce bytes\nmas", "doce\rbytes!!", 12]) assert.deepEqual(chosen(bad), { ok: false, fields: ["chosenPassword"] }, JSON.stringify(bad));
  assert.deepEqual(chosen("ñ".repeat(36)).ok, true, "72 bytes");
  assert.deepEqual(chosen("", "biz"), { ok: true, form: { ...good, name: "Mi proyecto" } }, "a Fyso Business form ignores it");
  const line = JSON.parse(requestLine({ ...good, chosenPassword: "doce bytes!!" }, { folder: "/f", password: "doce bytes!!", lang: "es", source: installSource({}), excludedPorts: [] }));
  assert.equal(line.password, "doce bytes!!");
  assert.equal("chosenPassword" in line, false, "only the password install.py reads");
});

test("the request line carries what install.py reads, events on, and nothing else", () => {
  const line = requestLine(
    { ...good, name: "Mi proyecto", port: "8600" },
    { folder: "/srv/ana/Fyso", password: "kfmt-pwze-rqsu-7dnx", lang: "es", source: installSource({}), excludedPorts: [8400, 8419] },
  );
  assert.ok(line.endsWith("\n") && !line.slice(0, -1).includes("\n"), "exactly one line");
  assert.deepEqual(JSON.parse(line), {
    name: "Mi proyecto",
    folder: "/srv/ana/Fyso",
    engine: "codex",
    admin: "admin",
    password: "kfmt-pwze-rqsu-7dnx",
    port: 8600,
    lang: "es",
    source: PUBLISHED_SOURCE,
    ref: "main",
    excluded_ports: [8400, 8419],
    events: true,
  });
  const automatic = JSON.parse(requestLine(good, { folder: "/f", password: "kfmt-pwze-rqsu-7dnx", lang: "en", source: installSource({}), excludedPorts: [] }));
  assert.equal("port" in automatic, false, "a blank port lets install.py choose");
});

test("nobody types a panel password: each environment gets a new readable one for the user admin", () => {
  assert.equal(PANEL_USER, "admin");
  const passwords = Array.from({ length: 50 }, generatePanelPassword);
  for (const p of passwords) {
    assert.match(p, /^[a-hjkmnp-z2-9]{4}(-[a-hjkmnp-z2-9]{4}){3}$/, "four groups of four, no look-alikes (D64's shape)");
    const bytes = new TextEncoder().encode(p).length;
    assert.ok(bytes >= 12 && bytes <= 72, "within install.py's 12 to 72 bytes");
  }
  assert.equal(new Set(passwords).size, passwords.length, "never the same twice");
  assert.deepEqual(parseForm({ ...good, admin: "1admin", password: "x" }, "/f").ok, true, "a window that still sends them changes nothing");
});

test("the published source by default; FYSO_SOURCE and FYSO_REF override it, as in the Qt wizard", () => {
  assert.deepEqual(installSource({}), { source: PUBLISHED_SOURCE, ref: "main", dev: false });
  assert.deepEqual(installSource({ FYSO_SOURCE: "/src/agentic-framework", FYSO_REF: "abc123" }), {
    source: "/src/agentic-framework",
    ref: "abc123",
    dev: true,
  });
  assert.deepEqual(installSource({ FYSO_SOURCE: " ", FYSO_REF: "" }), { source: PUBLISHED_SOURCE, ref: "main", dev: false });
});

test("on Windows the request says it runs in WSL, so install.py refuses a Windows drive", () => {
  const form = { name: "Equipo", engine: "claude" as const, port: "" };
  const context = { folder: "~/Fyso", password: "kfmt-pwze-rqsu-7dnx", lang: "es" as const, source: { source: "gh:x/y", ref: "main", dev: true }, excludedPorts: [135, 445] };
  assert.equal(JSON.parse(requestLine(form, { ...context, wsl: true })).wsl, true);
  assert.equal("wsl" in JSON.parse(requestLine(form, context)), false);
});

test("a canary build installs the template at its own commit, which is not a development source", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  assert.deepEqual(installSource({}, sha), { source: PUBLISHED_SOURCE, ref: sha, dev: false });
  assert.deepEqual(installSource({ FYSO_REF: "main" }, sha), { source: PUBLISHED_SOURCE, ref: "main", dev: true });
  assert.deepEqual(installSource({}, null), installSource({}));
});

test("only a canary request carries its port range and install.py state folder", () => {
  const form: CreateForm = { name: "Ana", engine: "claude", port: "" };
  const context = { folder: "/f", password: "kfmt-pwze-rqsu-7dnx", lang: "es" as const, source: installSource({}), excludedPorts: [] };
  const stable = JSON.parse(requestLine(form, context));
  assert.equal("port_range" in stable, false);
  assert.equal("state" in stable, false);
  assert.equal(requestLine(form, { ...context, channel: null }), requestLine(form, context));
  const canary = JSON.parse(requestLine(form, { ...context, channel: { portRange: [10400, 11900], stateFolder: "fyso-canary" } }));
  assert.deepEqual(canary.port_range, [10400, 11900]);
  assert.equal(canary.state, "fyso-canary");
});
