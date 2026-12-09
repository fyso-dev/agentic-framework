// Dagu through the gateway, for the native screens: the same requests the panel's http backend
// makes (template/framework/panel/src/api/http.ts), over a caller-supplied `request(method, path, body)`
// that answers `{status, json}` (project.js `api`). No Herdr import, so it is unit-testable.
const enc = encodeURIComponent;
const DAGU = "/api/dagu";

/** Dagu uses "-" or "" for times that are not set. */
const time = (value) => (value && value !== "-" ? value : undefined);

export function toRun(details, fallbackId = "") {
  const failed = (details?.nodes ?? []).find((node) => node.error);
  return {
    id: details?.dagRunId ?? fallbackId,
    status: details?.statusLabel ?? "not_started",
    startedAt: time(details?.startedAt),
    finishedAt: time(details?.finishedAt),
    error: failed?.error || details?.error || undefined,
    steps: (details?.nodes ?? []).map((node) => ({ name: node.step?.name, status: node.statusLabel, error: node.error || undefined,
      startedAt: time(node.startedAt), finishedAt: time(node.finishedAt), command: node.step?.command })).filter((step) => step.name),
  };
}

/** `dagClient(request)`: start, read, outputs, step log, stop, list. Every call rejects on a non-2xx answer. */
export function dagClient(request) {
  const call = async (method, path, body) => {
    const answer = await request(method, DAGU + path, body);
    if (answer.status < 200 || answer.status >= 300) throw Object.assign(new Error("dagu"), { status: answer.status });
    return answer.json ?? {};
  };
  const overlap = new Map();
  return {
    /** Runs a workflow with named parameters; waits at most 3 s in Dagu's queue (D80). Resolves the run id. */
    async start(name, params) {
      if (!overlap.has(name)) {
        overlap.set(name, call("GET", `/dags/${enc(name)}`).then((r) => (r.dag?.maxActiveRuns ?? 1) !== 1).catch(() => false));
      }
      const how = (await overlap.get(name)) ? "start" : "enqueue";
      const result = await call("POST", `/dags/${enc(name)}/${how}`, params ? { params: JSON.stringify(params) } : {});
      if (!result.dagRunId) throw new Error("run id");
      return result.dagRunId;
    },
    async run(name, id) {
      const { dagRunDetails } = await call("GET", `/dag-runs/${enc(name)}/${enc(id)}`);
      return toRun(dagRunDetails, id);
    },
    async last(name) {
      try {
        const response = await call("GET", `/dags/${enc(name)}/dag-runs?limit=1`);
        const first = (response.dagRuns ?? response.items ?? [])[0];
        return first ? toRun(first) : null;
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
    },
    async runs(name, limit = 10) {
      const response = await call("GET", `/dags/${enc(name)}/dag-runs?limit=${limit}`);
      return (response.dagRuns ?? response.items ?? []).map((item) => toRun(item));
    },
    async outputs(name, id) {
      return (await call("GET", `/dag-runs/${enc(name)}/${enc(id)}/outputs`)).outputs ?? {};
    },
    async stepLog(name, id, step, tail = 200) {
      return (await call("GET", `/dag-runs/${enc(name)}/${enc(id)}/steps/${enc(step)}/log?tail=${tail}`)).content ?? "";
    },
    async stop(name, id) {
      await call("POST", `/dag-runs/${enc(name)}/${enc(id)}/stop`);
    },
    /** Dagu's definitions with their schedule and parameters, for the Flujos list. */
    async list() {
      const response = await call("GET", "/dags?perPage=200");
      return response.dags ?? [];
    },
    async spec(name) {
      return call("GET", `/dags/${enc(name)}`);
    },
  };
}

/** Terminal run statuses of Dagu's `statusLabel`. */
export function finished(status) {
  return ["succeeded", "failed", "aborted", "canceled", "cancelled", "partially_succeeded", "rejected"].includes(String(status).toLowerCase());
}
