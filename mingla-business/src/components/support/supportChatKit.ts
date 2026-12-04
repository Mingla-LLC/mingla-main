/**
 * #4734 — the support screens' copy of the loaded Host chat kit.
 *
 * LazySupportScreens loads the support chunk and the kit together and hands the
 * kit over here before any support screen mounts. Each area keeps its own
 * holder (minglaTeam/teamChatKit.ts is the team one): a holder that two lazy
 * chunks import is hoisted into the eager web `__common` chunk.
 */
import type { HostChatKit } from "../hostChat/hostChatKitType";

let loaded: HostChatKit | null = null;

export function installSupportChatKit(kit: HostChatKit): void {
  loaded = kit;
}

/** The loaded kit. A support screen only mounts after its loader resolved. */
export function supportChatKit(): HostChatKit {
  if (loaded === null) throw new Error("supportChatKit() read before the support screens loaded");
  return loaded;
}
