import assert from "node:assert/strict";
import { test } from "node:test";
import { EVERY_MS, NoticePoller, WSL_EVERY_MS, type NoticePlace } from "../../src/notices/poller.ts";
import type { Reading } from "../../src/notices/reading.ts";

const nothing: Reading = { person: "ana", pending: 0, notices: [] };
const place = (id: string, distribution?: string): NoticePlace => ({ id, socket: `/s/${id}`, distribution, folder: `/srv/${id}` });

function world(read: (place: NoticePlace) => Promise<Reading | null>) {
  let clock = 0;
  let places: NoticePlace[] = [];
  const told: string[] = [];
  const poller = new NoticePoller({
    places: () => places,
    read,
    now: () => clock,
    tell: (event) => event.kind === "reading" && told.push(`${event.environment}${event.reading ? "" : " failed"}`),
  });
  return { poller, told, set: (...next: NoticePlace[]) => void (places = next), tick: (ms = EVERY_MS) => ((clock += ms), poller.tick()) };
}

test("each environment is asked on every round, one in WSL less often", async () => {
  const w = world(async () => nothing);
  w.set(place("a"), place("w", "Ubuntu"));
  // Timers drift a little either way.
  for (let i = 0; i < WSL_EVERY_MS / EVERY_MS; i++) await w.tick(EVERY_MS + (i % 2 ? 40 : -40));
  assert.deepEqual([w.told.filter((t) => t === "a").length, w.told.filter((t) => t === "w").length], [6, 1]);
  await w.tick();
  assert.equal(w.told.filter((t) => t === "w").length, 2);
});

test("a slow environment is not asked twice at once and holds back no other", async () => {
  let release = (_: Reading | null) => {};
  let asked = 0;
  const w = world((p) => (p.id === "slow" ? (asked++, new Promise((resolve) => (release = resolve))) : Promise.reject(new Error("down"))));
  w.set(place("slow"), place("b"));
  const first = w.tick();
  void w.tick();
  await new Promise(setImmediate);
  assert.equal(asked, 1);
  assert.deepEqual(w.told, ["b failed"]);
  // It stopped before it answered: that answer is not told.
  w.set(place("b"));
  release(nothing);
  await first;
  assert.ok(!w.told.includes("slow"));
});

test("what is answered after the app stopped asking is not told", async () => {
  let release = (_: Reading | null) => {};
  const w = world(() => new Promise((resolve) => (release = resolve)));
  w.set(place("a"));
  const round = w.tick();
  w.poller.stop();
  release(nothing);
  await round;
  assert.deepEqual(w.told, []);
});
