// Merge the per-architecture macOS update feeds (latest-mac-arm64.yml, latest-mac-x64.yml, each
// written on its own runner by scripts/package.ts) into the one latest-mac.yml electron-updater
// reads: the same version, every architecture's files. electron-updater picks the arm64 file on
// Apple silicon and the other one on Intel. The files are electron-builder's own simple YAML, so
// this joins their `files:` lists as text instead of adding a YAML parser.
//   node scripts/merge-mac-feed.ts <out> <feed> [<feed>…]
import { readFileSync, writeFileSync } from "node:fs";

const field = (text: string, name: string) => text.match(new RegExp(`^${name}: *(.*)$`, "m"))?.[1]?.trim() ?? null;

/** The `files:` entries of one feed, as their lines. */
function fileEntries(text: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf("files:");
  if (start < 0) throw new Error("feed without files");
  const entries: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!/^\s/.test(line) || !line.trim()) break;
    entries.push(line);
  }
  if (!entries.some((l) => /^\s*- url: /.test(l))) throw new Error("feed without files");
  return entries;
}

export function mergeMacFeeds(feeds: readonly string[]): string {
  const [first, ...rest] = feeds;
  if (!first) throw new Error("no feed to merge");
  const version = field(first, "version");
  if (!version) throw new Error("feed without a version");
  for (const feed of rest) if (field(feed, "version") !== version) throw new Error(`feeds of different versions: ${version}, ${field(feed, "version")}`);
  const files = feeds.flatMap(fileEntries);
  const urls = files.filter((l) => /^\s*- url: /.test(l));
  if (new Set(urls).size !== urls.length) throw new Error("the same file in two feeds");
  // The legacy single-file fields stay the first feed's; electron-updater reads `files`.
  const tail = first.split(/\r?\n/).filter((line) => /^(path|sha512|releaseDate):/.test(line));
  return [`version: ${version}`, "files:", ...files, ...tail, ""].join("\n");
}

if (import.meta.main) {
  const [out, ...inputs] = process.argv.slice(2);
  if (!out || inputs.length === 0) throw new Error("usage: merge-mac-feed.ts <out> <feed> [<feed>…]");
  writeFileSync(out, mergeMacFeeds(inputs.map((f) => readFileSync(f, "utf8"))));
}
