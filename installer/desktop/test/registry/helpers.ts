import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanonicalFolder, Environment, EnvironmentId, PortBase } from "../../src/registry/model.ts";

/** A fresh folder, by its canonical path (macOS's temporary folder is behind a symlink). */
export async function scratch(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), "fyso-registry-test-")));
}

export function localEnvironment(id: string, folder: string, port = 8400, name = id): Environment {
  return {
    id: id as EnvironmentId,
    name,
    folder: folder as CanonicalFolder,
    port: port as PortBase,
    origin: { kind: "local" },
  };
}

/** A generated project as install.py leaves it: the Copier answers, optionally bound to Biz. */
export async function project(
  folder: string,
  answers: { name: string; slug: string; port: number | string },
  biz?: Record<string, string>,
): Promise<string> {
  await mkdir(folder, { recursive: true });
  await writeFile(
    join(folder, ".copier-answers.yml"),
    [
      "# Changes here will be overwritten by Copier; NEVER EDIT MANUALLY",
      "_commit: v0.1.13",
      "engine: claude",
      `port_base: ${answers.port}`,
      `project_name: ${answers.name}`,
      `project_slug: ${answers.slug}`,
      "web_domain: ''",
      "",
    ].join("\n"),
  );
  if (biz) {
    const lines = Object.entries(biz).map(([k, v]) => `${k}: ${v}`);
    await writeFile(join(folder, ".copier-answers.ext-biz.yml"), ["_commit: v0.5.2", ...lines, ""].join("\n"));
  }
  return folder;
}
