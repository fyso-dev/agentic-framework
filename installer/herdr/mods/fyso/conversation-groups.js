// Explicit workflow titles survive independently of the process/tab that launched the thread.
// Contract: workflow/<workflow-id>/<task-id>/<phase>. No inferred parent from message text.
export function workflowConversationTitle(title) {
  if (typeof title !== "string") return null;
  const match = /^workflow\/([A-Za-z0-9][A-Za-z0-9_.-]{0,95})\/([A-Za-z0-9][A-Za-z0-9_.-]{0,95})\/([A-Za-z0-9][A-Za-z0-9_.-]{0,47})$/.exec(title);
  return match ? { workflow: match[1], taskId: match[2], phase: match[3] } : null;
}

/** Whitelist public task fields: never retain message bodies, model credentials or prompts. */
export function conversationSummaries(tasks) {
  return (Array.isArray(tasks) ? tasks : []).filter((task) => task && !task.archivedAt &&
    typeof task.threadId === "string" && task.threadId && !/[\x00-\x1f\x7f/]/.test(task.threadId))
    .map((task) => ({ threadId: task.threadId, title: typeof task.title === "string" ? task.title : "",
      createdAt: Number.isFinite(task.createdAt) ? task.createdAt : 0,
      updatedAt: Math.max(0, ...[task.updatedAt, task.lastThreadOrderAt, task.turnStartedAt].filter(Number.isFinite)),
      busy: typeof task.busy === "boolean" ? task.busy : null,
      activity: typeof task.activity === "string" ? task.activity : null,
      waitingForTeammates: task.waitingForTeammates === true,
    }));
}

/** Today's activity follows the person's local calendar day, not a rolling 24 hours. */
export function todayConversations(tasks, now = new Date()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return conversationSummaries(tasks).filter((task) => {
    const activityAt = Math.max(task.updatedAt, task.createdAt);
    return activityAt >= start.getTime() && activityAt < end.getTime();
  }).sort((a, b) => Math.max(b.updatedAt, b.createdAt) - Math.max(a.updatedAt, a.createdAt));
}

export function workflowConversationGroups(projectId, bots) {
  const groups = new Map(), seen = new Set();
  for (const bot of bots ?? []) {
    for (const task of conversationSummaries(bot.tasks)) {
      const title = workflowConversationTitle(task.title);
      if (!title || !bot.id) continue;
      const identity = JSON.stringify([projectId, bot.id, task.threadId]);
      if (seen.has(identity)) continue;
      seen.add(identity);
      const key = JSON.stringify([projectId, title.workflow, title.taskId]);
      if (!groups.has(key)) groups.set(key, { key, workflow: title.workflow, taskId: title.taskId, members: [], updatedAt: 0 });
      const group = groups.get(key);
      const status = bot.state === "unavailable" ? "unknown" : task.activity === "waiting-on-you" || task.waitingForTeammates
        ? "blocked" : task.busy === true ? "working" : task.busy === false ? "idle" : "unknown";
      group.updatedAt = Math.max(group.updatedAt, task.updatedAt, task.createdAt);
      group.members.push({ ...task, ...title, bot, status });
    }
  }
  for (const group of groups.values()) group.members.sort((a, b) => a.createdAt - b.createdAt || a.threadId.localeCompare(b.threadId));
  return [...groups.values()].sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
}

/** The board also permits an explicit link to older, unmarked threads; no parent is inferred. */
export function boardConversationGroups(projectId, bots) {
  const groups = workflowConversationGroups(projectId, bots);
  const linked = new Set(groups.flatMap((group) => group.members.map((task) => JSON.stringify([task.bot.id, task.threadId]))));
  for (const bot of bots ?? []) {
    for (const task of conversationSummaries(bot.tasks)) {
      const identity = JSON.stringify([bot.id, task.threadId]);
      if (!bot.id || linked.has(identity)) continue;
      linked.add(identity);
      const status = bot.state === "unavailable" ? "unknown" : task.activity === "waiting-on-you" || task.waitingForTeammates
        ? "blocked" : task.busy === true ? "working" : task.busy === false ? "idle" : "unknown";
      groups.push({ key: JSON.stringify([projectId, "thread", bot.id, task.threadId]), workflow: "OMB",
        taskId: task.title || task.threadId, updatedAt: task.updatedAt,
        members: [{ ...task, bot, phase: "", taskId: task.title || task.threadId, status }] });
    }
  }
  return groups;
}
