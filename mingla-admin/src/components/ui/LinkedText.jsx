// Issue #4677 — typed text with http and https addresses as safe links (new
// tab, rel noopener noreferrer). Everything else, javascript: and data:
// included, stays plain text. Never renders HTML.
import { linkSegments } from "../../lib/safeLinks";

export function LinkedText({ text, linkClassName = "underline underline-offset-2" }) {
  return linkSegments(text).map((part, i) => (part.type === "link"
    ? <a key={i} href={part.href} target="_blank" rel="noopener noreferrer" className={linkClassName}>{part.text}</a>
    : part.text));
}
