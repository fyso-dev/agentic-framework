import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeMacFeeds } from "../../scripts/merge-mac-feed.ts";

const feed = (arch: "arm64" | "x64", version = "0.1.7") => `version: ${version}
files:
  - url: Fyso-${version}-mac-${arch}.zip
    sha512: zip${arch}==
    size: 100
  - url: Fyso-${version}-${arch}.dmg
    sha512: dmg${arch}==
    size: 200
path: Fyso-${version}-mac-${arch}.zip
sha512: zip${arch}==
releaseDate: '2026-12-01T10:00:00.000Z'
`;

test("one latest-mac.yml lists both architectures' files", () => {
  const merged = mergeMacFeeds([feed("x64"), feed("arm64")]);
  assert.equal(
    merged,
    `version: 0.1.7
files:
  - url: Fyso-0.1.7-mac-x64.zip
    sha512: zipx64==
    size: 100
  - url: Fyso-0.1.7-x64.dmg
    sha512: dmgx64==
    size: 200
  - url: Fyso-0.1.7-mac-arm64.zip
    sha512: ziparm64==
    size: 100
  - url: Fyso-0.1.7-arm64.dmg
    sha512: dmgarm64==
    size: 200
path: Fyso-0.1.7-mac-x64.zip
sha512: zipx64==
releaseDate: '2026-12-01T10:00:00.000Z'
`,
  );
});

test("feeds of two builds, the same file twice or an empty feed are refused", () => {
  assert.throws(() => mergeMacFeeds([feed("x64"), feed("arm64", "0.1.8")]), /different versions/);
  assert.throws(() => mergeMacFeeds([feed("x64"), feed("x64")]), /same file/);
  assert.throws(() => mergeMacFeeds(["version: 0.1.7\nfiles:\n"]), /without files/);
  assert.throws(() => mergeMacFeeds([]), /no feed/);
});
