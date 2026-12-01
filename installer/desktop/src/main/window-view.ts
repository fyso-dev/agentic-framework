// Which screen the window shows when something brings it back (the Dock, a second launch, the
// tray icon), and when the Fyso Business sign-in should bring it to the front by itself.
import type { BizView } from "../biz/flow.ts";
import type { CreateView, View } from "../shared/api.ts";

/**
 * The view to send when the window is shown: the one asked for, else "New environment" while a
 * sign-in, a choice or an install is under way there, else none (the window keeps its screen).
 */
export function viewOnShow(asked: View | undefined, biz: BizView, create: CreateView): View | null {
  if (asked) return asked;
  const installing = create.kind === "running" || (create.kind === "partial" && create.busy !== null);
  return biz.kind !== "idle" || installing ? "new" : null;
}

/**
 * Whether this change is the browser coming back from Fyso Business, so the window comes to
 * the front on its own. Not for a cancel, nor when the sign-in gave up waiting (the person may
 * have moved on to something else).
 */
export function signInReturned(before: BizView, after: BizView): boolean {
  if (before.kind !== "signing-in") return false;
  if (after.kind === "idle" || after.kind === "signing-in") return false;
  return !(after.kind === "failed" && after.reason === "timeout");
}
