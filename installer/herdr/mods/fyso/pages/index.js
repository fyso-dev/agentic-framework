// The registry of native screens. A page is
//   { id, icon, label (locale key), strings?: "<file>" (locales/pages/<file>.<lang>.json),
//     nav?: false (reachable by link or palette only), section?: "extensions",
//     access(view, project) -> boolean   // nav entry and page gate; fail closed
//     count?(view, project) -> number|null,
//     load?(view, project, state, cx) -> Promise  // every poll while the page is shown; throttle with state.until
//     render(view, t, project, ctx) -> element }
// `ctx`: { state (the page's persistent object), route {id, arg}, width, wide, compact, can(capability),
//   shell, online, detail, daily, bots, flows, access }.
import setup from "./setup.js";
import bots from "./bots.js";
import flows from "./flows.js";
import processes from "./processes.js";
import logs from "./logs.js";
import usage from "./usage.js";
import connectors from "./connectors.js";
import mcp from "./mcp.js";
import skills from "./skills.js";
import apps from "./apps.js";
import extensions from "./extensions.js";
import extension from "./extension.js";
import extpage from "./extpage.js";
import githubProject from "./github-project.js";

// Sidebar order: Inicio is the shell's own entry, then these.
export const PAGES = [setup, bots, flows, processes, connectors, extensions, usage, logs, mcp, skills, apps, extension, extpage, githubProject];

export function pageById(id) {
  return PAGES.find((page) => page.id === id);
}
