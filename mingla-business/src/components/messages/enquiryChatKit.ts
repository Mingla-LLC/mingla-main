/**
 * #4734 — the customer enquiry thread's copy of the loaded Host chat kit.
 *
 * app/messages/enquiry/[enquiryId].tsx loads the enquiry chunk and the kit
 * together and hands the kit over here before the thread mounts. Each area
 * keeps its own holder (support/supportChatKit.ts, minglaTeam/teamChatKit.ts):
 * a holder that two lazy chunks import is hoisted into the eager web
 * `__common` chunk.
 */
import type { HostChatKit } from "../hostChat/hostChatKitType";

let loaded: HostChatKit | null = null;

export function installEnquiryChatKit(kit: HostChatKit): void {
  loaded = kit;
}

/** The loaded kit. The enquiry thread only mounts after its loader resolved. */
export function enquiryChatKit(): HostChatKit {
  if (loaded === null) throw new Error("enquiryChatKit() read before the enquiry thread loaded");
  return loaded;
}
