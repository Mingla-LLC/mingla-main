// Issue #4847 M44: how token chips behave inside an editable area (the email body blocks and the one-line Subject and
// Headline fields). Chips are <span contenteditable="false" data-token="..."> on screen; the saved words are the
// {token} text (lib/mergeTokens.js converts both ways).
//   - mousedown on a chip's x removes it; on the chip itself, asks onEdit(chip) (the "when it's blank" words).
//   - copy and cut put the {token} text on the clipboard, so a paste anywhere (here, Gmail, a note) keeps the token.
//   - paste turns {token} text back into chips; anything else pastes as it always did.
import { chipsToText, chipsToTokens, textToChips, TOKEN_PATTERN, tokensToChips } from "../../lib/mergeTokens";
import { escapeHtml, sanitizeLocalRichText } from "./richText";

/**
 * Put a chip at a range (the caret) and the caret just after it, in a zero-width space so typing goes on in the same
 * line (Chrome will not type after a non-editable node at the end of a line). chipsToTokens drops the space.
 */
export function insertChipAt(range, html) {
  const holder = document.createElement("span");
  holder.innerHTML = html;
  const chip = holder.firstChild;
  const after = document.createTextNode("\u200b");
  range.deleteContents();
  range.insertNode(after);
  range.insertNode(chip);
  const caret = document.createRange();
  caret.setStart(after, 1);
  caret.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(caret);
  announce(chip);
  return chip;
}

/** Tell the editable its words changed (its onInput reports the HTML up). */
export function announce(node) {
  const editable = node?.closest?.("[contenteditable='true']") || node;
  editable?.dispatchEvent?.(new InputEvent("input", { bubbles: true }));
}

/** Remove one chip as a unit and leave the caret where it was. */
export function removeChip(chip) {
  const editable = chip.closest("[contenteditable='true']");
  const range = document.createRange();
  range.setStartBefore(chip);
  range.collapse(true);
  chip.remove();
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  announce(editable);
}

/** Rewrite one chip (its fallback words changed). */
export function replaceChip(chip, html) {
  const editable = chip.closest("[contenteditable='true']");
  const holder = document.createElement("span");
  holder.innerHTML = html;
  const next = holder.firstChild;
  chip.replaceWith(next);
  announce(editable);
  return next;
}

/** onMouseDown for a container that holds editables with chips. */
export function chipMouseDown(event, { onEdit } = {}) {
  const x = event.target?.closest?.("[data-token-x]");
  const chip = event.target?.closest?.("[data-token]");
  if (!chip || (!x && !onEdit)) return;
  event.preventDefault();
  if (x) removeChip(chip);
  else onEdit(chip);
}

function selectionHtml() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const box = document.createElement("div");
  box.appendChild(sel.getRangeAt(0).cloneContents());
  return box.innerHTML;
}

/** onCopy / onCut: the clipboard gets the {token} text (HTML and plain). */
export function chipCopy(event, { cut = false, singleLine = false } = {}) {
  const html = selectionHtml();
  if (html === null || !/data-token=/.test(html)) return;
  event.preventDefault();
  const tokensHtml = chipsToTokens(html);
  event.clipboardData?.setData("text/plain", chipsToText(html));
  if (!singleLine) event.clipboardData?.setData("text/html", tokensHtml);
  if (cut) {
    document.execCommand("delete");
    announce(event.target);
  }
}

/** onPaste: {token} text pastes as chips; anything without a token pastes as it always did. */
export function chipPaste(event, menu, { singleLine = false } = {}) {
  const html = event.clipboardData?.getData("text/html") || "";
  const text = event.clipboardData?.getData("text/plain") || "";
  const re = new RegExp(TOKEN_PATTERN.source);
  const hasToken = re.test(text) || /data-token=/.test(html) || re.test(html);
  if (!singleLine && !hasToken) return;
  event.preventDefault();
  let out;
  if (singleLine) out = textToChips(text.replace(/[\r\n]+/g, " "), menu);
  else if (html) out = tokensToChips(sanitizeLocalRichText(chipsToTokens(html)), menu);
  else out = tokensToChips(escapeHtml(text).replace(/\r?\n/g, "<br>"), menu);
  document.execCommand("insertHTML", false, out);
  announce(event.target);
}
