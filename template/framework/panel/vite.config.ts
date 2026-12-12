import { defineConfig, type Plugin, type ProxyOptions } from "vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";

const DEFAULT_PORT = 5173;
// Installed extensions and their compiled SDK, styles and chunks must come from the same build.
const API_ROUTES = ["/api", "/config", "/extensions", "/assets", "/.well-known", "/mcp", "/fyso-brand"];

/** Accept only this project's panel hostname on loopback. */
export function parsePanelTarget(value: string | undefined): URL | undefined {
  if (!value) return undefined;
  let target: URL;
  try {
    target = new URL(value);
  } catch {
    throw new Error("FYSO_PANEL_URL must be an absolute loopback URL, e.g. http://panel.localhost:10400");
  }
  const hostname = target.hostname.toLowerCase();
  if (target.protocol !== "http:" || !hostname.startsWith("panel.") || !hostname.endsWith(".localhost") || !target.port || target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
    throw new Error("FYSO_PANEL_URL must use http://panel.<project>.localhost:<port> with no credentials or URL path/query/fragment");
  }
  return target;
}

export function parseDevPort(value: string | undefined): number {
  if (value === undefined || value === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be an integer between 1 and 65535");
  return port;
}

/** Rewrite only gateway redirects back to this panel, never external IdP URLs. */
export function rewriteGatewayLocation(location: string, panel: URL, port = DEFAULT_PORT): string {
  let redirect: URL;
  try {
    redirect = new URL(location, panel);
  } catch {
    return location;
  }
  const origin = `http://${panel.hostname}:${port}`;
  const panelReturn = redirect.origin === panel.origin;
  const auth = new URL(panel);
  auth.hostname = `auth.${panel.hostname.slice("panel.".length)}`;
  if (!panelReturn && redirect.origin !== auth.origin) return location;

  // Keep auth on the gateway and send only its final panel return to Vite.
  for (const key of ["redirect", "redirect_uri", "return", "return_to", "next", "callback"]) {
    const value = redirect.searchParams.get(key);
    if (!value) continue;
    try {
      const nested = new URL(value, panel);
      if (nested.origin === panel.origin) {
        redirect.searchParams.set(key, `${origin}${nested.pathname}${nested.search}${nested.hash}`);
      }
    } catch {
      // Preserve opaque provider parameters.
    }
  }
  return panelReturn ? `${origin}${redirect.pathname}${redirect.search}${redirect.hash}` : redirect.href;
}

export function isBackendRoute(pathname: string): boolean {
  return API_ROUTES.some(route => pathname === route || pathname.startsWith(`${route}/`));
}

export function backendRouteProxyPattern(route: string): string {
  const escapedRoute = route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `^${escapedRoute}(?:/|$)`;
}

export type GatewaySessionResult = { status: number; authenticated?: boolean };
type DevGateCopy = {
  localOnlyTitle: string;
  localOnlyMessage: string;
  signInTitle: string;
  signInMessage: string;
  gatewayLink: string;
  forbiddenTitle: string;
  forbiddenMessage: string;
  unavailableTitle: string;
  unavailableMessage: string;
};
type MiddlewareNext = (error?: Error) => void;

const devGateCopies = {
  es: (JSON.parse(readFileSync(new URL("./src/locales/es.json", import.meta.url), "utf8")) as { devGate: DevGateCopy }).devGate,
  en: (JSON.parse(readFileSync(new URL("./src/locales/en.json", import.meta.url), "utf8")) as { devGate: DevGateCopy }).devGate,
};

function devGateCopy(acceptLanguage: string | string[] | undefined): { lang: "es" | "en"; copy: DevGateCopy } {
  const header = Array.isArray(acceptLanguage) ? acceptLanguage.join(",") : acceptLanguage || "";
  const preferred = header.split(",").map((part, index) => {
    const [tag, quality] = part.trim().split(";");
    const q = quality?.trim().match(/^q=(0(?:\.\d+)?|1(?:\.0+)?)$/)?.[1];
    return { locale: tag?.trim().toLowerCase().split("-")[0], quality: q === undefined ? 1 : Number(q), index };
  }).sort((a, b) => b.quality - a.quality || a.index - b.index)
    .find(entry => entry.locale === "es" || entry.locale === "en")?.locale;
  const lang = preferred === "en" ? "en" : "es";
  return { lang, copy: devGateCopies[lang] };
}

export function checkGatewaySession(panel: URL, cookie: string | undefined, timeoutMs = 1500): Promise<GatewaySessionResult> {
  return new Promise(resolve => {
    let settled = false;
    const finish = (result: GatewaySessionResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const request = httpRequest({
      hostname: "127.0.0.1",
      port: Number(panel.port),
      method: "GET",
      path: "/api/session",
      headers: { host: panel.host, accept: "application/json", ...(cookie ? { cookie } : {}) },
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        finish({ status: response.statusCode || 502 });
        return;
      }
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        body += chunk;
        if (body.length > 65536) {
          finish({ status: 502 });
          request.destroy();
        }
      });
      response.on("end", () => {
        try {
          const result = JSON.parse(body) as { auth?: { authenticated?: unknown } };
          finish({ status: 200, authenticated: result.auth?.authenticated === true });
        } catch {
          finish({ status: 502 });
        }
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy());
    request.on("error", () => finish({ status: 0 }));
    request.end();
  });
}

function isLoopbackAddress(address: string | undefined): boolean {
  const normalized = address?.toLowerCase().replace(/^::ffff:/, "");
  return normalized === "127.0.0.1" || normalized === "::1";
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}

function sendDevGatePage(response: ServerResponse, status: number, lang: "es" | "en", title: string, message: string, gatewayUrl?: string, gatewayLink?: string): void {
  response.statusCode = status;
  response.setHeader("Content-Type", "text/html; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Security-Policy", "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; style-src 'unsafe-inline'");
  const link = gatewayUrl && gatewayLink ? `<p><a href="${escapeHtml(gatewayUrl)}">${escapeHtml(gatewayLink)}</a></p>` : "";
  response.end(`<!doctype html><html lang="${lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${link}</main></html>`);
}

export function createDevSessionGate(
  panel: URL,
  port: number,
  checkSession: (cookie: string | undefined) => Promise<GatewaySessionResult> = cookie => checkGatewaySession(panel, cookie),
): (request: IncomingMessage, response: ServerResponse, next: MiddlewareNext) => void {
  const expectedHost = `${panel.hostname}:${port}`.toLowerCase();
  const devOrigin = `http://${expectedHost}`;
  const gatewayUrl = `${panel.origin}/`;
  return (request, response, next) => {
    const { lang, copy } = devGateCopy(request.headers["accept-language"]);
    const accept = request.headers.accept;
    const acceptsHtml = (Array.isArray(accept) ? accept.join(",") : accept || "").toLowerCase().includes("text/html");
    let pathname: string;
    try {
      pathname = new URL(request.url || "/", devOrigin).pathname;
    } catch {
      return next();
    }
    if (request.method !== "GET" || !acceptsHtml || (pathname !== "/" && pathname !== "/index.html")) return next();

    if (!isLoopbackAddress(request.socket.remoteAddress) || request.headers.host?.toLowerCase() !== expectedHost) {
      sendDevGatePage(response, 403, lang, copy.localOnlyTitle, copy.localOnlyMessage);
      return;
    }

    void checkSession(request.headers.cookie).then(result => {
      if (result.status === 200 && result.authenticated === true) return next();
      if (result.status === 401 || (result.status === 200 && result.authenticated !== true)) {
        sendDevGatePage(response, 401, lang, copy.signInTitle, copy.signInMessage, gatewayUrl, copy.gatewayLink);
        return;
      }
      if (result.status === 403) {
        sendDevGatePage(response, 403, lang, copy.forbiddenTitle, copy.forbiddenMessage, gatewayUrl, copy.gatewayLink);
        return;
      }
      sendDevGatePage(response, 503, lang, copy.unavailableTitle, copy.unavailableMessage);
    }).catch(() => {
      sendDevGatePage(response, 503, lang, copy.unavailableTitle, copy.unavailableMessage);
    });
  };
}

function devHtmlSessionGate(panel: URL, port: number): Plugin {
  return {
    name: "fyso-panel-dev-session-gate",
    enforce: "pre",
    configureServer(server) {
      server.middlewares.use(createDevSessionGate(panel, port));
    },
  };
}

function backendOriginGuard(panel: URL, port: number): Plugin {
  const expectedOrigin = `http://${panel.hostname}:${port}`;
  const expectedHost = `${panel.hostname}:${port}`;
  return {
    name: "fyso-panel-dev-origin-guard",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const incoming = request as unknown as { url?: string; headers: Record<string, string | string[] | undefined>; method?: string };
        const pathname = new URL(incoming.url || "/", expectedOrigin).pathname;
        if (!isBackendRoute(pathname)) return next();
        if (incoming.headers.host !== expectedHost) {
          response.writeHead(403).end("Forbidden");
          return;
        }
        const origin = incoming.headers.origin;
        const write = !["GET", "HEAD", "OPTIONS"].includes((incoming.method || "GET").toUpperCase());
        if ((origin && origin !== expectedOrigin) || (write && origin !== expectedOrigin)) {
          response.writeHead(403).end("Forbidden");
          return;
        }
        next();
      });
    },
  };
}

function panelProxy(panel: URL, port: number): ProxyOptions {
  const upstream = `http://127.0.0.1:${panel.port}`;
  const expectedOrigin = `http://${panel.hostname}:${port}`;
  return {
    target: upstream,
    changeOrigin: true,
    configure(proxy) {
      const events = proxy as unknown as {
        on(event: "proxyReq", listener: (proxyRequest: { setHeader(name: string, value: string): void }, request: { headers: Record<string, string | string[] | undefined> }) => void): void;
        on(event: "proxyRes", listener: (response: { headers: Record<string, string | string[] | undefined> }) => void): void;
      };
      events.on("proxyReq", (proxyRequest, request) => {
        // Present the gateway's expected virtual host. Browser Origin is only
        // translated after the dev middleware has matched the exact Vite origin.
        proxyRequest.setHeader("host", panel.host);
        if (request.headers.origin === expectedOrigin) proxyRequest.setHeader("origin", panel.origin);
      });
      events.on("proxyRes", response => {
        const location = response.headers.location;
        if (typeof location === "string") response.headers.location = rewriteGatewayLocation(location, panel, port);
        else if (Array.isArray(location)) response.headers.location = location.map(item => rewriteGatewayLocation(item, panel, port));
      });
    },
  };
}

export default defineConfig(({ command }) => {
  const environment = (globalThis as typeof globalThis & { process?: { env?: Record<string, string | undefined> } }).process?.env;
  const panel = command === "serve" ? parsePanelTarget(environment?.FYSO_PANEL_URL) : undefined;
  const port = command === "serve" ? parseDevPort(environment?.PORT) : DEFAULT_PORT;
  const proxy: Record<string, ProxyOptions> = {};
  if (panel) for (const route of API_ROUTES) proxy[backendRouteProxyPattern(route)] = panelProxy(panel, port);

  return {
    // Served by Caddy at the root of panel.<host>, with hash routing (no SPA fallback needed).
    // `dist/` is committed so generated projects need no Node build step.
    base: "./",
    plugins: [...(panel ? [devHtmlSessionGate(panel, port), backendOriginGuard(panel, port)] : []), react()],
    server: {
      // Bind only loopback; use the gateway's panel hostname in the browser so its
      // auth cookies are naturally shared across the gateway and Vite ports.
      host: "127.0.0.1",
      port,
      strictPort: true,
      allowedHosts: [panel?.hostname || "127.0.0.1"],
      proxy,
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      assetsInlineLimit: 0,
      cssCodeSplit: false,
      chunkSizeWarningLimit: 500,
      // No content hash: `dist/` is committed, so each build overwrites the same
      // files instead of adding/removing them. Caddy serves them with no-cache.
      rollupOptions: {
        preserveEntrySignatures: "strict",
        input: { index: new URL("./index.html", import.meta.url).pathname, "extension-sdk": new URL("./src/extension-sdk.tsx", import.meta.url).pathname },
        output: {
          entryFileNames: "assets/[name].js",
          chunkFileNames: "assets/[name].js",
          assetFileNames: asset => asset.names.some(name => name.endsWith(".css")) ? "assets/panel.css" : "assets/[name][extname]",
        },
      },
    },
  };
});
