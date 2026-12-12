// Native workflow history, joined by an explicit source repository/number, never a card title.
const id = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
const stamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
const outputKeys = { plan: ["planResult", "PLAN_RESULT"], dev: ["devResult", "DEV_RESULT"],
  review: ["reviewVerdict", "REVIEW_VERDICT"], qa: ["qaResult", "QA_RESULT"], doc: ["docResult", "DOC_RESULT"] };

export function sourceReference(detail) {
  const value = detail?.params;
  // Dagu serializes these declared trailing parameters after TASK_SUMMARY. Anchor at the end,
  // so words inside an arbitrary summary cannot impersonate the source fields.
  const match = typeof value === "string" ? /(?:^|\s)SOURCE_OWNER=([A-Za-z0-9-]+) SOURCE_REPO=([A-Za-z0-9_.-]+) SOURCE_NUMBER=([1-9][0-9]*)$/.exec(value.trim()) : null;
  if (!match) return null;
  return { owner: match[1], repo: match[2], number: Number(match[3]) };
}

const sameSource = (a, b) => a && b && a.owner.toLowerCase() === String(b.owner).toLowerCase()
  && a.repo.toLowerCase() === String(b.repo).toLowerCase() && a.number === Number(b.number);

export function taskHistory(detail, outputs = {}, correlations = [], bots = []) {
  const source = sourceReference(detail);
  if (!source || !id(detail?.dagRunId)) return null;
  const labels = detail.labels ?? [];
  const taskId = labels.find((v) => typeof v === "string" && v.startsWith("task_id="))?.slice(8) ?? detail.dagRunId;
  const records = Array.isArray(correlations) ? correlations.filter((r) => r && r.dagRunId === detail.dagRunId && sameSource(source, r.source)) : [];
  const rows = [];
  for (const [index, node] of (detail.nodes ?? []).entries()) {
    const phase = node.step?.id ?? node.step?.name;
    if (!id(phase)) continue;
    const result = (stamp(node.startedAt) && node.statusLabel !== "not_started" ? (outputKeys[phase] ?? []) : []).map((key) => outputs[key]).find((v) => typeof v === "string") ?? "";
    const rawBot = [...new Set([...(node.step?.script ?? "").matchAll(/\bopenmausbot\s+run\s+--bot\s+([A-Za-z0-9-]+)/g)].map((m) => m[1]))];
    const botId = rawBot.length === 1 ? rawBot[0] : null;
    let attempts = records.filter((r) => r.phase === phase && id(r.botId));
    if (!attempts.length) {
      // Backward compatibility: Dagu's structured output variable contains the CLI result,
      // whose final Thread footer is checked against the bot's actual public thread inventory.
      const footers = [...result.matchAll(/^Thread: ([A-Za-z0-9-]+)\s*$/gm)];
      const last = footers.length ? footers[footers.length - 1][1] : null;
      attempts = [{ botId, threadId: last, startedAt: node.startedAt, finishedAt: node.finishedAt }];
    }
    attempts.forEach((attempt, attemptIndex) => {
      const bot = bots.find((b) => b.id === attempt.botId);
      const thread = bot?.tasks?.find((t) => t.threadId === attempt.threadId);
      const latest = attemptIndex === attempts.length - 1;
      const botName = bot?.name ?? null;
      rows.push({ id: `${detail.dagRunId}/${phase}/${attemptIndex}`, phase, index,
        actor: botName, actorKind: attempt.botId ? "agent" : phase === "approval" ? "human" : "workflow",
        botId: attempt.botId ?? null, threadId: thread ? thread.threadId : null,
        conversationRecorded: !!attempt.threadId,
        mascotPath: bot?.mascotPath ?? null,
        verdict: latest && phase === "review" ? reviewVerdict(result) : null,
        startedAt: stamp(attempt.startedAt) ?? stamp(node.startedAt), finishedAt: stamp(attempt.finishedAt) ?? stamp(node.finishedAt),
        status: latest ? node.statusLabel ?? "not_started" : "recorded",
        result: latest ? result.replace(/^Thread: .*$/gm, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").trim().slice(0, 600) : "",
        error: latest && typeof node.error === "string" ? node.error.slice(0, 600) : null,
        approvalIteration: node.approvalIteration ?? 0,
        canApprove: phase === "approval" && node.statusLabel === "waiting" && !!node.step?.humanTask && !Object.keys(node.step.humanTask.form?.properties ?? {}).length,
        canPushBack: phase === "approval" && node.statusLabel === "waiting" && node.step?.humanTask?.pushBack?.rewindTo === "dev",
        prompt: phase === "approval" ? node.step?.humanTask?.prompt ?? null : null });
    });
  }
  rows.sort((a, b) => (a.startedAt ? Date.parse(a.startedAt) : Infinity) - (b.startedAt ? Date.parse(b.startedAt) : Infinity)
    || a.index - b.index);
  return { runId: detail.dagRunId, taskId, source, startedAt: stamp(detail.startedAt), status: detail.statusLabel, rows };
}

export function itemHistories(histories, item) {
  return (histories ?? []).filter((run) => item.repository?.toLowerCase() === `${run.source.owner}/${run.source.repo}`.toLowerCase()
    && item.number === run.source.number).sort((a, b) => Date.parse(a.startedAt ?? 0) - Date.parse(b.startedAt ?? 0));
}

export async function readTaskHistories(read, workflow, bots) {
  if (!id(workflow)) throw new Error("workflow");
  const runs = [], seen = new Set(); let cursor = "";
  for (let page = 0; page < 20; page++) {
    const data = await read(`/dag-runs?${new URLSearchParams({ name: workflow, limit: "100", ...(cursor ? { cursor } : {}) })}`);
    if (!Array.isArray(data?.dagRuns)) throw new Error("history runs");
    runs.push(...data.dagRuns.filter((run) => run.name === workflow));
    cursor = data.nextCursor ?? "";
    if (!cursor) break;
    if (seen.has(cursor) || page === 19) throw new Error("history pagination");
    seen.add(cursor);
  }
  if (runs.length > 100) throw new Error("history limit");
  const histories = [];
  for (let index = 0; index < runs.length; index += 4) {
    const batch = await Promise.all(runs.slice(index, index + 4).map(async (run) => {
      const base = `/dag-runs/${encodeURIComponent(workflow)}/${encodeURIComponent(run.dagRunId)}`;
      const { dagRunDetails: detail } = await read(base);
      if (!sourceReference(detail)) return null;
      const output = await read(base + "/outputs");
      let records = [], correlationUnavailable = false;
      try { records = await read(base + "/artifacts/download?path=correlation.json"); }
      catch (error) {
        if (![403, 404].includes(error.status)) throw error;
        correlationUnavailable = error.status === 403;
      }
      const history = taskHistory(detail, output.outputs, records, bots);
      return history ? { ...history, correlationUnavailable } : null;
    }));
    histories.push(...batch.filter(Boolean));
  }
  return { histories };
}

// Re-read the native gate immediately before a person's explicit button action.
export async function resolveTaskApproval(read, post, workflow, runId, request) {
  if (![workflow, runId].every(id) || !["approve", "push-back"].includes(request?.decision)) throw new Error("approval request");
  const base = `/dag-runs/${encodeURIComponent(workflow)}/${encodeURIComponent(runId)}`;
  const { dagRunDetails: detail } = await read(base);
  const node = detail?.nodes?.find((n) => n.step?.id === "approval");
  if (!sameSource(sourceReference(detail), request.source) || node?.statusLabel !== "waiting" || !node.step?.humanTask
      || (node.approvalIteration ?? 0) !== request.iteration) throw new Error("approval changed; refresh");
  if (request.decision === "approve") {
    if (Object.keys(node.step.humanTask.form?.properties ?? {}).length) throw new Error("approval form required");
    await post(base + "/human-tasks/approval/complete", {});
  } else {
    if (node.step.humanTask.pushBack?.rewindTo !== "dev") throw new Error("push-back unavailable");
    const { outputs } = await read(base + "/outputs");
    const notes = outputs?.reviewVerdict ?? outputs?.REVIEW_VERDICT;
    if (typeof notes !== "string" || !notes.trim()) throw new Error("review feedback unavailable");
    await post(base + `/human-tasks/approval/push-back?expectedIteration=${request.iteration}`, {scope_issue: false, notes});
  }
  return { ok: true };
}

// Only a standalone verdict line is authoritative; prose and quoted examples are not.
export function reviewVerdict(result) {
  const matches = [...String(result ?? "").matchAll(/^VERDICT:\s*(changes-requested|accepted|approved)\s*$/gm)];
  const values = [...new Set(matches.map((match) => match[1] === "changes-requested" ? "changes" : "accepted"))];
  return values.length === 1 ? values[0] : null;
}

export function historySummary(value, limit = 220) {
  return String(value ?? "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^\s*(?:Thread:.*|Done:.*)$/gm, "")
    .replace(/[#*`]/g, "").replace(/^\s*[-+>]\s*/gm, "").replace(/\s+/g, " ").trim().slice(0, limit);
}

export function currentStage(run) {
  const rows = (run?.rows ?? []).filter((row) => row.status !== "recorded");
  return rows.find((row) => row.status === "waiting") ?? rows.find((row) => row.status === "running")
    ?? rows.find((row) => row.status === "failed") ?? [...rows].reverse().find((row) => row.status === "succeeded") ?? rows[0] ?? null;
}
