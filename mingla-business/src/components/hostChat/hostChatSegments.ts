/**
 * #4734 — splits a message into plain words, @mentions and links. Pure.
 * Links are found first with the one link rule in hostChatLinks (a link's path
 * may contain an @name), then @mentions in each plain stretch.
 */
import { linkifyMessageText } from "./hostChatLinks";

export type HostChatTextToken =
  | { type: "text"; text: string }
  | { type: "mention"; text: string }
  | { type: "link"; text: string; url: string };

/** Splits a body into plain words and highlighted @mentions (@everyone always). */
export function splitMentions(body: string, names: readonly string[]): { text: string; mention: boolean }[] {
  const tokens = [...names.filter((n) => n.trim().length > 0).map((n) => `@${n}`), "@everyone"].sort((a, b) => b.length - a.length);
  const out: { text: string; mention: boolean }[] = [];
  let rest = body;
  while (rest.length > 0) {
    let best = -1;
    let token = "";
    for (const candidate of tokens) {
      const at = rest.indexOf(candidate);
      if (at >= 0 && (best < 0 || at < best)) { best = at; token = candidate; }
    }
    if (best < 0) { out.push({ text: rest, mention: false }); break; }
    if (best > 0) out.push({ text: rest.slice(0, best), mention: false });
    out.push({ text: token, mention: true });
    rest = rest.slice(best + token.length);
  }
  return out;
}

export function segmentChatText(body: string, mentionNames: readonly string[] = []): HostChatTextToken[] {
  // Links first, so a name inside a link's path ("/u/@Ada") never cuts the link;
  // mentions are then found in the plain stretches between links.
  const out: HostChatTextToken[] = [];
  for (const token of linkifyMessageText(body)) {
    if (token.type === "link") {
      out.push(token);
      continue;
    }
    for (const part of splitMentions(token.text, mentionNames)) {
      out.push(part.mention ? { type: "mention", text: part.text } : { type: "text", text: part.text });
    }
  }
  return out;
}
