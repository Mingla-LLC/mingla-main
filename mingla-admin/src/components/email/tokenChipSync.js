// Issue #4847 M44: write saved HTML ({token} text) into an editable as chips, only when it differs from what the node
// already holds (read back as {token} text), so typing never rewrites the node and the caret stays put.
import { chipsToTokens, tokensToChips } from "../../lib/mergeTokens";
import { sanitizeLocalRichText } from "./richText";

export function syncChipHtml(node, html, menu, sanitize = sanitizeLocalRichText) {
  if (!node || chipsToTokens(node.innerHTML) === html) return false;
  node.innerHTML = tokensToChips(sanitize(html), menu);
  return true;
}
