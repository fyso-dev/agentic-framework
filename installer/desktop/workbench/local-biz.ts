import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { revokeGrantFile, PANEL_GRANT_FILE } from "../src/biz/extension.ts";
import { authorizeUrl, metadata, pkce, REDIRECT_URI, register, revoke, type Grant } from "../src/biz/oauth.ts";
import { parseBizUrl } from "../src/biz/origin.ts";
import type { BizTarget } from "../driver/biz-flow.ts";

function loopbackOrigin(value: string | undefined): string {
  if (!value || !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(value)) {
    throw new Error("Local Biz credentials must name HTTP loopback origins.");
  }
  return value;
}

async function request(url: string | URL, options: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...options, redirect: "manual", signal: AbortSignal.timeout(15_000) });
}

export async function loadLocalBiz(root: string): Promise<BizTarget & { checkRefusal(): Promise<void>; close(): Promise<void> }> {
  const credentials = await readFile(join(root, ".data", "local", "credentials.env"), "utf8").catch(() => {
    throw new Error("Missing .data/local/credentials.env under the Fyso Business root. Start the stack with npm run local:full:up.");
  });
  const env = Object.fromEntries(Array.from(credentials.matchAll(/^([A-Z0-9_]+)=([^\r\n]*)/gm), ([, key, value]) => [key!, value!]));
  const url = loopbackOrigin(env.BIZ_URL);
  const fakeFyso = loopbackOrigin(env.FAKE_FYSO_URL);
  // Match the full Compose healthcheck and the fake-fyso probe in infra/local/smoke.mjs.
  const [bizHealth, fakeHealth] = await Promise.all([
    request(`${url}/.well-known/oauth-authorization-server`).catch(() => null),
    request(`${fakeFyso}/health`).catch(() => null),
  ]);
  if (!bizHealth?.ok || !fakeHealth?.ok) {
    throw new Error("Local Biz or fake-fyso is down. Start the stack from the Fyso Business root with npm run local:full:up.");
  }
  const seed = await readFile(join(root, "infra", "local", "seed", "organizacion.json"), "utf8")
    .then((text) => JSON.parse(text) as {
      organizacion?: { slug?: string };
      personas?: Record<string, { email?: string; propietario?: boolean; adminPlataforma?: boolean }>;
    })
    .catch(() => null);
  const organization = seed?.organizacion?.slug;
  const admin = Object.values(seed?.personas ?? {}).find((person) => person.propietario && person.adminPlataforma);
  const email = env.PROPIETARIO_EMAIL;
  const password = env.PROPIETARIO_PASSWORD;
  if (!organization || organization !== env.BIZ_ORGANIZATION || !email || !password || admin?.email !== email) {
    throw new Error("The local Biz organization or admin credentials do not match the seed.");
  }

  // Login lazily: the launcher can preflight this module with GET requests only.
  let session: Promise<string> | undefined;
  async function login(email: string, password: string): Promise<string> {
    const reply = await request(`${url}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const cookies = reply.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
    if (!reply.ok || !cookies) throw new Error(`Local Biz seed login failed (HTTP ${reply.status}).`);
    return cookies;
  }

  function consent(auth: URL, cookie: string): Promise<Response> {
    return request(`${url}/api/oauth/authorize`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: url, "Content-Type": "application/json" },
      body: JSON.stringify({ accion: "aprobar", peticion: auth.search }),
    });
  }

  async function authorize(raw: string): Promise<{ status: number; location: string }> {
    const auth = new URL(raw);
    if (auth.origin !== url || auth.pathname !== "/oauth/authorize") throw new Error("Unexpected local Biz authorization endpoint.");
    const headers = { Cookie: await (session ??= login(email!, password!)) };
    const page = await request(auth, { headers });
    let status = page.status;
    let location: string | null | undefined;
    if (page.status === 307) {
      const approval = new URL(page.headers.get("location") ?? "/", url);
      if (approval.origin !== url || approval.pathname !== "/api/oauth/authorize/local") {
        throw new Error("Unexpected local Biz approval endpoint.");
      }
      const redirect = await request(approval, { headers });
      status = redirect.status;
      if (status === 302) location = redirect.headers.get("location");
    } else if (page.ok) {
      // MCP and the panel's non-loopback callback can require the consent POST.
      const approval = await consent(auth, headers.Cookie);
      status = approval.status;
      if (approval.ok) location = ((await approval.json()) as { redirectTo?: string }).redirectTo;
    }
    if (!location) throw new Error(`Local Biz authorization failed (HTTP ${status}).`);
    const expected = new URL(auth.searchParams.get("redirect_uri") ?? "");
    const back = new URL(location);
    if (back.origin !== expected.origin || back.pathname !== expected.pathname) {
      throw new Error("Local Biz returned an unexpected OAuth callback.");
    }
    return { status: 302, location };
  }

  return {
    url, organization, authorize,
    async land(raw) {
      let authorization = raw;
      // Desktop can chain its project grant and its panel grant in one browser visit.
      for (let i = 0; i < 2; i++) {
        const { location } = await authorize(authorization);
        const callback = await request(location);
        if (callback.status !== 302) return callback.status;
        authorization = new URL(callback.headers.get("location") ?? "", url).href;
      }
      throw new Error("Unexpected redirect after local Biz desktop sign-in.");
    },
    evidence: () => ({}),
    verify: () => {},
    async checkRefusal() {
      const person = Object.values(seed?.personas ?? {}).find((p) => p.email === env.SINACCESO_EMAIL);
      const refusedPassword = env.SINACCESO_PASSWORD;
      if (!person?.email || !refusedPassword) throw new Error("Missing sinacceso persona in the local Biz seed.");
      const origin = parseBizUrl(url)!;
      const meta = await metadata(origin);
      const client = await register(meta, "Fyso Workbench access check");
      const auth = new URL(authorizeUrl(meta, client, REDIRECT_URI, randomUUID(), pkce().challenge));
      const response = await consent(auth, await login(person.email, refusedPassword));
      const body = await response.json().catch(() => null) as { error?: string; redirectTo?: string } | null;
      if (response.status !== 403 || body?.error !== "sin_departamentos" || body.redirectTo) {
        throw new Error(`Local Biz did not refuse the sinacceso persona as expected (HTTP ${response.status}).`);
      }
    },
    async release(folder) {
      const origin = parseBizUrl(url);
      if (!origin) return;
      const meta = await metadata(origin);
      await Promise.all([
        revokeGrantFile(folder, origin, (grant) => revoke(meta, grant)),
        readFile(join(folder, PANEL_GRANT_FILE), "utf8").then((text) => {
          const grant = JSON.parse(text) as Grant;
          return grant.origin === origin && typeof grant.clientId === "string" && typeof grant.accessToken === "string"
            ? revoke(meta, grant)
            : false;
        }).catch(() => false),
      ]);
    },
    close: async () => {},
  };
}
