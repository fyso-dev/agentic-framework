// What the app needs from a generated project's own files, read the way the Swift app reads
// them (installer/macos/app/Fyso.swift, instance()): the slug that names its process-compose
// socket and the panel URL.
import { basename, join } from "node:path";
import { readClaudeFiles, type ClaudeFiles } from "../engines/claude-secret.ts";
import { answers, readOptional } from "../registry/legacy.ts";
import type { Environment } from "../registry/model.ts";
import { localFolder } from "./wsl.ts";

export type ProjectFiles = {
  /** .copier-answers.yml, or null when missing. */
  readonly answers: string | null;
  /** .data/panel/project.json, or null when missing. */
  readonly panelProject: string | null;
  /** project/auth/tinyauth.yaml, the web login's own configuration. */
  readonly tinyauth?: string | null;
  /** extensions/biz/tinyauth.providers.yaml, fyso-ext-biz's sign-in provider (D99). */
  readonly bizProvider?: string | null;
  /** What it holds for Claude (D100); null for an environment in WSL. */
  readonly claude?: ClaudeFiles | null;
};

/**
 * How a person signs in to the panel. `biz`: the web login sends them straight to Fyso Business,
 * so the local password is only an emergency key the window does not offer.
 */
export type SignIn = "password" | "biz";

export type ProjectInfo = {
  readonly slug: string;
  readonly panelUrl: string;
  readonly socket: string;
  readonly log: string;
  readonly signIn: SignIn;
  readonly claude: ClaudeFiles | null;
};

/** fyso-ext-biz's provider id, the value its connection hook gives `oauth.autoRedirect`. */
export const BIZ_PROVIDER = "fyso-biz";

/**
 * `oauth.autoRedirect` in Tinyauth's YAML, read for that one key in block style (how Tinyauth's
 * docs and fyso-ext-biz write it). Any other shape reads as unset, which keeps the password.
 */
export function autoRedirect(text: string): string | null {
  let inOauth = false;
  let indent: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(#.*)?$/.test(line)) continue;
    const depth = line.length - line.trimStart().length;
    if (depth === 0) {
      inOauth = /^oauth\s*:\s*(#.*)?$/.test(line);
      indent = null;
      continue;
    }
    if (!inOauth) continue;
    indent ??= depth;
    if (depth !== indent) continue;
    const match = /^autoRedirect\s*:\s*(?:"([^"]*)"|'([^']*)'|([^\s#"']+))\s*(#.*)?$/.exec(line.trim());
    if (match) return match[1] ?? match[2] ?? match[3] ?? null;
  }
  return null;
}

/**
 * A Fyso Business environment signs in with Fyso Business when the extension's provider is there
 * and the login redirects to it. The hook sets the redirect only once the provider's client is
 * stored, a project that chose another value keeps its password form, and removing the extension
 * drops the provider (the redirect stays behind). Anything less keeps "Copy password".
 */
export function signIn(environment: Environment, files: ProjectFiles): SignIn {
  const biz = environment.origin.kind === "biz" && files.bizProvider != null && autoRedirect(files.tinyauth ?? "") === BIZ_PROVIDER;
  return biz ? "biz" : "password";
}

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
    const urls = JSON.parse(files.panelProject ?? "{}")?.urls;
    const recorded = urls?.panel ?? (typeof urls?.dagu === "string" && /^https?:\/\/dagu\./.test(urls.dagu) ? urls.dagu.replace(/^(https?:\/\/)dagu\./, "$1panel.") : null);
    if (typeof recorded === "string" && /^https?:\/\//.test(recorded)) panelUrl = recorded;
  } catch {
    // An unreadable project.json keeps the derived URL.
  }
  return {
    slug,
    panelUrl,
    socket: socketPath(slug, environment.port),
    log: join(localFolder(environment), ".data", "logs", "desktop.log"),
    signIn: signIn(environment, files),
    claude: files.claude ?? null,
  };
}

export async function readProjectInfo(environment: Environment): Promise<ProjectInfo> {
  const folder = localFolder(environment);
  const biz = environment.origin.kind === "biz";
  const answersText = await readOptional(join(folder, ".copier-answers.yml"));
  const [panelProject, tinyauth, bizProvider, claude] = await Promise.all([
    readOptional(join(folder, ".data", "panel", "project.json")),
    biz ? readOptional(join(folder, "project", "auth", "tinyauth.yaml")) : null,
    biz ? readOptional(join(folder, "extensions", "biz", "tinyauth.providers.yaml")) : null,
    environment.distribution ? null : readClaudeFiles(folder, answers(answersText ?? "").get("engine")),
  ]);
  return projectInfo(environment, { answers: answersText, panelProject, tinyauth, bizProvider, claude });
}
