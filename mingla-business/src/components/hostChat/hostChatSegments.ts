/**
 * #4734 — splits a message into plain words, @mentions and links. Pure.
 * Mentions are found first (a name may contain a dot), then each plain stretch
 * is linkified with the one link rule in utils/messageLinks.
 */
import { linkifyMessageText } from "../../utils/messageLinks";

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
  const out: HostChatTextToken[] = [];
  for (const part of splitMentions(body, mentionNames)) {
    if (part.mention) {
      out.push({ type: "mention", text: part.text });
      continue;
    }
    for (const token of linkifyMessageText(part.text)) out.push(token);
  }
  return out;
}
