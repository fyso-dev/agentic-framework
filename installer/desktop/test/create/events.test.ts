import assert from "node:assert/strict";
import { test } from "node:test";
import { STAGES, stagesFor, advance, doctorFailures, parseLine, type InstallEvent, type Stage } from "../../src/create/events.ts";

test("install.py's own events", () => {
  assert.deepEqual(parseLine('{"fyso": "target", "folder": "/p/mi-proyecto", "slug": "mi-proyecto", "port": 8600, "url": "http://panel.mi-proyecto-8600.localhost:8600"}'), {
    kind: "target",
    folder: "/p/mi-proyecto",
    slug: "mi-proyecto",
    port: 8600,
    url: "http://panel.mi-proyecto-8600.localhost:8600",
  });
  assert.deepEqual(parseLine('{"fyso": "phase", "phase": "doctor"}'), { kind: "phase", phase: "doctor" });
  assert.deepEqual(parseLine('{"fyso": "result", "outcome": "failed", "phase": "workflow", "message": "Installation command failed (exit 1)."}'), {
    kind: "result",
    outcome: "failed",
    phase: "workflow",
    message: "Installation command failed (exit 1).",
  });
  assert.deepEqual(parseLine('{"fyso": "result", "outcome": "cancelled", "phase": "prepare"}'), { kind: "result", outcome: "cancelled", phase: "prepare", message: null });
});

test("malformed own events are ignored, not guessed", () => {
  for (const line of [
    '{"fyso": "target", "folder": "/p", "slug": "p", "port": "8600", "url": "u"}',
    '{"fyso": "phase", "phase": "later"}',
    '{"fyso": "result", "outcome": "maybe", "phase": "doctor"}',
    '{"fyso": "other"}',
    '{"fyso": "target"',
  ]) {
    assert.equal(parseLine(line), null, line);
  }
});

test("Dagu's step log and its closing summary", () => {
  const started = '{"time":"2026-11-29T12:56:00-03:00","level":"INFO","msg":"Step started","dag":"fyso-install","run-id":"x","step":"tool_node"}';
  assert.deepEqual(parseLine(started), { kind: "step", step: "tool_node" });
  assert.equal(parseLine('{"level":"INFO","msg":"DAG run started","dag":"fyso-install"}'), null);
  assert.deepEqual(parseLine("├─tool_caddy (2.1s) [failed]"), { kind: "step-failed", step: "tool_caddy" });
  assert.deepEqual(parseLine("└─start (31s) [failed]"), { kind: "step-failed", step: "start" });
  assert.equal(parseLine("├─generate (7.0s) [succeeded]"), null);
  assert.equal(parseLine("└─start [aborted]"), null);
  assert.equal(parseLine("Instalando Mi proyecto en /p/mi-proyecto…"), null);
  assert.equal(parseLine("{not json"), null);
});

test("the stage moves forward with the workflow's steps and never back", () => {
  // Dagu starts Copier and the tool installs together, in either order.
  const step = (s: string): InstallEvent => ({ kind: "step", step: s });
  let stage: Stage = "preparing";
  const seen: Stage[] = [];
  for (const event of [step("tool_dagu"), step("generate"), step("trust"), step("tool_node"), step("web_auth"), step("setup"), step("git"), step("start"), { kind: "phase", phase: "registered" } as const, { kind: "phase", phase: "doctor" } as const]) {
    stage = advance(stage, event);
    if (seen.at(-1) !== stage) seen.push(stage);
  }
  assert.deepEqual(seen, stagesFor(false).slice(1));
  // install.py never reaches the Biz stage; the creator sets it for a Biz environment only.
  assert.deepEqual(stagesFor(true), [...stagesFor(false), "connecting"]);
  assert.deepEqual(stagesFor(true), [...STAGES]);
});

test("doctor's failed checks come from its last run in the log, warnings and passes left out", () => {
  const log = [
    "[doctor] $ framework/scripts/doctor.sh",
    "  ✗ old failure from an earlier run",
    "$ mise run doctor",
    "[doctor] $ framework/scripts/doctor.sh",
    "  ✓ dagu",
    "  ! codex is not signed in (optional: no bot uses it)",
    "  ✗ no coding engine is signed in: run 'claude' and /login",
    '{"msg":"Step started","step":"x"}',
    "1 check(s) failed.",
  ].join("\n");
  assert.deepEqual(doctorFailures(log), ["no coding engine is signed in: run 'claude' and /login"]);
  assert.deepEqual(doctorFailures("Installing\nno doctor here\n  ✗ not doctor's"), []);
  // As mise prints it with colours (measured on a macOS CI runner).
  const coloured = "\x1b[32m\x1b[2m[doctor]\x1b[0m \x1b[1m$ framework/scripts/doctor.sh\x1b[0m\nLogins\n  ✗ claude is not signed in\n  ! pi is not signed in\n";
  assert.deepEqual(doctorFailures(coloured), ["claude is not signed in"]);
});

test("only recognized checkpoints are accepted, with no other fields forwarded", () => {
  const id = "89a7d6da-95f1-4480-91e5-88787be90dc6";
  const receipt = (mode: string, next: string, token = id) =>
    parseLine(JSON.stringify({ fyso: "checkpoint", id: token, mode, next, extra: "ignore" }));
  for (const [mode, next] of [["dagu", "workflow"], ["bundle", "trust"], ["bundle", "start"], ["windows", "setup"], ["windows", "start"]] as const) {
    assert.deepEqual(receipt(mode, next), { kind: "checkpoint", checkpoint: { id, mode, next } });
  }
  for (const flag of [false, true, "false", null]) {
    const event = parseLine(JSON.stringify({ fyso: "checkpoint", id, mode: "dagu", next: "workflow", needs_password: flag }));
    assert.equal(event?.kind === "checkpoint" && event.accessReady, flag === false ? true : undefined);
  }
  assert.equal(receipt("bundle", "generate"), null);
  assert.equal(receipt("dagu", "start"), null);
  assert.equal(receipt("windows", "workflow"), null);
  assert.equal(receipt("dagu", "workflow", "../other"), null);
});
