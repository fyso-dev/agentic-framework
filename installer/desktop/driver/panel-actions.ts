// The panel's actions as the panel itself sends them (template/framework/panel/src/api/http.ts):
// signed in through the project's web login, a Dagu workflow started at /api/dagu/dags/<dag>/start
// or /enqueue through the gateway (start only when the workflow may overlap, D80), then its run and
// outputs read back the same way. Used by driver/live-biz.ts on Linux and Windows.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { readProjectInfo } from "../src/environments/project.ts";
import { answers } from "../src/registry/legacy.ts";
import type { Environment } from "../src/registry/model.ts";
import { http, sleep } from "./helpers.ts";

export type PanelSession = { readonly port: number; readonly host: string; readonly origin: string; cookie: string };

/** Sign in with the project's local web login, as the browser does before the panel loads. */
export async function panelSession(environment: Environment, password: string): Promise<PanelSession> {
  const info = await readProjectInfo(environment);
  const panel = new URL(info.panelUrl);
  const domain = panel.hostname.replace(/^panel\./, "");
  const user = answers(await readFile(join(environment.folder, ".copier-answers.yml"), "utf8")).get("admin_user") || "admin";
  const login = await http(environment.port, `auth.${domain}`, "/api/user/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: user, password }),
  });
  if (login.status !== 200) throw new Error(`the web login answered ${login.status}`);
  const cookie = ([] as string[]).concat(login.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]!).filter((c) => !/=$/.test(c)).join("; ");
  return { port: environment.port, host: panel.hostname, origin: `${panel.protocol}//${panel.host}`, cookie };
}

async function api(session: PanelSession, path: string, init: { method?: string; body?: string } = {}): Promise<{ status: number; json: unknown; body: string }> {
  const headers: Record<string, string> = { Accept: "application/json", Cookie: session.cookie, "Sec-Fetch-Site": "same-origin", "User-Agent": "Mozilla/5.0 Chrome/130.0.0.0" };
  if (init.method === "POST") Object.assign(headers, { Origin: session.origin, "Content-Type": "application/json" });
  // An extension change ends by restarting the gateway; the panel waits that out, and so does this.
  let reply: Awaited<ReturnType<typeof http>>;
  for (let attempt = 0; ; attempt++) {
    try {
      reply = await http(session.port, session.host, `/api/dagu/${path}`, { ...init, headers });
      if (reply.status !== 502 || init.method === "POST" || attempt >= 30) break;
    } catch (error) {
      if (init.method === "POST" || attempt >= 30 || !/ECONNREFUSED|ECONNRESET|socket hang up/.test(String(error))) throw error;
    }
    await sleep(2000);
  }
  let json: unknown = null;
  try {
    json = JSON.parse(reply.body);
  } catch {
    // not JSON (an error page)
  }
  return { status: reply.status, json, body: reply.body };
}

export type WorkflowRun = {
  readonly dag: string;
  readonly how: "start" | "enqueue";
  readonly runId: string;
  readonly statusLabel: string;
  readonly seconds: number;
  readonly error: string | null;
  readonly outputs: Record<string, unknown>;
};

const FINAL = (label: string) => !["", "not_started", "queued", "running"].includes(label);

/** Run `dag` with `params` through the panel's path and wait for its end (Dagu's own final state). */
export async function runWorkflow(session: PanelSession, dag: string, params: Record<string, string> | null, timeoutMs: number): Promise<WorkflowRun> {
  const t0 = performance.now();
  const enc = encodeURIComponent;
  const detail = await api(session, `dags/${enc(dag)}`);
  if (detail.status !== 200) throw new Error(`the panel could not read workflow ${dag}: ${detail.status} ${detail.body.slice(0, 200)}`);
  const how = ((detail.json as { dag?: { maxActiveRuns?: number } }).dag?.maxActiveRuns ?? 1) !== 1 ? "start" : "enqueue";
  const started = await api(session, `dags/${enc(dag)}/${how}`, { method: "POST", body: JSON.stringify(params ? { params: JSON.stringify(params) } : {}) });
  const runId = (started.json as { dagRunId?: string } | null)?.dagRunId;
  if (!runId) throw new Error(`the panel could not ${how} ${dag}: ${started.status} ${started.body.slice(0, 200)}`);
  for (;;) {
    const run = await api(session, `dag-runs/${enc(dag)}/${enc(runId)}`);
    const details = (run.json as { dagRunDetails?: { statusLabel?: string; error?: string; nodes?: { error?: string }[] } } | null)?.dagRunDetails;
    const label = details?.statusLabel ?? "";
    if (FINAL(label)) {
      const outputs = ((await api(session, `dag-runs/${enc(dag)}/${enc(runId)}/outputs`)).json as { outputs?: Record<string, unknown> } | null)?.outputs ?? {};
      const error = details?.nodes?.find((n) => n.error)?.error || details?.error || null;
      return { dag, how, runId, statusLabel: label, seconds: Math.round((performance.now() - t0) / 1000), error, outputs };
    }
    if (performance.now() - t0 > timeoutMs) throw new Error(`${dag} run ${runId} still ${label || "unknown"} after ${Math.round(timeoutMs / 1000)} s`);
    await sleep(2000);
  }
}

/** What a run's steps printed (their .out files under Dagu's logs): for a step with no `output`. */
export async function runStdout(folder: string, dag: string, runId: string): Promise<string> {
  const logs = join(folder, ".data", "dagu", "logs", dag);
  const dir = (await readdir(logs).catch(() => [] as string[])).find((name) => name.endsWith(runId));
  if (!dir) return "";
  const files = (await readdir(join(logs, dir), { recursive: true })).filter((f) => f.endsWith(".out")).sort();
  return (await Promise.all(files.map((f) => readFile(join(logs, dir, f), "utf8")))).join("");
}

/** The last JSON object a step printed, or null. */
export function lastJson(text: string): Record<string, unknown> | null {
  const lines = String(text).trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    try {
      const value = JSON.parse(line) as unknown;
      if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
    } catch {
      // not JSON
    }
  }
  return null;
}
