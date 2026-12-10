import { boardData } from "./github-project-data.js";

/** A refresh cannot erase the last usable board. Only one request runs per view. */
export async function refreshBoard(state, read, force = false, now = Date.now) {
  if (state.loading || (!force && now() < (state.until ?? 0))) return;
  state.loading = true;
  try {
    const answer = await read();
    const board = boardData(answer?.snapshot);
    if (board) { state.snapshot = answer.snapshot; state.board = board; }
    state.error = answer?.ok === true && board ? null : answer?.error ?? "fetch";
    state.stale = !!state.error && !!state.board;
    state.until = now() + (state.error ? 15000 : 60000);
  } catch {
    state.error = "fetch";
    state.stale = !!state.board;
    state.until = now() + 15000;
  } finally { state.loading = false; }
}

/** Task summaries are scoped to this environment; a failed read keeps identity but marks it stale. */
export async function refreshConversations(state, read, force = false, now = Date.now) {
  if (state.conversationsLoading || (!force && now() < (state.conversationsUntil ?? 0))) return;
  state.conversationsLoading = true;
  try {
    const groups = await read();
    if (!Array.isArray(groups)) throw new Error("conversations");
    state.conversationGroups = groups;
    state.conversationsError = false;
  } catch { state.conversationsError = true; }
  finally { state.conversationsLoading = false; state.conversationsUntil = now() + 10000; }
}

/** Item identity, never a title or issue number alone. Drafts/restricted items need a real ID too. */
export function conversationLinkKey(project, board, item) {
  return JSON.stringify([project.id, project.panelUrl, board.id, item.repositoryId, item.contentId ?? item.id]);
}


export async function refreshTaskHistory(state, read, projectKey, force = false, now = Date.now) {
  if (state.historyProjectKey !== projectKey) {
    state.historyProjectKey = projectKey; state.histories = []; state.historyUntil = 0; state.historyPending = false;
  }
  if (state.historyPending || (!force && now() < (state.historyUntil ?? 0))) return;
  state.historyPending = true;
  try {
    const data = await read();
    if (!Array.isArray(data?.histories)) throw new Error("history");
    if (state.historyProjectKey !== projectKey) return;
    state.histories = data.histories; state.historyError = false;
  } catch { if (state.historyProjectKey === projectKey) state.historyError = true; }
  finally { if (state.historyProjectKey === projectKey) { state.historyPending = false; state.historyUntil = now() + 10000; } }
}
