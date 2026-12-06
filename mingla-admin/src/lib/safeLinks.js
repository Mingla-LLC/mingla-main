// Issue #4677 — safe links in typed text. One place decides what may become a
// clickable link in Admin: http and https addresses only. javascript:, data:,
// file: and every other scheme stay plain text. No React here, so node tests
// read it directly; components/ui/LinkedText.jsx draws the result.
//
// Invariant I-4677-LINKS-HTTP-HTTPS-ONLY (declared in src/__tests__/issue4677_photos_and_links.implementor.test.js): typed text becomes a clickable link only for http and https addresses with no spaces, never javascript: or data:; the link opens in a new tab with rel noopener noreferrer

export const LINK_MAX = 2000;
export const LABEL_MAX = 80;
export const LINKS_PER_REQUEST = 10;

const URL_IN_TEXT = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING = /[.,;:!?)\]}]+$/;

/** The safe address for `raw` (normalised), or "" when it is not a plain http or https link. */
export function safeHref(raw) {
  const value = String(raw ?? "").trim();
  if (!value || value.length > LINK_MAX || /\s/.test(value)) return "";
  if (!/^https?:\/\//i.test(value)) return "";
  let url;
  try { url = new URL(value); } catch { return ""; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  if (!url.hostname) return "";
  return url.href;
}

/**
 * Split text into [{ type: "text", text } | { type: "link", text, href }].
 * Only http(s) addresses become links; trailing punctuation stays outside.
 */
export function linkSegments(text) {
  const source = String(text ?? "");
  const out = [];
  let last = 0;
  for (const match of source.matchAll(URL_IN_TEXT)) {
    let shown = match[0];
    const trimmed = shown.replace(TRAILING, "");
    if (trimmed) shown = trimmed;
    const href = safeHref(shown);
    if (!href) continue;
    if (match.index > last) out.push({ type: "text", text: source.slice(last, match.index) });
    out.push({ type: "link", text: shown, href });
    last = match.index + shown.length;
  }
  if (last < source.length) out.push({ type: "text", text: source.slice(last) });
  return out;
}

/** What is wrong with a link the person is adding: { url } and { label } words, empty when fine. */
export function linkEntryProblems({ label, url }, existing = []) {
  const out = {};
  if (!safeHref(url)) out.url = "Links start with http:// or https:// and have no spaces.";
  else if ((existing || []).some((l) => safeHref(l.url) === safeHref(url))) out.url = "That link is already added.";
  if (String(label || "").trim().length > LABEL_MAX) out.label = `Keep the name to ${LABEL_MAX} characters.`;
  if ((existing || []).length >= LINKS_PER_REQUEST) out.url = `Up to ${LINKS_PER_REQUEST} links.`;
  return out;
}

/**
 * The links as lines to put under a message. "plain": `Name: https://...` for
 * the Host app; "markdown": `[Name](https://...)` for a Work card description.
 */
export function linksAppendix(links, style = "plain") {
  const lines = [];
  for (const link of links || []) {
    const href = safeHref(link?.url);
    if (!href) continue;
    const label = String(link?.label || "").replace(/[\r\n[\]()]+/g, " ").trim();
    lines.push(style === "markdown" ? `[${label || href}](${href})` : label ? `${label}: ${href}` : href);
  }
  return lines.length ? `\n\nLinks\n${lines.join("\n")}` : "";
}
