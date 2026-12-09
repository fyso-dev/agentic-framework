// The host side of slot C (docs/extensions-contract.md, "Herdr view"): the only road an extension's
// Herdr view has to the project. It is a CLI the view runs with `exec` (the shell hands the view the
// exact command prefix in `props.host`), so the view never sees the person's cookies.
//
//   node ext-host.mjs <ext> access
//   node ext-host.mjs <ext> api <METHOD> <path> [bodyFile]
//   node ext-host.mjs <ext> run <dag> <outputKey> [paramsFile] [timeoutSeconds]
//
// Every call goes through the gateway with the person's session (gateway.mjs), so the gateway's login
// and the project's access policy (`authorize.caddy`) decide it exactly as for the web panel. On top
// of that this file narrows what a view may name to its own extension: `/api/ext/<ext>/**`, the
// workflows the project's inventory gives the extension (framework/scripts/extensions.cjs `workflows`,
// an exact list, so `ext-sales-ops-*` never counts as `sales`'s when `sales-ops` is installed; plus the
// framework's bot plan/apply workflows an extension that imports bots needs), the panel's access answer
// and the bot roster. Anything else is refused here.
// Request bodies come from a private file under `<app home>/data/fyso/tmp/` (never argv), deleted at once.
// Nothing here prints a cookie or a request body; answers are JSON on stdout.
import { readFileSync, realpathSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gateway } from "./gateway.mjs";

const EXT = /^[a-z][a-z0-9-]{1,30}$/;
const SHARED_DAGS = new Set(["fyso-bots-plan", "fyso-bots-apply"]);
const POLL_MS = 1000;
const FINISHED = new Set(["succeeded", "failed", "aborted", "canceled", "cancelled", "partially_succeeded", "rejected"]);
const enc = encodeURIComponent;

/**
 * Whether an extension's view may reach `path` with `method` (a gateway path, query included).
 * `owned`: the extension's workflow names from the project's inventory (`ownedWorkflows`).
 */
export function permitted(ext, method, path, owned = new Set()) {
  if (!EXT.test(ext) || typeof path !== "string" || !/^\/[A-Za-z0-9_\-./?=&%,:+@]*$/.test(path) || path.includes("..")) return false;
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return false;
  const bare = path.split("?")[0];
  if (bare === `/api/ext/${ext}` || bare.startsWith(`/api/ext/${ext}/`)) return true;
  if (method === "GET" && ["/api/panel-access", "/api/omb/bots", "/config/project.json"].includes(bare)) return true;
  const dagu = /^\/api\/dagu\/(?:dags|dag-runs)\/([^/]+)(?:\/|$)/.exec(bare);
  return Boolean(dagu && permittedDag(ext, decodeURIComponent(dagu[1]), owned));
}

/** Whether `dag` is one of the extension's own workflows (exact match) or a shared framework one. */
export function permittedDag(ext, dag, owned = new Set()) {
  return EXT.test(ext) && typeof dag === "string" && (owned.has(dag) && dag.startsWith(`ext-${ext}-`) || SHARED_DAGS.has(dag));
}

/** The extension's workflow names as the project's inventory lists them (cwd: the project folder); none when it cannot be read. */
export function ownedWorkflows(root, ext) {
  try {
    const { workflows } = createRequire(join(root, "framework", "scripts", "extensions.cjs"))("./extensions.cjs");
    const cwd = process.cwd();
    process.chdir(root); // extensions.cjs resolves the project's files from the working directory.
    try {
      return new Set(workflows(ext).map((file) => file.split("/").pop().replace(/\.yaml$/, "")));
    } finally {
      process.chdir(cwd);
    }
  } catch {
    return new Set();
  }
}

/** The panel's access answer as the shell reads it: 204 unmanaged, 200 a capability list, anything else a denial. */
export function accessFrom(answer) {
  if (answer.status === 204) return { state: "unmanaged" };
  if (answer.status === 200) {
    try {
      const data = JSON.parse(answer.body);
      if (Array.isArray(data?.capabilities)) {
        return { state: "signed-in", capabilities: data.capabilities.filter((item) => typeof item === "string"),
          admin: data.admin === true, departments: data.departments ?? [], policy: data.policy ?? null };
      }
    } catch {}
  }
  return { state: answer.status === 401 ? "signed-out" : answer.status === 0 ? "unreachable" : "no-access" };
}

function parseBody(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

function readPrivate(env, file) {
  const base = join(env.FYSO_HERDR_HOME, "data", "fyso", "tmp") + "/";
  const path = resolve(file);
  if (!path.startsWith(base)) throw new Error("body file");
  try { return readFileSync(path, "utf8"); } finally { try { unlinkSync(path); } catch {} }
}

export async function perform(env, [ext, op, ...args], { root = process.cwd(), client: given } = {}) {
  if (!EXT.test(ext ?? "")) throw new Error("extension");
  const owned = ownedWorkflows(root, ext);
  const client = given ?? gateway({ home: env.FYSO_HERDR_HOME, id: env.FYSO_HERDR_ENV, panel: env.FYSO_HERDR_PANEL });
  const call = async (method, path, options) => {
    if (!permitted(ext, method, path, owned)) throw new Error("path");
    return client.request(method, path, options);
  };
  if (op === "access") return accessFrom(await client.request("GET", "/api/panel-access", { timeout: 8 }));
  if (op === "api") {
    const [method, path, file] = args;
    const answer = await call(String(method).toUpperCase(), path, {
      timeout: 25, ...(file ? { body: readPrivate(env, file) } : {}),
    });
    const parsed = parseBody(answer.body);
    return { status: answer.status, json: parsed, text: parsed === undefined ? answer.body.slice(0, 200000) : undefined };
  }
  if (op === "run") {
    const [dag, key, file, timeout] = args;
    if (!permittedDag(ext, dag, owned)) throw new Error("workflow");
    const params = file ? readPrivate(env, file) : undefined;
    const limit = Math.max(5, Math.min(600, Number(timeout) || 120)) * 1000;
    const json = async (method, path, options) => {
      const answer = await call(method, `/api/dagu${path}`, { timeout: 15, ...options });
      if (answer.status < 200 || answer.status >= 300) throw Object.assign(new Error("dagu"), { status: answer.status });
      return answer.body ? JSON.parse(answer.body) : {};
    };
    let id;
    try {
      // D80: a workflow that may overlap starts at once; one that must not waits in Dagu's queue.
      const spec = await json("GET", `/dags/${enc(dag)}`).catch(() => ({}));
      const how = (spec.dag?.maxActiveRuns ?? 1) !== 1 ? "start" : "enqueue";
      ({ dagRunId: id } = await json("POST", `/dags/${enc(dag)}/${how}`, {
        body: params === undefined ? {} : { params },
      }));
    } catch (error) {
      return { status: error.status === 401 || error.status === 403 ? "denied" : "unavailable" };
    }
    const started = Date.now();
    for (;;) {
      let detail;
      try { ({ dagRunDetails: detail } = await json("GET", `/dag-runs/${enc(dag)}/${enc(id)}`)); } catch {}
      const label = String(detail?.statusLabel ?? "").toLowerCase();
      if (FINISHED.has(label)) {
        if (label !== "succeeded" && label !== "partially_succeeded") {
          const failed = (detail.nodes ?? []).find((node) => node.error);
          return { status: "failed", id, error: String(failed?.error || detail.error || "").slice(0, 500) };
        }
        const { outputs } = await json("GET", `/dag-runs/${enc(dag)}/${enc(id)}/outputs`).catch(() => ({}));
        let output = outputs?.[key] ?? outputs?.[String(key).toLowerCase()];
        if (typeof output === "string") { try { output = JSON.parse(output); } catch {} }
        return { status: "succeeded", id, output: output ?? null };
      }
      if (Date.now() - started > limit) return { status: "timeout", id };
      await new Promise((resolveWait) => setTimeout(resolveWait, POLL_MS));
    }
  }
  throw new Error("operation");
}

// Only when run as a program (the tests import `permitted` and `accessFrom`).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(await perform(process.env, process.argv.slice(2))));
  } catch {
    process.exitCode = 1;
  }
}
