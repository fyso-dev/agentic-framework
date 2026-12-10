// Read-only Projects v2 adapter. Authentication belongs to gh; no token enters the mod.
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FIELD = `... on ProjectV2Field { id name dataType }
  ... on ProjectV2SingleSelectField { id name dataType options { id name color description } }
  ... on ProjectV2IterationField { id name dataType }`;
const CONTENT = `id number title body url state createdAt updatedAt closedAt
  repository { id nameWithOwner url }
  assignees(first:100) { nodes { id login avatarUrl } pageInfo { hasNextPage } }
  labels(first:100) { nodes { id name color } pageInfo { hasNextPage } }`;
export const query = `query($owner:String!, $number:Int!, $view:Int!, $after:String) {
  OWNER(login:$owner) { projectV2(number:$number) {
    id number title url updatedAt closed shortDescription
    fields(first:100) { nodes { ${FIELD} } pageInfo { hasNextPage } }
    view(number:$view) {
      id number name layout filter
      groupByFields(first:100) { nodes { ${FIELD} } pageInfo { hasNextPage } }
      fields(first:100) { nodes { ${FIELD} } pageInfo { hasNextPage } }
      sortByFields(first:100) { nodes { direction field { ${FIELD} } } pageInfo { hasNextPage } }
    }
    items(first:50, after:$after) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes {
        id type isArchived createdAt updatedAt
        content {
          __typename
          ... on Issue { ${CONTENT} }
          ... on PullRequest { ${CONTENT} isDraft merged headRefName baseRefName }
          ... on DraftIssue { id title body createdAt updatedAt }
        }
        fieldValues(first:50) {
          pageInfo { hasNextPage }
          nodes {
            __typename
            ... on ProjectV2ItemFieldSingleSelectValue { name optionId color field { ${FIELD} } }
            ... on ProjectV2ItemFieldTextValue { text field { ${FIELD} } }
            ... on ProjectV2ItemFieldNumberValue { number field { ${FIELD} } }
            ... on ProjectV2ItemFieldDateValue { date field { ${FIELD} } }
            ... on ProjectV2ItemFieldIterationValue { title iterationId startDate duration field { ${FIELD} } }
            ... on ProjectV2ItemFieldPullRequestValue {
              field { ${FIELD} }
              pullRequests(first:50) { nodes { id number title url state repository { id nameWithOwner } } pageInfo { hasNextPage } }
            }
          }
        }
      }
    }
  } }
}`;

function failure(code) { return Object.assign(new Error(code), { code }); }

export function projectConfig(value) {
  let url;
  try { url = new URL(value?.url); } catch { throw failure("configuration"); }
  const match = url.pathname.match(/^\/(orgs|users)\/([A-Za-z0-9][A-Za-z0-9-]*)\/projects\/([1-9]\d*)\/views\/([1-9]\d*)\/?$/);
  if (url.protocol !== "https:" || url.host !== "github.com" || url.username || url.password || !match) throw failure("configuration");
  return { url: url.href, kind: match[1] === "orgs" ? "organization" : "user", owner: match[2], number: Number(match[3]), view: Number(match[4]) };
}

export function requestGraphql(query, variables) {
  return new Promise((resolve, reject) => {
    const args = ["api", "graphql", "--hostname", "github.com", "-f", `query=${query}`];
    for (const [key, value] of Object.entries(variables)) if (value !== null && value !== undefined) args.push(typeof value === "number" ? "-F" : "-f", `${key}=${value}`);
    execFile("gh", args, { timeout: 25000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const reason = error.code === "ENOENT" ? "cli" : /auth login|not logged|authentication|bad credentials/i.test(stderr) ? "auth"
          : /read:project|resource not accessible|could not resolve|permission|forbidden/i.test(stderr) ? "access" : "fetch";
        reject(failure(reason));
        return;
      }
      try {
        const data = JSON.parse(stdout);
        if (data.errors?.length) throw failure("fetch");
        resolve(data.data);
      } catch { reject(failure("fetch")); }
    });
  });
}

/** A snapshot is complete or rejected; pagination never silently drops cards. */
export async function collectProject(config, request = requestGraphql, now = () => new Date().toISOString()) {
  const items = new Map(), cursors = new Set();
  let after = null, metadata;
  // Follow cursors until hasNextPage is false; a missing or repeated cursor is the only stop.
  for (;;) {
    const data = await request(query.replace("OWNER(login:", `${config.kind}(login:`), { owner: config.owner, number: config.number, view: config.view, after });
    const project = data?.[config.kind]?.projectV2;
    if (!project?.id || !project.view?.id) throw failure("access");
    if (!project.items?.pageInfo || !Array.isArray(project.items.nodes)) throw failure("fetch");
    if (!metadata) metadata = { ...project, items: undefined };
    if (project.id !== metadata.id) throw failure("fetch");
    for (const item of project.items.nodes) if (item?.id) items.set(item.id, item);
    if (!project.items.pageInfo.hasNextPage) {
      return { version: 1, fetchedAt: now(), source: config, project: metadata, totalCount: project.items.totalCount,
        items: [...items.values()], metadataTruncated: [metadata.fields, metadata.view.fields, metadata.view.groupByFields, metadata.view.sortByFields].some((c) => c?.pageInfo?.hasNextPage)
          || [...items.values()].some((item) => item.fieldValues?.pageInfo?.hasNextPage || item.content?.labels?.pageInfo?.hasNextPage || item.content?.assignees?.pageInfo?.hasNextPage
            || item.fieldValues?.nodes?.some((field) => field.pullRequests?.pageInfo?.hasNextPage)) };
    }
    after = project.items.pageInfo.endCursor;
    if (!after || cursors.has(after)) throw failure("pagination");
    cursors.add(after);
  }
}

/** Private, atomic local cache: a failed refresh returns the previous successful snapshot. */
export async function loadProject(home, { request = requestGraphql, now } = {}) {
  let config;
  try { config = projectConfig(JSON.parse(await readFile(join(home, "data/fyso/github-project.json"), "utf8"))); }
  catch { return { ok: false, error: "configuration" }; }
  const directory = join(home, "data/fyso/github-projects");
  const cache = join(directory, `${config.owner}-${config.number}-${config.view}.json`);
  let previous = null;
  try { previous = JSON.parse(await readFile(cache, "utf8")); } catch {}
  try {
    const snapshot = await collectProject(config, request, now);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${cache}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(snapshot), { mode: 0o600 });
    await rename(temporary, cache);
    return { ok: true, stale: false, snapshot };
  } catch (error) {
    return { ok: false, error: ["cli", "auth", "access", "pagination"].includes(error.code) ? error.code : "fetch", stale: !!previous, snapshot: previous };
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const home = process.env.FYSO_HERDR_HOME;
  console.log(JSON.stringify(home ? await loadProject(home) : { ok: false, error: "configuration" }));
}
