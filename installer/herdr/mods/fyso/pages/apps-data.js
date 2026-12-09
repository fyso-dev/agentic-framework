// Pure logic of the Apps screen (panel screens/Apps.tsx "Open" tab, store.tsx health probe,
// docs/panel-contract.md). No Herdr imports: tests/herdr-pages-connectors.test.cjs loads it.

const GROUPS = ["framework", "project", "extension"];

/** The panel's `localized`: the language entry of a `_i18n` map, else the base text. */
export function localized(lang, base, map) {
  const text = map && typeof map === "object" ? map[lang] : null;
  return typeof text === "string" && text ? text : String(base ?? "");
}

/** `GET /config/apps.json` reduced to what the tiles draw; anything else is dropped. */
export function parseApps(json) {
  if (!Array.isArray(json)) return null;
  return json.filter((a) => a && typeof a.id === "string" && a.id && typeof a.url === "string" && GROUPS.includes(a.group)).map((a) => ({
    id: a.id, name: String(a.name ?? a.id), name_i18n: a.name_i18n, description: String(a.description ?? ""), description_i18n: a.description_i18n,
    icon: typeof a.icon === "string" ? a.icon : "", url: a.url, group: a.group, enabled: a.enabled !== false,
    accessNote: typeof a.accessNote === "string" ? a.accessNote : undefined, accessNote_i18n: a.accessNote_i18n, embed: a.embed === true,
  }));
}

/** Tiles of one group, in file order. */
export const inGroup = (apps, group) => (apps ?? []).filter((a) => a.group === group);

/** The host name of an http(s) URL, lower case; "" when it is not one. */
export function hostOf(url) {
  return /^https?:\/\/([^/:?#]+)/i.exec(String(url ?? ""))?.[1]?.toLowerCase() ?? "";
}

/**
 * What the mod can probe through the gateway with the person's session. The panel probes every
 * enabled app's URL from the browser; a mod can only reach the gateway paths the helper allows
 * (`/api/*`, `/config/*`), so the framework apps are probed through the panel's own routes to
 * them and every other app stays "unknown" (its Abrir button still opens it).
 */
export function probeFor(app) {
  if (!app?.enabled) return null;
  const label = hostOf(app.url).split(".")[0];
  if (app.id === "dagu" || label === "dagu") return { path: "/api/dagu/dags?perPage=1" };
  if (app.id === "omb" || label === "omb") return { path: "/api/omb/bots?messages=0" };
  return null;
}

/** Health from a gateway status: any answer means the gateway reached it; a gateway error means down. */
export function healthOf(status) {
  if (!Number.isInteger(status) || status === 0) return "down";
  return [502, 503, 504].includes(status) ? "down" : "ok";
}

/** Health values the tile shows: off apps never probe. */
export function tileHealth(app, health) {
  if (!app.enabled) return "off";
  return health?.[app.id] ?? "unknown";
}

/** The icon file of the mod for an app's `icon` name (panel names mapped to Lucide ones). */
export function appGlyph(name) {
  return { workflow: "workflow", chat: "message", bot: "bot", checklist: "circle-check", users: "bot", terminal: "terminal", server: "server",
    activity: "activity", chart: "bar-chart", save: "save", file: "file-text", home: "home" }[name] ?? null;
}

export const TEMPLATE_COMMAND = "cp -r framework/apps/_template project/apps/mi-app";
