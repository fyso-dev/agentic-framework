// Pure logic of the third-party skills screen (panel screens/Skills.tsx, docs/third-party-skills.md).
// No Herdr imports: tests/herdr-pages-connectors.test.cjs loads it with node.

export const short = (commit) => (commit ? String(commit).slice(0, 12) : "");

/** The license text a card shows: SPDX id, else title, else file name; null when none. */
export function licenseOf(item) {
  return item?.license || item?.licenseTitle || item?.licenseFile || null;
}

/** `GET /config/skills.json` reduced to the fields the cards draw; anything else is dropped. */
export function parseInstalled(json) {
  if (!Array.isArray(json)) return null;
  return json.filter((k) => k && typeof k.name === "string" && k.name).map((k) => ({
    name: k.name, description: typeof k.description === "string" ? k.description : "", src: typeof k.src === "string" ? k.src : "",
    commit: typeof k.commit === "string" ? k.commit : "", license: k.license ?? null, licenseFile: k.licenseFile ?? null, licenseTitle: k.licenseTitle ?? null,
    state: ["ready", "review", "scan", "modified"].includes(k.state) ? k.state : "review", bots: Array.isArray(k.bots) ? k.bots.filter((b) => typeof b === "string") : [],
  }));
}

/** Badge tone of an installed skill's state. */
export const skillTone = (state) => (state === "ready" ? "success" : state === "modified" ? "danger" : "warning");

/** Unique key of a search hit. */
export const hitKey = (hit) => `${hit.src}/${hit.name}`;

/** The workflow parameters that open a reader: an installed copy, an update, or a skill of a source. */
export function readerParams(reading) {
  if (reading.kind === "local") return { NAME: reading.name };
  if (reading.update) return { OP: "update", NAME: reading.hit.name, COMMIT: reading.hit.commit ?? "" };
  return { OP: "add", SRC: reading.hit.src, SKILL: reading.hit.name, SKILL_PATH: reading.hit.path ?? "", COMMIT: reading.hit.commit ?? "" };
}

/** A reading of an installed skill from its card, or an update lookup. */
export const localReading = (name) => ({ kind: "local", name });
export const updateReading = (skill) => ({ kind: "source", update: true, hit: { name: skill.name, src: skill.src, origin: "source", installed: true } });

/** Which footer action the reader offers: install | update | installed | confirm | none. */
export function readerAction(reading, detail, result) {
  if (result) return "none";
  if (reading.kind === "source" && detail?.preview) return detail.preview.installed && !reading.update ? "installed" : reading.update ? "update" : "install";
  if (reading.kind === "local" && detail?.local?.state === "review") return "confirm";
  return "none";
}

/** Count of skills waiting for a person (the panel's "por revisar" counter). */
export const toReview = (installed) => (installed ?? []).filter((k) => k.state !== "ready").length;
