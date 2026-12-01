// What the app needs from a generated project's own files, read the way the Swift app reads
// them (installer/macos/app/Fyso.swift, instance()): the slug that names its process-compose
// socket and the panel URL.
import { basename, join } from "node:path";
import { answers, readOptional } from "../registry/legacy.ts";
import type { Environment } from "../registry/model.ts";
import { localFolder } from "./wsl.ts";

export type ProjectFiles = {
  /** .copier-answers.yml, or null when missing. */
  readonly answers: string | null;
  /** .data/panel/project.json, or null when missing. */
  readonly panelProject: string | null;
};

export type ProjectInfo = { readonly slug: string; readonly panelUrl: string; readonly socket: string; readonly log: string };

/** Same name as lib.sh's PC_SOCKET: /tmp/fyso-${FYSO_PROJECT}-${FYSO_HTTP_PORT}.sock. */
export function socketPath(slug: string, port: number): string {
  return `/tmp/fyso-${slug}-${port}.sock`;
}

export function projectInfo(environment: Environment, files: ProjectFiles): ProjectInfo {
  const a = answers(files.answers ?? "");
  const slug = a.get("project_slug") || basename(environment.folder);
  const webDomain = a.get("web_domain");
  // Same default as the project's mise.toml: FYSO_WEB_DOMAIN = <slug>-<port>.localhost.
  const domain = webDomain && webDomain !== "null" ? webDomain : `${slug}-${environment.port}.localhost`;
  let panelUrl = `http://panel.${domain}:${environment.port}`;
  try {
    const recorded = JSON.parse(files.panelProject ?? "{}")?.urls?.panel;
    if (typeof recorded === "string" && /^https?:\/\//.test(recorded)) panelUrl = recorded;
  } catch {
    // An unreadable project.json keeps the derived URL.
  }
  return {
    slug,
    panelUrl,
    socket: socketPath(slug, environment.port),
    log: join(localFolder(environment), ".data", "logs", "desktop.log"),
  };
}

export async function readProjectInfo(environment: Environment): Promise<ProjectInfo> {
  const folder = localFolder(environment);
  const [answersText, panelProject] = await Promise.all([
    readOptional(join(folder, ".copier-answers.yml")),
    readOptional(join(folder, ".data", "panel", "project.json")),
  ]);
  return projectInfo(environment, { answers: answersText, panelProject });
}
