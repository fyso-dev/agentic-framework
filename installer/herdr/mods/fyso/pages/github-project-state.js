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
