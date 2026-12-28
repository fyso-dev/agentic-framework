import assert from "node:assert/strict";
import { test } from "node:test";
import type { Notice, Reading } from "../../src/notices/reading.ts";
import { badge, BURST, destination, FAILURES, initialNotices, reduceNotices, RESTLESS, type NoticesEvent } from "../../src/notices/reducer.ts";

const notice = (key: string, mark = "1", more: Partial<Notice> = {}): Notice => ({ key, mark, type: "sala", thread: `t-${key}`, title: key, person: "Bruno", count: 1, ...more });
const reading = (...notices: Notice[]): Reading => ({ person: "ana", pending: notices.length, notices });

/** The app over time: each step gives what it did, as `show k` (`~` silent), `summary 3`, `close k`. */
function world(enabled = true) {
  let state = initialNotices(enabled);
  const name = (id: string) => id.split("\n")[1]!;
  const step = (event: NoticesEvent) => {
    const { state: next, effects } = reduceNotices(state, event);
    state = next;
    return effects.map((e) => (e.kind === "close" ? `close ${name(e.id)}` : e.content.kind === "summary" ? `summary ${e.content.count}${e.silent ? " ~" : ""}` : `show ${name(e.id)} ${e.content.notice.mark}${e.silent ? " ~" : ""}`));
  };
  return {
    read: (environment: string, value: Reading | null) => step({ kind: "reading", environment, reading: value }),
    running: (...ids: string[]) => step({ kind: "running", environments: new Set(ids) }),
    enable: (value: boolean) => step({ kind: "enabled", enabled: value }),
    badge: () => badge(state),
    open: (key: string, person = "ana") => destination(state, `${person}\n${key}`),
    summary: (environment: string) => destination(state, `\n${environment}`),
    /** Past an environment's first reading, with nothing waiting. */
    ready(...ids: string[]) {
      for (const id of ids) step({ kind: "reading", environment: id, reading: reading() });
      return this;
    },
  };
}

test("a notice shows on its second reading in a row, once", () => {
  const w = world().ready("a");
  assert.deepEqual(w.read("a", reading(notice("k"))), []);
  assert.deepEqual(w.read("a", reading(notice("k"))), ["show k 1"]);
  assert.deepEqual(w.read("a", reading(notice("k"))), []);
  assert.deepEqual(w.open("k"), { environment: "a", thread: "t-k" });
});

test("what an open page reads at once never shows", () => {
  const w = world().ready("a");
  for (const mark of ["1", "2", "3"]) {
    assert.deepEqual(w.read("a", reading(notice("k", mark))), []);
    assert.deepEqual(w.read("a", reading()), []);
  }
});

test("something new under the same key replaces the notification without a sound; read, it closes", () => {
  const w = world().ready("a");
  w.read("a", reading(notice("k")));
  w.read("a", reading(notice("k")));
  assert.deepEqual(w.read("a", reading(notice("k", "2"))), []);
  assert.deepEqual(w.read("a", reading(notice("k", "2"))), ["show k 2 ~"]);
  assert.deepEqual(w.read("a", reading()), ["close k"]);
  assert.equal(w.open("k"), null);
  assert.deepEqual([w.read("a", reading(notice("k", "2"))), w.read("a", reading(notice("k", "2")))], [[], []], "already told");
  w.read("a", reading(notice("k", "3")));
  assert.deepEqual(w.read("a", reading(notice("k", "3"))), ["show k 3"], "a new matter sounds again");
});

test("a room that never stops is told too, but not on every reading", () => {
  const w = world().ready("a");
  const shown = Array.from({ length: RESTLESS * 2 }, (_, i) => w.read("a", reading(notice("k", String(i)))));
  assert.deepEqual(shown.flat(), [`show k ${RESTLESS - 1}`, `show k ${RESTLESS * 2 - 1} ~`]);
});

test("the first reading of an environment is one summary, and nothing when nothing waits", () => {
  const w = world();
  assert.deepEqual(w.read("a", reading(notice("k"), notice("l"), notice("m"))), ["summary 3"]);
  assert.deepEqual(w.summary("a"), { environment: "a", thread: null });
  assert.deepEqual(w.read("a", reading(notice("k"), notice("l"), notice("m"))), []);
  assert.deepEqual(w.read("a", reading(notice("m"))), []);
  assert.deepEqual(w.read("a", reading()), ["close a"], "it closes with the last one it told");
  assert.deepEqual(world().read("a", reading()), []);
  assert.deepEqual(world().read("a", reading(notice("k"))), ["show k 1"], "a single one says what it is");
});

test("without collaboration at first, the first reading is the one that has it", () => {
  const w = world();
  assert.deepEqual(w.read("a", { person: null, pending: 0, notices: [] }), []);
  assert.deepEqual(w.read("a", reading(notice("k"), notice("l"))), ["summary 2"]);
});

test("news on something the summary told gets its own notification, with a sound", () => {
  const w = world();
  w.read("a", reading(notice("k"), notice("l")));
  w.read("a", reading(notice("k", "2"), notice("l")));
  assert.deepEqual(w.read("a", reading(notice("k", "2"), notice("l"))), ["show k 2"]);
  assert.deepEqual(w.read("a", reading(notice("k", "2"))), ["close a"], "the summary only stood for the other");
});

test("many at once after the first reading are one summary too", () => {
  const w = world().ready("a");
  const many = Array.from({ length: BURST + 1 }, (_, i) => notice(`k${i}`));
  w.read("a", reading(...many));
  assert.deepEqual(w.read("a", reading(...many)), [`summary ${BURST + 1}`]);
  const v = world().ready("a");
  v.read("a", reading(...many.slice(1)));
  assert.equal(v.read("a", reading(...many.slice(1))).length, BURST);
});

test("more in the matters a summary already told replaces it without a sound; one more matter sounds", () => {
  const w = world().ready("a");
  const many = (mark: string, n = BURST + 1) => reading(...Array.from({ length: n }, (_, i) => notice(`k${i}`, mark)));
  const steady = (value: Reading) => [...w.read("a", value), ...w.read("a", value)];
  assert.deepEqual(steady(many("1")), [`summary ${BURST + 1}`]);
  assert.deepEqual(steady(many("2")), [`summary ${BURST + 1} ~`]);
  assert.deepEqual(steady(many("3", BURST + 2)), [`summary ${BURST + 2}`]);
});

test("the same notice in two environments is told once, and opens in one that still has it", () => {
  const w = world().ready("a", "b");
  w.read("a", reading(notice("k")));
  w.read("b", reading(notice("k")));
  assert.deepEqual([...w.read("a", reading(notice("k"))), ...w.read("b", reading(notice("k")))], ["show k 1"]);
  assert.deepEqual(w.running("b"), []);
  assert.deepEqual(w.open("k"), { environment: "b", thread: "t-k" });
  assert.deepEqual(w.running(), ["close k"]);
});

test("two environments that say different marks of the same notice do not take turns showing it", () => {
  const w = world().ready("a", "b");
  const round = () => [...w.read("a", reading(notice("k", "1"))), ...w.read("b", reading(notice("k", "2")))];
  round();
  assert.deepEqual(round(), ["show k 1", "show k 2 ~"]);
  assert.deepEqual(Array.from({ length: 20 }, round).flat(), []);
});

test("a second environment of the same person adds nothing on its first reading", () => {
  const w = world();
  assert.deepEqual(w.read("a", reading(notice("k"), notice("l"))), ["summary 2"]);
  assert.deepEqual(w.read("b", reading(notice("k"), notice("l"))), []);
});

test("two people on one computer are told apart", () => {
  const w = world().ready("a");
  w.read("b", { person: "eva", pending: 0, notices: [] });
  const eva: Reading = { person: "eva", pending: 1, notices: [notice("k")] };
  w.read("a", reading(notice("k")));
  w.read("b", eva);
  assert.deepEqual([...w.read("a", reading(notice("k"))), ...w.read("b", eva)], ["show k 1", "show k 1"]);
  assert.equal(w.open("k", "eva")?.environment, "b");
});

test("a failure or two changes nothing; an environment that keeps failing has nothing to say", () => {
  const w = world().ready("a");
  w.read("a", reading(notice("k")));
  assert.deepEqual(w.read("a", null), []);
  assert.deepEqual(w.read("a", reading(notice("k"))), ["show k 1"]);
  for (let i = 1; i < FAILURES; i++) assert.deepEqual(w.read("a", null), []);
  assert.equal(w.badge(), 1);
  assert.deepEqual(w.read("a", null), ["close k"]);
  assert.equal(w.badge(), 0);
  assert.deepEqual(w.read("never", null), []);
});

test("an environment that stopped and came back does not repeat what it told", () => {
  const w = world().ready("a");
  w.read("a", reading(notice("k")));
  w.read("a", reading(notice("k")));
  assert.deepEqual(w.running(), ["close k"]);
  const again = [w.read("a", reading(notice("k"), notice("l"))), w.read("a", reading(notice("k"), notice("l")))];
  assert.deepEqual(again.flat(), ["show l 1"]);
});

test("switched off nothing shows, what was there closes, and switching on does not replay it", () => {
  const w = world().ready("a");
  w.read("a", reading(notice("k")));
  w.read("a", reading(notice("k")));
  assert.deepEqual(w.enable(false), ["close k"]);
  w.read("a", reading(notice("k"), notice("l")));
  assert.deepEqual(w.read("a", reading(notice("k"), notice("l"))), []);
  assert.equal(w.badge(), 2, "the number goes on");
  assert.deepEqual(w.enable(true), []);
  assert.deepEqual(w.read("a", reading(notice("k"), notice("l"))), []);
  w.read("a", reading(notice("m")));
  assert.deepEqual(w.read("a", reading(notice("m"))), ["show m 1"]);
});

test("the number is each person's highest, added up", () => {
  const w = world();
  w.read("a", { person: "ana", pending: 3, notices: [] });
  w.read("b", { person: "ana", pending: 5, notices: [] });
  w.read("c", { person: "eva", pending: 2, notices: [] });
  w.read("d", { person: null, pending: 0, notices: [] });
  assert.equal(w.badge(), 7);
  w.running("a", "c");
  assert.equal(w.badge(), 5);
});
