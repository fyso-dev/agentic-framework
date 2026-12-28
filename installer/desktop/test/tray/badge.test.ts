import assert from "node:assert/strict";
import { test } from "node:test";
import { badgeAlone, withBadge, type Pixels } from "../../src/tray/badge.ts";

const blank = (width: number, height: number): Pixels => ({ width, height, data: new Uint8Array(width * height * 4) });
/** One character per pixel: # white, o red, . untouched or an edge. */
const drawn = ({ width, height, data }: Pixels) => Array.from({ length: height }, (_, y) => Array.from({ length: width }, (_, x) => {
  const [blue, green, red, alpha] = data.subarray((y * width + x) * 4);
  return alpha !== 255 ? "." : red === 255 && green === 255 && blue === 255 ? "#" : red! > 200 && green! < 60 ? "o" : ".";
}).join(""));

test("nothing to count leaves the icon as it is", () => {
  const icon = blank(29, 22);
  assert.equal(withBadge(icon, 0), icon);
});

test("the number is drawn in the lower right corner, and the rest of the icon stays", () => {
  const icon = blank(29, 22);
  icon.data.fill(7, 0, 4);
  const badged = withBadge(icon, 3), rows = drawn(badged);
  assert.deepEqual([...badged.data.subarray(0, 4)], [7, 7, 7, 7]);
  assert.ok(rows.slice(0, 8).every((row) => /^\.+$/.test(row)));
  assert.deepEqual(rows.slice(10, 20).map((row) => row.slice(19, 25)), ["######", "######", "oooo##", "oooo##", "######", "######", "oooo##", "oooo##", "######", "######"]);
});

test("each number up to nine looks different, and more than nine is 9+", () => {
  const looks = Array.from({ length: 10 }, (_, i) => drawn(withBadge(blank(29, 22), i + 1)).join("\n"));
  assert.equal(new Set(looks).size, 10);
  assert.equal(drawn(withBadge(blank(29, 22), 250)).join("\n"), looks[9]);
});

test("the bigger icon Windows shrinks carries a readable number too, and so does the taskbar badge", () => {
  for (const look of [(count: number) => withBadge(blank(42, 32), count), badgeAlone]) {
    const looks = Array.from({ length: 10 }, (_, i) => drawn(look(i + 1)).join("\n"));
    assert.equal(new Set(looks).size, 10);
    assert.ok(looks.every((one) => /#/.test(one) && /o/.test(one)));
    assert.equal(drawn(look(250)).join("\n"), looks[9]);
  }
  const { width, height } = badgeAlone(12);
  assert.equal(width, height);
});
