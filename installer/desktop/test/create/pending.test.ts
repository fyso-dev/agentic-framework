import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { PENDING_FILE, atLaunch, canResume, clearPending, readPending, writePending, type PendingCreate } from "../../src/create/pending.ts";
import { scratch } from "../registry/helpers.ts";

const pending: PendingCreate = {
  version: 1,
  name: "Mi proyecto",
  folder: "/p/mi-proyecto",
  slug: "mi-proyecto",
  port: 8600,
  url: "http://panel.mi-proyecto-8600.localhost:8600",
  phase: "workflow",
  outcome: "failed",
  failedStep: null,
  message: null,
  log: "/srv/fyso-app/logs/create.log",
  startedAt: "2026-11-29T15:00:00.000Z",
};

test("resume is offered only after the install workflow finished, with the folder still there", () => {
  const cases: [Partial<PendingCreate>, boolean, boolean][] = [
    [{ phase: "prepare" }, true, false],
    [{ phase: "workflow" }, true, false],
    [{ phase: "workflow", outcome: "cancelled" }, true, false],
    [{ phase: "registered" }, true, true],
    [{ phase: "doctor" }, true, true],
    [{ phase: "doctor", outcome: "cancelled" }, true, true],
    [{ phase: "doctor", outcome: "interrupted" }, true, true],
    [{ phase: "doctor" }, false, false],
    [{ phase: "doctor", outcome: "running" }, true, false],
  ];
  for (const [patch, folderExists, expected] of cases) {
    assert.equal(canResume({ ...pending, ...patch }, folderExists), expected, JSON.stringify({ patch, folderExists }));
  }
});

test("a record still marked running at launch was cut off", () => {
  assert.equal(atLaunch({ ...pending, outcome: "running" }).outcome, "interrupted");
  const failed = { ...pending, outcome: "failed" } as const;
  assert.equal(atLaunch(failed), failed);
});

test("the record round-trips in a private file and goes away when cleared", async () => {
  const dir = await scratch();
  assert.equal(await readPending(dir), null);
  await writePending(dir, pending);
  assert.deepEqual(await readPending(dir), pending);
  if (process.platform !== "win32") assert.equal((await stat(join(dir, PENDING_FILE))).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(join(dir, PENDING_FILE), "utf8"), /password/i);
  await clearPending(dir);
  assert.equal(await readPending(dir), null);
});
