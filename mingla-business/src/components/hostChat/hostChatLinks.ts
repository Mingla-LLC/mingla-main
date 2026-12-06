/**
 * #4734 — links in Host chat kit text. Pure: no React, no platform. Reached only
 * through the kit chunk (kit.ts), so it never joins `__common`.
 *
 * The one link rule of every Host chat (it replaced #4420's utils/messageLinks
 * in wave 3 of #4734). Extended from #4420 SC-15:
 *
 * The rule is copied from the Explorer's tokenizer (app-mobile
 * src/utils/messageTextTokens.ts, #4114), not imported across apps:
 *   - http://, https:// and www. addresses are links (a www. address opens as
 *     https), and so are mingla-business:// links and a bare name.tld[/path]
 *     whose TLD is on the fixed list below (#4734 D4); javascript:, data:,
 *     file: and every other scheme never match, and the opener refuses
 *     anything that is neither http(s) nor mingla-business://;
 *   - trailing sentence punctuation and an unmatched closing bracket stay
 *     text ("see https://x.com/a." and "(https://x.com)");
 *   - a link must start a word (not "foo.www.bar").
 * Emails and phone numbers are not links (the Explorer rule does not do them).
 *
 * #4734: where a link opens (classifyMessageLink) is decided here, pure, so the
 * opener and the tests share one rule.
 */

import { APP_STORE_URL, PLAY_STORE_URL } from "../../constants/storeLinks";

export type MessageLinkToken =
  | { type: "text"; text: string }
  | { type: "link"; text: string; url: string };

/** #4734 D4: the only top-level domains a bare "name.tld" is a link for. */
export const BARE_DOMAIN_TLDS = ["com", "org", "net", "io", "co", "app", "dev", "ai", "me", "ng", "uk", "gh", "ke", "za", "events", "ly"] as const;

// A bare name.tld is only looked for at the start of a word (see
// linkifyMessageText): scanning every index with this pattern is quadratic on a
// long run of letters (#4734 L-7).
const BARE_DOMAIN = new RegExp(
  `^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${BARE_DOMAIN_TLDS.join("|")})(?![a-z0-9@-]|\\.[a-z0-9])(?:[/?#][^\\s<>"']*)?`,
  "i",
);
const URL_PATTERN = /(?:https?:\/\/|www\.|mingla-business:\/\/)[^\s<>"']+/gi;
const WORD_PATTERN = /\S+/g;
const WORD_LEADERS = new Set(["(", "[", "{", "<", '"', "'"]);
const TRAILING_PUNCTUATION = new Set([".", ",", "!", "?", ";", ":", "'", '"']);
const CLOSING_PAIR: Record<string, string> = { ")": "(", "]": "[" };

/**
 * #4420 P2-1 — one pass: bracket counts are taken once and the end index walks
 * back, so the trim is linear (it used to re-split the whole link for every
 * trailing ")" or "]", worse than n^2 on a 4,000-char message).
 * Drops trailing sentence punctuation, and a closing bracket only when it has
 * no opening partner inside the link ("(see https://a.com)" keeps the ")" as
 * text; "https://w.org/A_(b)" keeps it).
 */
function trimLinkEnd(raw: string): string {
  const open: Record<string, number> = { "(": 0, "[": 0 };
  const close: Record<string, number> = { ")": 0, "]": 0 };
  for (const char of raw) {
    if (char in open) open[char] += 1;
    else if (char in close) close[char] += 1;
  }
  let end = raw.length;
  while (end > 0) {
    const char = raw[end - 1];
    if (TRAILING_PUNCTUATION.has(char)) {
      end -= 1;
      continue;
    }
    const partner = CLOSING_PAIR[char];
    if (partner !== undefined && close[char] > open[partner]) {
      close[char] -= 1;
      end -= 1;
      continue;
    }
    break;
  }
  return raw.slice(0, end);
}

// #4734 P3: bidirectional marks and overrides can make a link read as another
// address; text that holds one is never drawn as a link.
const DIRECTION_CHARS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/;

const MINGLA_SCHEME = /^mingla-business:\/\//i;

/** The url a link opens: a www. or bare address gets https://. */
export function messageLinkHref(text: string): string {
  return /^https?:\/\//i.test(text) || MINGLA_SCHEME.test(text) ? text : `https://${text}`;
}

/** Only http(s) and mingla-business:// urls are ever opened. */
export function isOpenableMessageLink(url: string): boolean {
  return /^https?:\/\/[^\s/?#]+/i.test(url) || /^mingla-business:\/\/[^\s]+/i.test(url);
}

/** Where a link opens (#4734 SC-6, SC-7). */
export type MessageLinkTarget =
  | { kind: "mingla_deep_link"; url: string; webPath: string }
  | { kind: "host_web"; path: string }
  | { kind: "store"; url: string }
  | { kind: "browser"; url: string }
  | { kind: "refused" };

export const HOST_WEB_HOST = "host.usemingla.com";
// The store hosts come from the one store-link constants file (ORCH-1342), never typed here.
const STORE_HOSTS = new Set([APP_STORE_URL, PLAY_STORE_URL].map((url) => new URL(url).hostname));
const HTTP_PARTS = /^https?:\/\/([^\s/?#:@]+)(?::\d+)?([/?#]\S*)?$/i;

/**
 * Classifies an openable link: a mingla-business:// link (the app maps it, or
 * the web app opens the same path), a host.usemingla.com page (opens in the
 * app), a store page (opens the store) or any other web page (a browser).
 * Anything else is refused. The host must match exactly: "host.usemingla.com@x.io"
 * and "host.usemingla.com.evil.io" are plain browser links.
 */
export function classifyMessageLink(url: string): MessageLinkTarget {
  if (!isOpenableMessageLink(url)) return { kind: "refused" };
  if (MINGLA_SCHEME.test(url)) {
    return { kind: "mingla_deep_link", url, webPath: `/${url.replace(MINGLA_SCHEME, "").replace(/^\/+/, "")}` };
  }
  const parts = HTTP_PARTS.exec(url);
  const host = parts?.[1]?.toLowerCase() ?? "";
  if (parts && host === HOST_WEB_HOST) {
    const rest = parts[2] ?? "";
    return { kind: "host_web", path: rest.startsWith("/") ? rest : `/${rest}` };
  }
  if (parts && STORE_HOSTS.has(host)) return { kind: "store", url };
  return { kind: "browser", url };
}

/** Splits text into plain text and link tokens. Text with no link is one text token. */
export function linkifyMessageText(text: string): MessageLinkToken[] {
  // Candidates: explicit-scheme / www. links anywhere, then a bare name.tld at
  // the start of a word (after opening punctuation).
  const found: { start: number; raw: string; explicit: boolean }[] = [];
  URL_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_PATTERN.exec(text)) !== null) {
    found.push({ start: match.index, raw: match[0], explicit: true });
  }
  WORD_PATTERN.lastIndex = 0;
  while ((match = WORD_PATTERN.exec(text)) !== null) {
    let lead = 0;
    while (lead < match[0].length && WORD_LEADERS.has(match[0][lead])) lead += 1;
    const bare = BARE_DOMAIN.exec(lead === 0 ? match[0] : match[0].slice(lead));
    if (bare !== null) found.push({ start: match.index + lead, raw: bare[0], explicit: false });
  }
  found.sort((a, b) => a.start - b.start);

  const tokens: MessageLinkToken[] = [];
  let lastIndex = 0;
  for (const candidate of found) {
    const start = candidate.start;
    if (start < lastIndex) continue;
    if (candidate.explicit && start > 0 && /[\w.@/-]/.test(text[start - 1])) continue;
    if (DIRECTION_CHARS.test(candidate.raw)) continue;
    const linkText = trimLinkEnd(candidate.raw);
    if (linkText.length === 0 || /^(https?:\/\/|www\.|mingla-business:\/\/)$/i.test(linkText)) continue;
    const url = messageLinkHref(linkText);
    if (!isOpenableMessageLink(url)) continue;
    if (start > lastIndex) tokens.push({ type: "text", text: text.slice(lastIndex, start) });
    tokens.push({ type: "link", text: linkText, url });
    lastIndex = start + linkText.length;
  }
  if (lastIndex < text.length) tokens.push({ type: "text", text: text.slice(lastIndex) });
  return tokens.length ? tokens : [{ type: "text", text }];
}
