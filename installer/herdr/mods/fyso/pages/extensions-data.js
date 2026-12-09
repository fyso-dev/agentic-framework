// Extensions: pure logic for the Extensiones list, the detail and the extension entries of the
// sidebar (no Herdr imports, so tests/herdr-mod.test.cjs loads it). Shapes follow the panel's
// `/config/extensions.json` (template/framework/panel/src/api/types.ts) and the output of the
// `fyso-ext-catalog` workflow (docs/extensions-contract.md §8, §9).

export const DAGS = { catalog: "fyso-ext-catalog", install: "fyso-ext-install", remove: "fyso-ext-remove", update: "fyso-update" };

const list = (value) => (Array.isArray(value) ? value : []);
const text = (value) => (typeof value === "string" ? value : "");

/** `{es, en}` map or a plain string, in `lang`, then es, en, any (the panel's `localized`). */
export function localized(lang, plain, map) {
  if (map && typeof map === "object") return map[lang] ?? map.es ?? map.en ?? Object.values(map)[0] ?? text(plain);
  return text(plain);
}

function parsePage(page) {
  if (!page || typeof page.id !== "string") return null;
  return {
    id: page.id, name: text(page.name) || page.id, name_i18n: page.name_i18n, url: text(page.url), icon: text(page.icon) || "apps",
    badge: page.badge?.dagu_runs && Array.isArray(page.badge.dagu_runs.labels) ? page.badge : null,
    visible: page.visible && typeof page.visible.url === "string" && typeof page.visible.field === "string" ? page.visible : null,
    herdr: typeof page.herdr === "string" ? page.herdr : null,
  };
}

/** The installed extensions from `/config/extensions.json`; anything malformed is dropped. */
export function parseExtensions(data) {
  return list(data).filter((ext) => ext && /^[a-z][a-z0-9-]{1,30}$/.test(ext.id ?? "")).map((ext) => ({
    id: ext.id, src: text(ext.src), version: typeof ext.version === "string" ? ext.version : null,
    apps: list(ext.apps), mcpServers: list(ext.mcpServers), workflows: list(ext.workflows), skills: list(ext.skills), teams: list(ext.teams),
    pages: list(ext.pages).map(parsePage).filter(Boolean),
    secrets: list(ext.secrets).filter((s) => s && typeof s.name === "string").map((s) => ({
      name: s.name, description: s.description, description_i18n: s.description_i18n, url: typeof s.url === "string" ? s.url : null,
      required: s.required === true, set: s.set === true,
    })),
    setup: ext.setup ?? null,
  }));
}

/** `v1.2.0` -> [1,2,0]; null for refs that are not versions (same rule as marketplace.cjs). */
function versionOf(ref) {
  const m = /^v?(\d+(?:\.\d+)*)(?:-|$)/.exec(ref ?? "");
  return m ? m[1].split(".").map(Number) : null;
}

export function newer(latest, current) {
  const a = versionOf(latest), b = versionOf(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

/** The `catalog` output of fyso-ext-catalog, entries merged with what is installed now (always current). */
export function mergeCatalog(output, installed) {
  if (!output || !Array.isArray(output.extensions)) return null;
  const local = new Map(installed.map((ext) => [ext.id, ext.version]));
  return {
    collectedAt: output.collectedAt ?? null,
    catalogs: list(output.catalogs).map((c) => ({ source: text(c.source), name: text(c.name), error: c.error, errorCode: c.errorCode })),
    entries: output.extensions.filter((e) => e && typeof e.id === "string").map((e) => {
      const version = local.get(e.id) ?? null;
      const installedNow = local.has(e.id);
      return { ...e, tags: list(e.tags), installed: installedNow, version, update: installedNow && newer(e.latest, version) };
    }),
  };
}

export function matches(entry, query) {
  const q = String(query ?? "").trim().toLowerCase();
  if (!q) return true;
  return [entry.id, entry.name, entry.description, ...entry.tags].some((v) => String(v ?? "").toLowerCase().includes(q));
}

/** What an extension has, for the chips of its card: [{key, count}] in the panel's order, zero counts left out. */
export function capabilityChips(ext) {
  const pages = ext.pages.length;
  return [["pages", pages], ["workflows", ext.workflows.length], ["mcp", ext.mcpServers.length], ["skills", ext.skills.length], ["apps", ext.apps.length]]
    .filter(([, count]) => count > 0).map(([key, count]) => ({ key, count }));
}

export const missingSecrets = (ext) => ext.secrets.filter((s) => s.required && !s.set);

// ---- pages: sidebar entries, counters, visibility -----------------------------------------

const STATUS = { waiting: "7" };
export const BADGE_PAGE = 100, BADGE_PAGES = 5;

/** The Dagu query of a declared counter (the panel's `lib/extensionBadges.ts`). */
export function badgeQuery(badge, cursor) {
  const params = new URLSearchParams({ status: STATUS[badge.dagu_runs.status] ?? "7", labels: badge.dagu_runs.labels[0], limit: String(BADGE_PAGE) });
  if (cursor) params.set("cursor", cursor);
  return `/api/dagu/dag-runs?${params}`;
}

/** Counts the runs a page's counter names: all labels, `warn` when a counted run carries every warn label. */
export function countRuns(runs, badge) {
  const rest = badge.dagu_runs.labels.slice(1), warn = badge.warn_labels ?? [];
  let count = 0, flagged = false;
  for (const run of runs) {
    const labels = Array.isArray(run?.labels) ? run.labels : [];
    if (!rest.every((label) => labels.includes(label))) continue;
    count += 1;
    if (warn.length > 0 && warn.every((label) => labels.includes(label))) flagged = true;
  }
  return { count, warn: flagged };
}

/**
 * The entries of the sidebar's extension section: one per declared page the person may see.
 * `visibility` maps `<ext>/<page>` to the extension's own answer (true listed; undefined = not
 * answered yet or an error, which hides it, as the panel does); `badges` maps the same key to
 * {count, warn}. `can(capability)` is the person's access (fail closed).
 */
export function pageEntries(extensions, { visibility = {}, badges = {} } = {}, can = () => true) {
  const entries = [];
  for (const ext of extensions) {
    if (!can(`page:extension:${ext.id}`)) continue;
    for (const page of ext.pages) {
      const key = `${ext.id}/${page.id}`;
      if (page.visible && visibility[key] !== true) continue;
      entries.push({ key, ext: ext.id, page: page.id, name: page.name, name_i18n: page.name_i18n, icon: page.icon, url: page.url,
        herdr: page.herdr, attention: page.badge?.attention === true, counter: badges[key] ?? null });
    }
  }
  return entries;
}

/** The pages of the sidebar that need the person now: a counted page marked `attention`. */
export function attentionOf(entries) {
  return entries.filter((entry) => entry.attention && entry.counter?.count > 0)
    .map((entry) => ({ key: entry.key, name: entry.name, name_i18n: entry.name_i18n, count: entry.counter.count }));
}

/** `#/extensions/<ext>/<page>` on the panel: the browser hand-off for a page without a Herdr view. */
export function panelPageUrl(panelUrl, ext, page) {
  return `${String(panelUrl ?? "").replace(/\/+$/, "")}/#/extensions/${ext}/${page}`;
}

/** A repo source typed for `mise run ext:add`: `gh:org/repo`, an https git URL or an `org/repo` shorthand. */
export function validSource(value) {
  const v = String(value ?? "").trim();
  if (/^gh:[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/.test(v)) return v;
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/.test(v)) return `gh:${v}`;
  if (/^https:\/\/[^\s'"`$\\;|&<>]+$/.test(v)) return v;
  return null;
}

/** The framework update result line keys: `{from, to, commit, changed}`. */
export function updateLine(result) {
  if (!result || typeof result !== "object") return null;
  return result.changed ? { key: "done", from: result.from ?? "?", to: result.to ?? "?", commit: result.commit ?? "" } : { key: "current", to: result.to ?? "?" };
}
