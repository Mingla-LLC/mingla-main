// Issue #4847 M40 (Seth 13 Dec: "even when you select a template, it should be loaded in the composer so you can
// still edit the message … once you select a template there's no way to go back"). The pure rules of a template in
// an email composer, shared by the card Email sheet, the Send setup request sheet and their node tests:
//   - Choosing a template keeps the person's own draft aside and loads the template's words, editable.
//   - The setup link and checklist is one locked block between the words before and after it.
//   - Back to "None" (or another template) brings their own draft back; edited template words ask once first.
//   - "Reset to the template's words" puts the template's words back.
import { blockId, textBlock } from "./emailDocument.js";

export const NO_TEMPLATE = "";

/** The locked block a setup email carries: the button to their own link and the checklist, added by the server. */
export const SETUP_LINK_BLOCK = Object.freeze({
  type: "locked",
  key: "setup_link",
  label: "Setup link and checklist — added for you",
  help: "Their own setup button and what the pack asks for go here. It can't be edited.",
});

export const DISCARD_WORDS = "Discard your changes to the template?";

const plainOf = (html) => String(html || "").replace(/<[^>]*>|&nbsp;/g, "").trim();

/** Rich text blocks from saved words, each with its own id (so the editor draws each afresh). */
function blocksFrom(list) {
  return (list || [])
    .filter((b) => b && b.type === "rich_text" && typeof b.html === "string")
    .map((b) => ({ id: blockId(), type: "rich_text", html: b.html }));
}

/** A blank draft (what "None, write it yourself" starts with). */
export function blankDraft(subject = "") {
  return { subject, headline: "", doc: [textBlock()] };
}

/** There is always somewhere to type before and after the locked block. */
export function withSides(doc) {
  const list = doc || [];
  const at = list.findIndex((b) => b?.type === "locked");
  if (at < 0) return list;
  const before = list.slice(0, at);
  const after = list.slice(at + 1);
  return [...(before.length ? before : [textBlock()]), list[at], ...(after.length ? after : [textBlock()])];
}

/** A setup pack's words ({subject, headline, before, button, after}) as a draft: before, the locked block, after. */
export function templateDraft(words) {
  const w = words || {};
  return {
    subject: String(w.subject || ""),
    headline: String(w.headline || ""),
    doc: withSides([...blocksFrom(w.before), { id: blockId(), ...SETUP_LINK_BLOCK }, ...blocksFrom(w.after)]),
  };
}

/** The draft's words split at the locked block, as the server takes them (rich text only, empty blocks dropped). */
export function splitDraft(doc) {
  const list = doc || [];
  const at = list.findIndex((b) => b?.type === "locked");
  const pick = (part) => part.filter((b) => b?.type === "rich_text" && plainOf(b.html)).map((b) => ({ type: "rich_text", html: b.html }));
  return at < 0 ? { before: pick(list), after: [] } : { before: pick(list.slice(0, at)), after: pick(list.slice(at + 1)) };
}

/** Does the draft hold any words to send (before or after the link)? */
export function draftHasWords(doc) {
  const { before, after } = splitDraft(doc);
  return before.length + after.length > 0;
}

/** A draft as words only (no ids, spacing and empty blocks ignored), to tell whether the person changed anything. */
export function wordsKey(draft) {
  const d = draft || {};
  const norm = (h) => String(h || "").replace(/\s+/g, " ").replace(/&nbsp;/g, " ").trim();
  const blocks = (d.doc || [])
    .filter((b) => b?.type === "locked" || (b?.type === "rich_text" && plainOf(b.html)))
    .map((b) => (b.type === "locked" ? "[locked]" : norm(b.html)));
  return JSON.stringify([String(d.subject || "").trim(), String(d.headline || "").trim(), blocks]);
}

export function isEdited(current, base) {
  return !!base && wordsKey(current) !== wordsKey(base);
}

/** A fresh copy (new block ids) of a draft, so the editor redraws it. */
export function copyDraft(draft) {
  const d = draft || blankDraft();
  return { subject: d.subject || "", headline: d.headline || "", doc: (d.doc || []).map((b) => ({ ...b, id: blockId() })) };
}

/** The composer's starting template state: no template, nothing kept aside. */
export function startTemplates() {
  return { template: NO_TEMPLATE, own: null, base: null };
}

/**
 * Switch template. `words` are the next template's words (ignored for None). When the current template's words were
 * edited and `confirmed` is not set, nothing changes and `ask` is true (the screen asks DISCARD_WORDS once).
 * Answers { state, draft, ask }.
 */
export function switchTemplate(state, current, nextId, words = null, { confirmed = false } = {}) {
  const s = state || startTemplates();
  const next = nextId || NO_TEMPLATE;
  if (next === s.template) return { state: s, draft: current, ask: false };
  if (s.template && isEdited(current, s.base) && !confirmed) return { state: s, draft: current, ask: true };
  if (next === NO_TEMPLATE) {
    return { state: startTemplates(), draft: s.own ? copyDraft(s.own) : blankDraft(), ask: false };
  }
  const base = templateDraft(words);
  return {
    state: { template: next, own: s.template ? s.own : current, base },
    draft: copyDraft(base),
    ask: false,
  };
}

/** "Reset to the template's words". */
export function resetTemplate(state) {
  return state?.base ? copyDraft(state.base) : null;
}

/**
 * What a setup email sends as the person's own words: nothing when unchanged (the pack's words go and the request
 * keeps none), else the subject, headline and the words before and after the link.
 */
export function setupOverrides(current, base) {
  if (!isEdited(current, base)) return {};
  const { before, after } = splitDraft(current.doc);
  return { subject: current.subject.trim(), headline: current.headline.trim(), before, after };
}

/** The same, for the live preview: an empty subject or headline stays the pack's while the person types. */
export function liveOverrides(current, base) {
  const w = setupOverrides(current, base);
  if (!w.subject) delete w.subject;
  if (!w.headline) delete w.headline;
  return w;
}
