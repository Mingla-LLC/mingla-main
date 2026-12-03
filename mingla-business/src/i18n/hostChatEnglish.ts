// #4734: the Host chat kit's English words ("Couldn't open this link."), kept
// out of the bundle every Host app screen loads, the same way as the team and
// Messages words (teamChatEnglish.ts, brandMessagesEnglish.ts). Imported only
// by the kit (hostChat/kit.ts), so the words load with the kit chunk. Other
// languages carry them in their own lazy brandGroupMedia.json already.
import english from "./locales/en/brandGroupMedia.json";
import hostChatEnglish from "./locales/en/hostChat.json";

type Copy = Record<string, Record<string, string> | string>;

export function addHostChatEnglish(): void {
  const copy = english as unknown as Copy;
  const current = copy.chat;
  copy.chat = { ...(typeof current === "object" ? current : {}), ...hostChatEnglish.chat };
}
