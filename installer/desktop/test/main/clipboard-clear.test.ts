import assert from "node:assert/strict";
import { test } from "node:test";
import { CLEAR_AFTER_MS, ClipboardClear, type Timers } from "../../src/main/clipboard-clear.ts";

/** A clipboard and a clock the test moves by hand. */
function fixture() {
  const board = { text: "" };
  let now = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 0;
  const fake: Timers = {
    setTimeout: (run, ms) => (timers.set(++next, { at: now + ms, run }), next),
    clearTimeout: (id) => void timers.delete(id as number),
  };
  const clear = new ClipboardClear({ readText: async () => board.text, clear: () => void (board.text = "") }, { timers: fake });
  const advance = async (ms: number) => {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) (timers.delete(id), timer.run());
    await new Promise((r) => setImmediate(r)); // the clipboard is read asynchronously
  };
  const copy = (text: string) => ((board.text = text), clear.copied(text));
  return { board, clear, advance, copy, timers };
}

test("the default delay is the 30 seconds the note promises", () => {
  assert.equal(CLEAR_AFTER_MS, 30_000);
});

test("the password leaves the clipboard 30 seconds after copying", async () => {
  const f = fixture();
  f.copy("kfmt-pwze-rqsu-7dnx");
  await f.advance(29_999);
  assert.equal(f.board.text, "kfmt-pwze-rqsu-7dnx");
  await f.advance(1);
  assert.equal(f.board.text, "");
});

test("something copied afterwards stays", async () => {
  const f = fixture();
  f.copy("kfmt-pwze-rqsu-7dnx");
  f.board.text = "an address the person copied";
  await f.advance(30_000);
  assert.equal(f.board.text, "an address the person copied");
});

test("copying again restarts the count, and the later password is the one cleared", async () => {
  const f = fixture();
  f.copy("kfmt-pwze-rqsu-7dnx");
  await f.advance(20_000);
  f.copy("abcd-efgh-jkmn-pqrs");
  await f.advance(10_000);
  assert.equal(f.board.text, "abcd-efgh-jkmn-pqrs", "not cleared at the first copy's deadline");
  await f.advance(20_000);
  assert.equal(f.board.text, "");
  assert.equal(f.timers.size, 0);
});

test("quitting clears a pending password at once, and only that", async () => {
  const f = fixture();
  f.copy("kfmt-pwze-rqsu-7dnx");
  assert.equal(f.clear.pending, true);
  await f.clear.flush();
  assert.equal(f.board.text, "");
  assert.equal(f.timers.size, 0);
  assert.equal(f.clear.pending, false, "the app may quit now");
  f.board.text = "copied after";
  await f.clear.flush();
  assert.equal(f.board.text, "copied after", "nothing pending: nothing cleared");
});
