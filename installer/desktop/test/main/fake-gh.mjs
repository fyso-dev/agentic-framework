// A stand-in for `gh` (publish-release.test.ts): releases and tags live in the JSON file
// FAKE_GH_STATE, and nothing leaves the machine. FAKE_GH_FAIL="<command> <name>" makes that one
// command fail: "upload <release>" (a create that dies half way, leaving its draft), "delete
// <release>" or "edit <release>". Two more make a draft that only looks uploaded: "lose <release>"
// (view does not find it) and "truncate <release>" (the create succeeds with one asset).
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

/** @typedef {{ tag: string, draft: boolean, prerelease: boolean, target: string | undefined, assets: string[] }} Release */
/** @typedef {{ releases: Release[], tags: Record<string, string | undefined> }} State */

const file = process.env.FAKE_GH_STATE ?? "";
/** @type {State} */
const state = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
/** @param {string} name */
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const save = () => writeFileSync(file, JSON.stringify(state));
/**
 * @param {string} message
 * @returns {never}
 */
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};
/** @param {string} what */
const fails = (what) => process.env.FAKE_GH_FAIL === what;
/** @param {string} tag */
const published = (tag) => state.releases.find((r) => r.tag === tag && !r.draft);
// As gh resolves a name: the published release first, else a draft.
/** @param {string} tag */
const find = (tag) => published(tag) ?? state.releases.find((r) => r.tag === tag);

if (args[0] === "api") {
  const path = args.at(-1) ?? "";
  if (args[1] === "-X") {
    const tag = path.split("/refs/tags/")[1] ?? "";
    if (!(tag in state.tags)) fail("gh: Reference does not exist (HTTP 422)");
    delete state.tags[tag];
    save();
  } else if (!published(path.split("/releases/tags/")[1] ?? "")) fail("gh: Not Found (HTTP 404)");
  process.exit(0);
}

const [, command = "", name = ""] = args;
const release = find(name);
if (command === "create") {
  const valued = ["--target", "--title", "--notes-file"];
  const files = args.slice(3).filter((a, i, all) => !a.startsWith("--") && !valued.includes(all[i - 1] ?? ""));
  const half = fails(`upload ${name}`);
  state.releases.push({
    tag: name,
    draft: args.includes("--draft") || half,
    prerelease: args.includes("--prerelease"),
    target: flag("--target"),
    assets: files.slice(0, half || fails(`truncate ${name}`) ? 1 : files.length).map((f) => basename(f)),
  });
  save();
  if (half) fail("upload: i/o timeout");
} else if (!release || fails(`${command} ${name}`)) {
  fail(release ? "gh: HTTP 502" : "release not found");
} else if (command === "view") {
  if (fails(`lose ${name}`)) fail("release not found");
  // What the script's --jq prints: isDraft, then one uploaded asset name per line.
  const assets = (flag("--json") ?? "").includes("assets") ? release.assets : [];
  process.stdout.write([release.draft, ...assets, ""].join("\n"));
} else if (command === "delete") {
  state.releases.splice(state.releases.indexOf(release), 1);
  const tagless = args.includes("--cleanup-tag") && !(name in state.tags);
  if (args.includes("--cleanup-tag")) delete state.tags[name];
  save();
  // As gh does: the release is gone, then deleting a tag that never existed fails.
  if (tagless) fail("gh: Reference does not exist (HTTP 422)");
} else if (command === "edit") {
  const tag = flag("--tag") ?? name;
  if (published(tag)) fail("Validation Failed: tag_name already_exists (HTTP 422)");
  Object.assign(release, { tag, draft: false, target: flag("--target") });
  // Publishing creates the tag only when there is none.
  state.tags[tag] ??= release.target;
  save();
} else fail(`fake gh: unknown command ${args.join(" ")}`);
