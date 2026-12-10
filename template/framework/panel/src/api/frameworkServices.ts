// Framework processes an update left running older code (Dagu, OMB…), read and restarted
// through the project's private setup adapter: outside Dagu, which may be one of them.
export type PendingServices = { processes: string[] };
export class ServicesError extends Error {
  constructor(public code: string) { super(code); }
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, { method: "POST", credentials: "same-origin", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (response.status === 401) window.dispatchEvent(new Event("fyso-session-expired"));
  // Only the adapter's own error code is read; arbitrary bodies are never displayed.
  if (!response.ok) {
    let code = "failed";
    try { const data = (await response.json()) as { error?: unknown }; if (typeof data.error === "string" && /^[a-zA-Z]{1,32}$/.test(data.error)) code = data.error; } catch { /* keep the generic code */ }
    throw new ServicesError(code);
  }
  return response.json() as Promise<T>;
}

export async function pendingServices(mock: string | null): Promise<PendingServices> {
  if (mock) return { processes: [] };
  const data = await post<PendingServices>("/api/framework/services", {});
  return { processes: Array.isArray(data.processes) ? data.processes.filter((p) => typeof p === "string") : [] };
}

export async function restartServices(mock: string | null, processes: string[]): Promise<void> {
  if (mock) return;
  await post("/api/framework/restart", { processes });
}
