import assert from "node:assert/strict";
import { test } from "node:test";
import { availableActions, parseProcesses, runState, type Activity, type Probe } from "../../src/environments/state.ts";

// Shape of process-compose 1.124.0's GET /processes, as a started stack answered it (trimmed).
const process = (name: string, status: string, extra: Record<string, unknown> = {}) => ({
  name,
  status,
  is_ready: "Ready",
  has_ready_probe: true,
  exit_code: 0,
  restarts: 0,
  ...extra,
});
const processes = (...data: object[]): Probe => {
  const parsed = parseProcesses({ data });
  assert.ok(parsed);
  return { kind: "processes", processes: parsed };
};

test("every process ready is running", () => {
  assert.equal(runState(processes(process("caddy", "Running"), process("dagu", "Running")), null), "running");
});

test("a process without a readiness probe counts as ready once running", () => {
  assert.equal(runState(processes(process("omb", "Running", { is_ready: "-", has_ready_probe: false })), null), "running");
});

test("a process still coming up, or one that finished cleanly, keeps the stack starting or running", () => {
  assert.equal(runState(processes(process("caddy", "Running"), process("dagu", "Running", { is_ready: "Not Ready" })), null), "starting");
  assert.equal(runState(processes(process("caddy", "Launching")), null), "starting");
  assert.equal(runState(processes(process("setup", "Completed"), process("x", "Disabled"), process("caddy", "Running")), null), "running");
});

test("a crashed process, a skipped one or an empty list is failed", () => {
  assert.equal(runState(processes(process("caddy", "Running"), process("dagu", "Error")), null), "failed");
  assert.equal(runState(processes(process("setup", "Completed", { exit_code: 2 })), null), "failed");
  assert.equal(runState(processes(process("omb", "Skipped")), null), "failed");
  assert.equal(runState(processes(), null), "failed");
});

test("no socket, or a socket nobody answers, is stopped; a socket that answers garbage is failed", () => {
  assert.equal(runState({ kind: "absent" }, null), "stopped");
  assert.equal(runState({ kind: "refused" }, null), "stopped");
  assert.equal(runState({ kind: "no-answer" }, null), "failed");
});

test("the app's own command in flight wins over what the socket says", () => {
  assert.equal(runState({ kind: "absent" }, { kind: "starting" }), "starting");
  assert.equal(runState(processes(process("caddy", "Running")), { kind: "stopping" }), "stopping");
});

test("a failed start stays failed until the stack itself is healthy", () => {
  const failed: Activity = { kind: "failed", task: "up", code: 1 };
  assert.equal(runState({ kind: "absent" }, failed), "failed");
  assert.equal(runState(processes(process("caddy", "Running"), process("dagu", "Launching")), failed), "failed");
  assert.equal(runState(processes(process("caddy", "Running")), failed), "running");
});

test("a body that is not the process list is no answer", () => {
  assert.equal(parseProcesses({ error: "nope" }), null);
  assert.equal(parseProcesses({ data: [{ status: "Running" }] }), null);
  assert.equal(parseProcesses("Running"), null);
});

test("actions follow the state", () => {
  assert.deepEqual(availableActions("stopped", false), { start: true, stop: false, openPanel: false, remove: true });
  assert.deepEqual(availableActions("running", false), { start: false, stop: true, openPanel: true, remove: false });
  assert.deepEqual(availableActions("failed", false), { start: true, stop: true, openPanel: false, remove: false });
  assert.deepEqual(availableActions("missing", false), { start: false, stop: false, openPanel: false, remove: true });
});

test("a stack stuck coming up can be stopped, but nothing is offered while the app's own command runs", () => {
  assert.deepEqual(availableActions("starting", false), { start: false, stop: true, openPanel: false, remove: false });
  assert.deepEqual(availableActions("starting", true), { start: false, stop: false, openPanel: false, remove: false });
  assert.deepEqual(availableActions("stopping", true), { start: false, stop: false, openPanel: false, remove: false });
});
