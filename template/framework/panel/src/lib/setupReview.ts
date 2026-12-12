import type { RuntimeBot, SetupCheck } from "../api/types";

export function runtimeChief(roster: { status: string; data?: RuntimeBot[] }): RuntimeBot | undefined {
  if (roster.status !== "ok") return undefined;
  const chiefs = roster.data?.filter((bot) => bot.chiefOfStaff === true);
  if (chiefs?.length !== 1) return undefined;
  const chief = chiefs[0];
  return chief?.id.trim() && chief.name.trim() ? chief : undefined;
}

export function reviewOutcome(check?: SetupCheck) {
  const checkedAt = check?.checkedAt ? Date.parse(check.checkedAt) : NaN;
  if (!check || !Number.isFinite(checkedAt)) return undefined;
  return {
    checkedAt,
    enginesReady: check.engines.filter((engine) => engine.ok).length,
    enginesTotal: check.engines.length,
  };
}
