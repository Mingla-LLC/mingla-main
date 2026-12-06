/**
 * #4734 — the Mingla team screens' copy of the loaded Host chat kit.
 *
 * app/team/index.tsx loads the team chunk and the kit together and hands the
 * kit over here before a team screen mounts. Each area keeps its own holder
 * (support/supportChatKit.ts is the support one): a holder that two lazy chunks
 * import is hoisted into the eager web `__common` chunk.
 */
import type { HostChatKit } from "../hostChat/hostChatKitType";

let loaded: HostChatKit | null = null;

export function installTeamChatKit(kit: HostChatKit): void {
  loaded = kit;
}

/** The loaded kit. A team screen only mounts after its loader resolved. */
export function teamChatKit(): HostChatKit {
  if (loaded === null) throw new Error("teamChatKit() read before the team screens loaded");
  return loaded;
}
