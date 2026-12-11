// #239: the create log's line for an error of the app itself.
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { errorFacts, failureLine, freeBytes } from "../../src/create/failure.ts";

const where = { step: "runtime", stage: "preparing", phase: "prepare" } as const;
const noSpace = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", syscall: "write", path: "/data/runtimes/stage-x/a.zip" });

test("Node's code, syscall and path are named, also from an error's cause", () => {
  assert.deepEqual(errorFacts(noSpace), { code: "ENOSPC", syscall: "write", path: "/data/runtimes/stage-x/a.zip" });
  assert.deepEqual(errorFacts(new Error("wrapped", { cause: noSpace })).code, "ENOSPC");
  assert.deepEqual(errorFacts("plain"), {});
});

test("the line is still written when the free bytes cannot be read, and no second error is thrown", async () => {
  const shown = { shown: "/data/runtimes", local: "/data/runtimes" };
  const unknown = await failureLine(noSpace, where, shown, async () => {
    throw new Error("statfs broke");
  });
  assert.match(unknown, /during runtime \(stage preparing, phase prepare\).*code=ENOSPC; syscall=write; path=\/data\/runtimes\/stage-x\/a\.zip; no space left while writing to \/data\/runtimes; free space: unknown/);
  assert.match(await failureLine(noSpace, where, shown, async () => 1234), /free space: 1234 bytes$/);
});

test("other errors name the step and Node's facts without a free-space note", async () => {
  const line = await failureLine(Object.assign(new Error("denied"), { code: "EACCES" }), where, { shown: "/x", local: "/x" });
  assert.equal(line, "create failed during runtime (stage preparing, phase prepare): Error: denied; code=EACCES");
});

test("free bytes are read on the nearest existing folder", async () => {
  assert.ok(((await freeBytes(join(tmpdir(), "fyso-not-created-yet", "deeper"))) ?? -1) >= 0);
});
