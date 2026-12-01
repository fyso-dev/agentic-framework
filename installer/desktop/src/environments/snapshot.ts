// Each registered environment joined with its live state, in registry order: the one view both
// the window and the tray render.
import type { Environment } from "../registry/model.ts";
import type { EnvironmentView, Snapshot } from "../shared/api.ts";
import { claudeNotice } from "../engines/claude-secret.ts";
import type { Access } from "./access.ts";
import type { ProjectInfo } from "./project.ts";
import { availableActions, runState, type Activity, type Probe } from "./state.ts";

export type Observed = { readonly environment: Environment; readonly info: ProjectInfo; readonly probe: Probe; readonly folderExists: boolean };

export function buildSnapshot(
  observed: readonly Observed[],
  activities: ReadonlyMap<string, Activity>,
  traySupported: boolean,
  access: ReadonlyMap<string, Access> = new Map(),
  /**
   * D100. `applies`: environments here run confined (create/confinement.ts, off by default since D101). `login`: this
   * computer's Claude login is a file they reach.
   */
  claudeHost: { readonly applies: boolean; readonly login: boolean } = { applies: false, login: true },
): Snapshot {
  const environments = observed.map(({ environment: e, info, probe, folderExists }): EnvironmentView => {
    const activity = activities.get(e.id) ?? null;
    const state = runState(probe, activity, folderExists);
    const busy = activity?.kind === "starting" || activity?.kind === "stopping";
    return {
      id: e.id,
      name: e.name,
      port: e.port,
      origin: e.origin.kind,
      organization: e.origin.kind === "biz" ? { slug: e.origin.organization, name: e.origin.organizationName } : null,
      state,
      folder: e.folder,
      access: e.origin.kind === "biz" && state === "running" ? (access.get(e.id) ?? "checking") : null,
      log: info.log,
      signIn: info.signIn,
      // 127: the shell's "command not found"; spawnMise reports a missing mise with it.
      miseMissing: state === "failed" && activity?.kind === "failed" && activity.code === 127,
      claude: claudeHost.applies && info.claude && state !== "missing" ? claudeNotice(info.claude, claudeHost.login) : null,
      can: availableActions(state, busy),
    };
  });
  return { environments, traySupported, error: null };
}
