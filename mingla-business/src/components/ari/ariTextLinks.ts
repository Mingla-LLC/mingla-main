/**
 * #4599 one card (Seth's review, "everything Ari names on Mingla is a link")
 * — the server matches names in a final answer to records the turn read and
 * sends `structured.links: [{ text, path }]` (at most 8, first mention of
 * each). The text itself stays plain; the client underlines the first
 * occurrence of each `text` inside the rendered prose runs and opens `path`
 * in-app on tap.
 *
 * Pure and dependency-free (no expo-router, no React): the router loads on
 * tap in ariChatKit, so nothing here joins the boot bundle.
 */

export type AriTextLink = { text: string; path: string };

/** A run of prose split into plain text and linked names. */
export type AriLinkPiece = { text: string; link: AriTextLink | null };

/** What the planner needs from a rendered inline run. */
export type AriLinkableRun = { text: string; linkable: boolean };

const MAX_LINKS = 8;
const MAX_TEXT = 200;
const MAX_PATH = 300;
// #4599 — offering routes mirror src/utils/routeForEventRow.ts: events,
// trips, RSVPs (each with a draft `/edit`) and experiences, plus brand pages.
const SAFE_PREFIXES = [
  "/event/",
  "/trip/",
  "/rsvp/",
  "/experience/",
  "/brand/",
] as const;

/** A Host route Ari may open: a known prefix, no `..`, no `//`. */
export function isSafeAriLinkPath(path: string): boolean {
  return (
    path.length <= MAX_PATH &&
    SAFE_PREFIXES.some((prefix) => path.startsWith(prefix)) &&
    path.length > path.indexOf("/", 1) + 1 &&
    !path.includes("..") &&
    !path.includes("//") &&
    !/[\s?#\\]/.test(path)
  );
}

/** The valid links on a message's `structured.links`; anything else is dropped. */
export function parseAriTextLinks(value: unknown): AriTextLink[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const links: AriTextLink[] = [];
  for (const entry of value) {
    if (links.length >= MAX_LINKS) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const text = typeof row.text === "string" ? row.text : "";
    const path = typeof row.path === "string" ? row.path : "";
    if (!text.trim() || text.length > MAX_TEXT || seen.has(text)) continue;
    if (!isSafeAriLinkPath(path)) continue;
    seen.add(text);
    links.push({ text, path });
  }
  return links;
}

/**
 * Splits rendered runs (in reading order) into plain and linked pieces. Each
 * link is used once, at its first occurrence in reading order; a link whose
 * text never appears renders nothing special. Deterministic, so a re-render of
 * one run alone can never lose or move a link.
 */
export function planAriTextLinks(
  runs: readonly AriLinkableRun[],
  links: readonly AriTextLink[],
  claimed: Set<string> = new Set(),
): AriLinkPiece[][] {
  return runs.map((run) => {
    if (!run.linkable || links.length === 0) {
      return [{ text: run.text, link: null }];
    }
    const pieces: AriLinkPiece[] = [];
    let rest = run.text;
    for (;;) {
      let best: { index: number; link: AriTextLink } | null = null;
      for (const link of links) {
        if (claimed.has(link.text)) continue;
        const index = rest.indexOf(link.text);
        if (index < 0) continue;
        if (
          !best ||
          index < best.index ||
          (index === best.index && link.text.length > best.link.text.length)
        ) {
          best = { index, link };
        }
      }
      if (!best) break;
      claimed.add(best.link.text);
      if (best.index > 0) {
        pieces.push({ text: rest.slice(0, best.index), link: null });
      }
      pieces.push({ text: best.link.text, link: best.link });
      rest = rest.slice(best.index + best.link.text.length);
    }
    if (rest.length > 0 || pieces.length === 0) {
      pieces.push({ text: rest, link: null });
    }
    return pieces;
  });
}
