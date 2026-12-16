import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

// publish-release.sh against a fake gh: no release is ever touched. The script runs on Linux.
const skip = process.platform === "win32";
const script = fileURLToPath(new URL("../../scripts/publish-release.sh", import.meta.url));
const fakeGh = fileURLToPath(new URL("fake-gh.mjs", import.meta.url));

type Release = { tag: string; draft: boolean; prerelease: boolean; target: string; assets: string[] };
type State = { releases: Release[]; tags: Record<string, string> };

const OLD = "a".repeat(40);
const NEW = "b".repeat(40);
const old = (tag: string, prerelease: boolean): Release => ({ tag, draft: false, prerelease, target: OLD, assets: ["old"] });

function setup(t: TestContext, canary: boolean) {
  const root = mkdtempSync(join(tmpdir(), "publish-release-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = join(root, "dist");
  const bin = join(root, "bin");
  const stateFile = join(root, "state.json");
  mkdirSync(dist);
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${fakeGh}" "$@"\n`);
  writeFileSync(join(bin, "sleep"), "#!/bin/sh\n");
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "sleep"), 0o755);
  const prefix = canary ? "Fyso-Canary" : "Fyso";
  for (const name of ["a.AppImage", "a.deb", "a-arm64.dmg", "a-x64.dmg", "a-mac-arm64.zip", "a-mac-x64.zip", `${prefix}-Setup-1.exe`, "latest-linux.yml"]) {
    writeFileSync(join(dist, name), name);
  }
  writeFileSync(join(dist, "latest.yml"), "version: 0.1.7\n");
  for (const arch of ["arm64", "x64"]) {
    writeFileSync(
      join(dist, `latest-mac-${arch}.yml`),
      `version: 0.1.7\nfiles:\n  - url: a-mac-${arch}.zip\n    sha512: ${arch}==\n    size: 1\npath: a-mac-${arch}.zip\nsha512: ${arch}==\nreleaseDate: '2026-12-01T10:00:00.000Z'\n`,
    );
  }
  const tags = canary ? ["desktop-canary"] : ["desktop-latest", "desktop-preview"];
  const before: State = {
    releases: tags.map((tag) => old(tag, tag !== "desktop-latest")),
    tags: Object.fromEntries(tags.map((tag) => [tag, OLD])),
  };
  writeFileSync(stateFile, JSON.stringify(before));
  const run = (fail = "") => {
    const result = spawnSync("bash", [script, ...(canary ? ["--canary"] : []), dist, NEW], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, GH_REPO: "o/r", GH_TOKEN: "fake", FAKE_GH_STATE: stateFile, FAKE_GH_FAIL: fail },
    });
    const state = JSON.parse(readFileSync(stateFile, "utf8")) as State;
    return { status: result.status, stderr: result.stderr, state };
  };
  const seed = (state: State) => writeFileSync(stateFile, JSON.stringify(state));
  return { run, before, seed };
}

const published = (state: State) => state.releases.filter((r) => !r.draft).sort((a, b) => a.tag.localeCompare(b.tag));

function assertReplaced(state: State, tags: string[]) {
  assert.deepEqual(published(state).map((r) => r.tag), tags);
  assert.deepEqual(state.releases.filter((r) => r.draft), []);
  for (const release of published(state)) {
    assert.equal(release.target, NEW);
    assert.equal(state.tags[release.tag], NEW);
    assert.ok(release.assets.includes("a.AppImage"), `${release.tag} has the new files`);
    assert.equal(release.prerelease, release.tag === "desktop-canary" || release.tag === "desktop-preview");
  }
}

test("canary: a failed upload keeps the published release, and the next run replaces it", { skip }, (t) => {
  const { run, before } = setup(t, true);
  const failed = run("upload desktop-canary-next");
  assert.notEqual(failed.status, 0);
  assert.deepEqual(published(failed.state), before.releases);
  assert.deepEqual(failed.state.tags, before.tags);

  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assertReplaced(again.state, ["desktop-canary"]);
});

for (const upload of ["desktop-latest-next", "desktop-preview-next"]) {
  test(`stable: a failed upload of ${upload} replaces nothing`, { skip }, (t) => {
    const { run, before } = setup(t, false);
    const failed = run(`upload ${upload}`);
    assert.notEqual(failed.status, 0);
    assert.deepEqual(published(failed.state), before.releases);
    assert.deepEqual(failed.state.tags, before.tags);

    const again = run();
    assert.equal(again.status, 0, again.stderr);
    assertReplaced(again.state, ["desktop-latest", "desktop-preview", "desktop-v0.1.7"]);
  });
}

test("stable: a half-uploaded permanent copy is uploaded again", { skip }, (t) => {
  const { run } = setup(t, false);
  assert.notEqual(run("upload desktop-v0.1.7-next").status, 0);
  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assertReplaced(again.state, ["desktop-latest", "desktop-preview", "desktop-v0.1.7"]);
});

test("canary: an old release that cannot be deleted keeps its tag", { skip }, (t) => {
  const { run, before } = setup(t, true);
  const failed = run("delete desktop-canary");
  assert.notEqual(failed.status, 0);
  assert.deepEqual(published(failed.state), before.releases);
  assert.deepEqual(failed.state.tags, before.tags);
});

// What the old script left behind: the rolling release as a draft, with no assets and no git tag.
test("canary: a stuck draft without a tag is replaced with no manual cleanup", { skip }, (t) => {
  const { run, seed } = setup(t, true);
  seed({ releases: [{ tag: "desktop-canary", draft: true, prerelease: true, target: OLD, assets: [] }], tags: {} });
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assertReplaced(result.state, ["desktop-canary"]);
});

for (const [problem, fail] of [["is not found", "lose"], ["is incomplete", "truncate"]] as const) {
  test(`canary: a draft that ${problem} deletes nothing`, { skip }, (t) => {
    const { run, before } = setup(t, true);
    const failed = run(`${fail} desktop-canary-next`);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /nothing was deleted/);
    assert.deepEqual(published(failed.state), before.releases);
    assert.deepEqual(failed.state.tags, before.tags);
  });
}

test("stable: an incomplete draft of desktop-latest deletes nothing", { skip }, (t) => {
  const { run, before } = setup(t, false);
  const failed = run("truncate desktop-latest-next");
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /nothing was deleted/);
  assert.deepEqual(published(failed.state), before.releases);
  assert.deepEqual(failed.state.tags, before.tags);
});

test("canary: a failed swap leaves the complete draft, and the next run publishes", { skip }, (t) => {
  const { run } = setup(t, true);
  const failed = run("edit desktop-canary-next");
  assert.notEqual(failed.status, 0);
  assert.deepEqual(failed.state.releases.map((r) => [r.tag, r.draft]), [["desktop-canary-next", true]]);

  const again = run();
  assert.equal(again.status, 0, again.stderr);
  assertReplaced(again.state, ["desktop-canary"]);
});
