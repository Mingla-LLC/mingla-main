// Issue #4847 (Seth 13 Dec): an existing hyperlink can be edited or removed in every Admin rich text editor (the email
// body editor used by the card email, campaigns, automations and setup packs, and the Blog editor). The pure parts,
// shared by LinkPopover, EmailBodyEditor, BlogEditor and the node tests. They work on any element-like object
// (getAttribute / setAttribute / removeAttribute / textContent), so the tests need no browser.
import { safeLinkHref } from "./emailDocument.js";

const APP_TARGET = /^(place|offering):(.+)$/;

/** The closest link to a node, only inside `root` (an editor), or null. */
export function linkFrom(node, root) {
  if (!node || !root || !root.contains(node)) return null;
  let n = node.nodeType === 3 ? node.parentNode : node;
  while (n && n !== root) {
    if (n.nodeType === 1 && String(n.tagName).toLowerCase() === "a") return n;
    n = n.parentNode;
  }
  return null;
}

/**
 * What a link says and where it goes: { text, href, newTab, target }. target is the blog's kind of destination:
 * { kind: "url", href, newTab } | { kind: "page", path } | { kind: "place", placeId } | { kind: "offering", eventId }.
 */
export function readLink(a) {
  const text = String(a?.textContent || "");
  const app = APP_TARGET.exec(a?.getAttribute?.("data-mingla-target") || "");
  if (app) {
    return { text, href: "", newTab: false, target: app[1] === "place" ? { kind: "place", placeId: app[2] } : { kind: "offering", eventId: app[2] } };
  }
  const href = String(a?.getAttribute?.("href") || "");
  const newTab = a?.getAttribute?.("target") === "_blank";
  if (href.startsWith("/")) return { text, href, newTab, target: { kind: "page", path: href } };
  return { text, href, newTab, target: { kind: "url", href, newTab } };
}

/** Where the popover says the link goes (a person reads it; no raw ids for an app target). */
export function linkDestinationWords(link) {
  const t = link?.target;
  if (t?.kind === "place") return "A place · opens in Mingla";
  if (t?.kind === "offering") return "An event or offering · opens in the Mingla app";
  if (t?.kind === "page") return `usemingla.com${t.path}`;
  return link?.href || "No destination";
}

/** The address the popover's "open in new tab" uses, or null when it has none a browser can open. */
export function linkOpenHref(link) {
  const t = link?.target;
  if (t?.kind === "page") return `https://usemingla.com${t.path}`;
  if (t?.kind === "url") return safeLinkHref(t.href);
  return null;
}

/**
 * The email editors' edit: new text and an https:// or mailto: address (safeLinkHref). Answers the error words, or
 * null once the link is rewritten in place (text and href, opening in a new tab as the composer's links do).
 */
export function writeEmailLink(a, { text, href }) {
  const safe = safeLinkHref(href);
  if (!safe) return "Use a valid https:// or mailto: link";
  const label = String(text || "").trim();
  if (!label) return "Add link text";
  a.setAttribute("href", safe);
  a.setAttribute("target", "_blank");
  a.setAttribute("rel", "noopener noreferrer");
  a.textContent = label;
  return null;
}

/**
 * The blog's edit: new text and a blog target (a page, a web address with its new-tab flag, a place or an event).
 * Answers the error words, or null once rewritten in place.
 */
export function writeBlogLink(a, { text, target }) {
  const label = String(text || "").trim();
  if (!label) return "Add link text";
  const t = target || {};
  if (t.kind === "url" && !/^https:\/\/[^\s]+$/i.test(String(t.href || ""))) return "Use a web address that starts with https://";
  if (t.kind === "page" && !String(t.path || "").startsWith("/")) return "Pick a page";
  if ((t.kind === "place" && !t.placeId) || (t.kind === "offering" && !t.eventId)) return "Pick where it goes";
  if (!["url", "page", "place", "offering"].includes(t.kind)) return "Pick where it goes";
  for (const name of ["href", "target", "rel", "data-mingla-target"]) a.removeAttribute(name);
  if (t.kind === "page") a.setAttribute("href", t.path);
  if (t.kind === "url") {
    a.setAttribute("href", t.href);
    if (t.newTab) { a.setAttribute("target", "_blank"); a.setAttribute("rel", "noopener noreferrer"); }
  }
  if (t.kind === "place") a.setAttribute("data-mingla-target", `place:${t.placeId}`);
  if (t.kind === "offering") a.setAttribute("data-mingla-target", `offering:${t.eventId}`);
  a.textContent = label;
  return null;
}

/** Remove link: the words stay, the link goes. */
export function unwrapLink(a) {
  const parent = a?.parentNode;
  if (!parent) return;
  while (a.firstChild) parent.insertBefore(a.firstChild, a);
  parent.removeChild(a);
}

/** Tell the editor its words changed, so the document (and a live preview) follows. */
export function announceEdit(a) {
  const editable = a?.closest?.("[contenteditable]");
  editable?.dispatchEvent(new InputEvent("input", { bubbles: true }));
  return editable || null;
}

/** Cmd/Ctrl+K. */
export function isLinkShortcut(event) {
  return !!(event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && String(event.key).toLowerCase() === "k";
}
