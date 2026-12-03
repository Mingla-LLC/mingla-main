/**
 * #4734 — the Brand group thread's copy of the loaded Host chat kit.
 *
 * app/messages/[conversationId].tsx loads the kit with the Messages words, in
 * the one lazy step before the thread mounts, and hands it over here. Each
 * area keeps its own holder (support/supportChatKit.ts, minglaTeam/teamChatKit.ts,
 * messages/enquiryChatKit.ts): a holder that two lazy chunks import is hoisted
 * into the eager web `__common` chunk.
 */
import type { HostChatKit } from "../hostChat/hostChatKitType";

let loaded: HostChatKit | null = null;

export function installBrandChatKit(kit: HostChatKit): void {
  loaded = kit;
}

/** The loaded kit. The Brand group thread only mounts after its loader resolved. */
export function brandChatKit(): HostChatKit {
  if (loaded === null) throw new Error("brandChatKit() read before the Brand group thread loaded");
  return loaded;
}
