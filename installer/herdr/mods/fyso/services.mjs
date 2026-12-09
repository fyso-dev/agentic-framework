import { readTaskHistories, resolveTaskApproval } from "./task-history.js";
import { OMB_COLORS, botTint, mascotName, mascotSvg } from "./mascot.js";
import { conversationSummaries } from "./conversation-groups.js";
// Node runs this adapter under the selected project's mise environment.
import { existsSync, globSync, lstatSync, mkdirSync, writeFileSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { loadRedactor, projectWorkflows, REMOTE_PROCESS_LOG, REMOTE_SHELL, remoteScript, workflowCanRun } from "./lib.js";
import { clientFromEnv, forward } from "./gateway.mjs";

const require = createRequire(import.meta.url);

const env = process.env;
const [action, name, id, ...labels] = process.argv.slice(2);
const encode = encodeURIComponent;
const dag = "/dags/" + encode(name);
const run = "/dag-runs/" + encode(name) + "/" + encode(id);

// Every service call goes through the project's gateway with this person's session (gateway.mjs),
// so the gateway's login and the Biz policy decide it exactly as for the web panel. No direct
// Dagu, OpenMausBot or setup-service port is used here.
const client = clientFromEnv(env);

/** Dagu's API as the panel reaches it: /api/dagu/* on the panel host (Caddyfile, handle_path). */
async function dagu(path, method = "GET", body = {}) {
  const answer = await client.request(method, "/api/dagu" + path, { timeout: 7, ...(method === "POST" ? { body } : {}) });
  if (answer.status < 200 || answer.status >= 300) throw Object.assign(new Error("Dagu request failed"), { status: answer.status });
  return JSON.parse(answer.body);
}

// The shared filter (lib.js REDACTOR) with this environment's secret values.
const { envSecrets, redactor } = loadRedactor();
const filter = redactor(envSecrets(env));
const redact = (value) => filter.text(value);

function print(value) {
  console.log(JSON.stringify(value, (_, field) => typeof field === "string" ? redact(field) : field));
}

/**
 * A remote environment's text redacted on its machine (D113) before it is shown here: piped through
 * `hc exec --on <machine> --stdin` to REMOTE_PROCESS_LOG under that project's mise environment, so
 * the remote project's own secret values are masked. Throws when that machine cannot filter it.
 */
function remoteRedact(text) {
  const { machine } = JSON.parse(env.FYSO_HERDR_REMOTE);
  if (typeof machine !== "string" || !machine || !env.FYSO_HERDR_FOLDER) return Promise.reject(new Error("remote"));
  const argv = ["exec", "--on", machine, "--stdin", "--timeout", "60", "--", "sh", ...REMOTE_SHELL,
    remoteScript(["mise", "exec", "--", "node", "-e", REMOTE_PROCESS_LOG], env.FYSO_HERDR_FOLDER)];
  return new Promise((resolve, reject) => {
    const child = spawn("hc", argv, { stdio: ["pipe", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.on("error", reject);
    child.on("close", (status) => {
      // An interactive remote shell may print its own noise first: the answer is the last line.
      let data;
      try { data = JSON.parse(stdout.split("\n").filter(Boolean).at(-1)); } catch {}
      if (status !== 0 || !Array.isArray(data?.lines)) return reject(new Error("remote redaction"));
      resolve(data.lines.join("\n"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
}

/** The openmausbot CLI against the gateway's OpenMausBot host, through a loopback forwarder that adds the session. */
async function omb(args, input) {
  const relay = await forward({ target: client.origin.replace("://panel.", "://omb."), jar: client.files.jar, admit: client.current,
    ...(client.remote ? { connect: { port: () => client.tunnelPort() }, bearer: () => client.bearer() } : {}) });
  try {
    return await new Promise((resolve) => {
      const child = spawn("openmausbot", [...args, "--url", relay.url, "--json", "--quiet"], {
        env: { ...env, OPENMAUSBOT_TOKEN: relay.token }, stdio: ["pipe", "pipe", "ignore"],
      });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
      child.on("error", () => resolve({ status: 1, stdout: "" }));
      child.on("close", (status) => resolve({ status: status ?? 1, stdout }));
      child.stdin.on("error", () => {});
      child.stdin.end(input ?? "");
    });
  } finally {
    relay.close();
  }
}

// Use the project's map and its pinned YAML reader. The fallback supports
// installations created before project-map.cjs was shipped.
function inventory() {
  const mapFile = resolve("framework/scripts/project-map.cjs");
  const cli = execFileSync("which", ["yaml"], { encoding: "utf8" }).trim();
  const yaml = createRequire(realpathSync(cli))("yaml");
  const parse = (file) => yaml.parse(readFileSync(file, "utf8").replaceAll("${FYSO_ROOT}", process.cwd()));
  const map = existsSync(mapFile) ? require(mapFile).map(process.cwd()) : null;
  const bots = map?.bots.declared ?? parse("project/bots/team.yaml").bots ?? [];
  const entries = map?.workflows ?? globSync("project/workflows/*.yaml").map((file) => ({
    name: basename(file, ".yaml"),
    owner: lstatSync(file).isSymbolicLink() ? "framework" : "project",
  }));
  const workflows = projectWorkflows(entries).map(({ name, owner }) => {
    let runnable = false;
    try {
      runnable = workflowCanRun(parse(join("project/workflows", name + ".yaml")));
    } catch {}
    return { name, owner, runnable };
  });
  return { bots: bots.map(({ name }) => ({ name })), workflows };
}

async function perform() {
  switch (action) {
    case "inventory": return inventory();
    case "runs": {
      const requests = JSON.parse(name);
      return Promise.all(requests.map(async ({ name, id }) => {
        try {
          if (id) {
            const { dagRunDetails } = await dagu("/dag-runs/" + encode(name) + "/" + encode(id));
            return { id, status: dagRunDetails.statusLabel, finishedAt: dagRunDetails.finishedAt };
          }
          const response = await dagu("/dags/" + encode(name) + "/dag-runs?limit=1");
          const first = (response.dagRuns ?? response.items ?? [])[0];
          return first ? { id: first.dagRunId, status: first.statusLabel, finishedAt: first.finishedAt } : null;
        } catch (error) {
          return !id && error.status === 404 ? null : { unavailable: true };
        }
      }));
    }
    case "start": {
      // A remote environment's project is on its machine, not here: the caller checked the workflow
      // against that machine's inventory (project.js startWorkflow); the gateway decides the run.
      if (!["fyso-setup-check", "fyso-snapshot"].includes(name) && !client.remote &&
          !inventory().workflows.some((workflow) => workflow.name === name && workflow.runnable)) {
        throw new Error("workflow requires the panel");
      }
      const { dag: spec } = await dagu(dag);
      const mode = name === "fyso-snapshot" || (spec?.maxActiveRuns ?? 1) === 1 ? "enqueue" : "start";
      const { dagRunId } = await dagu(dag + "/" + mode, "POST");
      if (!dagRunId) throw new Error("run id");
      return { id: dagRunId, status: "queued" };
    }
    case "output": {
      const { outputs } = await dagu(run + "/outputs");
      if (name === "fyso-snapshot") {
        const output = outputs?.result ?? outputs?.RESULT;
        const value = typeof output === "string" ? output.trim() : null;
        return value === "no changes" || /^committed [0-9a-f]{7,64}$/i.test(value) ? value : null;
      }
      if (name === "fyso-setup-check") {
        const value = outputs?.check ?? outputs?.CHECK;
        const check = typeof value === "string" ? JSON.parse(value) : value;
        return {
          engines: (check?.engines ?? []).map(({ id, label, ok, fixHint }) => ({ id, label, ok, fixHint })),
          bots: check?.bots?.ok, dagu: check?.dagu?.ok,
        };
      }
      return null;
    }
    case "log": {
      const { dagRunDetails: detail } = await dagu(run);
      const parts = [];
      for (const node of [...(detail.nodes ?? []), detail.onFailure].filter(Boolean)) {
        const step = node.step?.name;
        if (!step) continue;
        try {
          const { content } = await dagu(run + "/steps/" + encode(step) + "/log?tail=200");
          parts.push(step + "\n" + (content ?? ""));
        } catch {
          parts.push(labels[0]);
        }
      }
      // This computer's environment does not hold a remote project's secrets: that machine filters the log first.
      const text = client.remote ? await remoteRedact(parts.join("\n")) : parts.join("\n");
      if (text) console.log(redact(text));
      return;
    }
    case "process-log": {
      const child = spawn("mise", ["run", "logs", "--", name], { stdio: ["ignore", "pipe", "pipe"] });
      for (const input of [child.stdout, child.stderr]) {
        const lines = filter.stream();
        input.setEncoding("utf8").on("data", (chunk) => process.stdout.write(lines.push(chunk)));
        input.on("end", () => process.stdout.write(lines.end()));
      }
      const stop = () => child.kill();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
      try {
        process.exitCode = await new Promise((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? 1));
        });
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      return;
    }
    case "task-approval": return resolveTaskApproval((path) => dagu(path), (path, body) => dagu(path, "POST", body), name, id, JSON.parse(labels[0]));
    case "task-history": {
      const data = await client.json("GET", "/api/omb/bots?messages=0", { timeout: 5 });
      const bots = data.bots ?? [];
      // Same native OMB drawing and content-derived filename as the Bots view.
      for (const bot of bots) {
        bot.mascotPath = null;
        if (!env.FYSO_HERDR_HOME || !bot.name) continue;
        const spec = {body: bot.mascotBody ?? undefined, color: bot.color ?? undefined,
          tint: botTint(bot.color) ?? OMB_COLORS.silver, face: bot.mascotFaceColor ?? undefined};
        const file = mascotName(spec), dir = join(env.FYSO_HERDR_HOME, "mods/fyso/mascots");
        try {
          mkdirSync(dir, {recursive: true});
          if (!existsSync(join(dir, file))) writeFileSync(join(dir, file), mascotSvg(spec));
          bot.mascotPath = `mods/fyso/mascots/${file}`;
        } catch {} // An unwritable asset cache uses the existing initial fallback.
      }
      return readTaskHistories((path) => dagu(path), name, bots);
    }
    case "roster": {
      // The panel's read-only roster route (action:bots:list): colour and mascot included.
      const data = await client.json("GET", "/api/omb/bots", { timeout: 5 });
      return { bots: data.bots.map((bot) => ({
        id: bot.id, name: bot.name, title: bot.title, description: bot.description,
        tasks: conversationSummaries(bot.tasks),
        modelSelection: { model: bot.modelSelection?.model },
        color: bot.color, mascotBody: bot.mascotBody, mascotFaceColor: bot.mascotFaceColor,
        lastActivityAt: Math.max(0, ...(Array.isArray(bot.tasks) ? bot.tasks : []).flatMap((task) =>
          [task.lastThreadOrderAt, task.updatedAt, task.turnStartedAt].filter((at) => Number.isFinite(at) && at > 0))),
        chiefOfStaff: bot.chiefOfStaff, busy: bot.busy,
        waitingForTeammates: bot.waitingForTeammates, activity: bot.activity,
      })) };
    }
    case "message": {
      if (!name || /^[\x00-\x1f-]|[\x00-\x1f]/.test(name)) throw new Error("bot id");
      // Started when the tab opened (project.js `messageTab`): the client already holds the
      // environment's lifetime from then (gateway.mjs `born`). One line is the message.
      const lines = createInterface({ input: process.stdin });
      const message = (await new Promise((done) => {
        lines.once("line", done);
        lines.once("close", () => done(""));
      })).trim();
      lines.close();
      if (!message) return;
      // Sent only while it is still the environment the tab was opened for (removed or added again: refused).
      if (!client.current()) throw new Error("removed");
      const result = await omb(["run", "--bot", name, "-", "--timeout", "30m", "--on-input", "exit", "--on-timeout", "leave"], message);
      if (result.status !== 0 && !result.stdout) throw new Error("message");
      const reply = JSON.parse(result.stdout);
      if (typeof reply.reply?.text === "string") {
        console.log(redact(reply.reply.text));
      }
      if (result.status !== 0 || !reply.reply?.text) console.log(labels[0] ?? "");
      process.exitCode = result.status ?? 1;
      return;
    }
    case "consumption": {
      // The panel's own file (action:observability:read); 404 until the first collection.
      const answer = await client.request("GET", "/config/observability.json", { timeout: 5 });
      if (answer.status === 404) return null;
      if (answer.status !== 200) throw new Error("consumption");
      const { from, to, collectedAt, usage, daily } = JSON.parse(answer.body);
      const perDay = new Map();
      for (const row of Array.isArray(daily) ? daily : []) {
        if (typeof row?.day === "string" && Number.isFinite(row.turns)) perDay.set(row.day, (perDay.get(row.day) ?? 0) + row.turns);
      }
      return { from, to, collectedAt, usage: { totals: usage?.totals },
        daily: [...perDay].map(([day, turns]) => ({ day, turns })) };
    }
    case "api": {
      // Generic, session-carrying request to the project's gateway for the native screens
      // (`api <METHOD> <path> [host] [body file]`). The body comes from a private file the caller
      // wrote (never argv, so credentials stay out of the process list); it is deleted at once.
      const method = String(name).toUpperCase();
      const path = String(id ?? "");
      const host = labels[0] === "omb" ? "omb" : "panel";
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new Error("method");
      if (!/^\/(api|config)\/[A-Za-z0-9_\-./?=&%,:+@]*$/.test(path) || path.includes("..")) throw new Error("path");
      let body;
      if (labels[1]) {
        const file = resolve(labels[1]);
        if (!file.startsWith(join(env.FYSO_HERDR_HOME, "data", "fyso", "tmp") + "/")) throw new Error("body file");
        try { body = readFileSync(file, "utf8"); } finally { try { unlinkSync(file); } catch {} }
      }
      const answer = await client.request(method, path, { host, body, timeout: 25 });
      let parsed;
      try { parsed = JSON.parse(answer.body); } catch { parsed = undefined; }
      return { status: answer.status, json: parsed, text: parsed === undefined ? answer.body.slice(0, 200000) : undefined };
    }
    case "proc-logs": {
      // The tail of one process's log from process-compose's own socket (`proc-logs <name> <limit> <socket>`).
      const [socket] = labels;
      if (!socket || !/^\/[\w./-]+\.sock$/.test(socket) || !/^[\w.@-]+$/.test(name)) throw new Error("process");
      const limit = Math.max(1, Math.min(2000, Number(id) || 200));
      const text = execFileSync("curl", ["-fsS", "--max-time", "5", "--unix-socket", socket,
        `http://localhost/process/logs/${encode(name)}/0/${limit}`], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
      // Redacted as one text before `print`: a value may span lines.
      return { lines: redact((JSON.parse(text).logs ?? []).map(String).join("\n")).split("\n") };
    }
    default: throw new Error("operation");
  }
}

try {
  const value = await perform();
  if (value !== undefined) print(value);
} catch {
  if (["log", "process-log", "message"].includes(action)) console.log(labels[0] ?? "");
  process.exitCode = 1;
}
