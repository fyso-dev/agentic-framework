import assert from "node:assert/strict";
import { test } from "node:test";
import { PUBLISHED_SOURCE, installSource, parseForm, requestLine, type CreateForm } from "../../src/create/request.ts";

const good: CreateForm = { name: "  Mi proyecto ", engine: "codex", admin: "ana", password: "a long enough pass", port: "" };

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
  assert.deepEqual(wrong({ admin: "1admin" }), ["admin"]);
  assert.deepEqual(wrong({ admin: "a b" }), ["admin"]);
  assert.deepEqual(wrong({ password: "short" }), ["password"]);
  assert.deepEqual(wrong({ password: "ñ".repeat(37) }), ["password"], "72 bytes is the limit, not 72 characters");
  assert.deepEqual(wrong({ password: "ñ".repeat(36) }), []);
  assert.deepEqual(wrong({ port: "8405" }), ["port"]);
  assert.deepEqual(wrong({ port: "80" }), ["port"]);
  assert.deepEqual(wrong({ port: "8600" }), []);
  assert.deepEqual(wrong({ name: 3, password: null }), ["name", "password"], "non-strings are refused, not coerced");
  assert.deepEqual(parseForm(null, "/f").ok, false);
});

test("the request line carries what install.py reads, events on, and nothing else", () => {
  const line = requestLine(
    { ...good, name: "Mi proyecto", port: "8600" },
    { folder: "/srv/ana/Fyso", lang: "es", source: installSource({}), excludedPorts: [8400, 8419] },
  );
  assert.ok(line.endsWith("\n") && !line.slice(0, -1).includes("\n"), "exactly one line");
  assert.deepEqual(JSON.parse(line), {
    name: "Mi proyecto",
    folder: "/srv/ana/Fyso",
    engine: "codex",
    admin: "ana",
    password: "a long enough pass",
    port: 8600,
    lang: "es",
    source: PUBLISHED_SOURCE,
    ref: "main",
    excluded_ports: [8400, 8419],
    events: true,
  });
  const automatic = JSON.parse(requestLine(good, { folder: "/f", lang: "en", source: installSource({}), excludedPorts: [] }));
  assert.equal("port" in automatic, false, "a blank port lets install.py choose");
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
  const form = { name: "Equipo", engine: "claude" as const, admin: "admin", password: "contraseña larga 1", port: "" };
  const context = { folder: "~/Fyso", lang: "es" as const, source: { source: "gh:x/y", ref: "main", dev: true }, excludedPorts: [135, 445] };
  assert.equal(JSON.parse(requestLine(form, { ...context, wsl: true })).wsl, true);
  assert.equal("wsl" in JSON.parse(requestLine(form, context)), false);
});
