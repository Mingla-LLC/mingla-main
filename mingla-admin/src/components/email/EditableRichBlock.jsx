import { useLayoutEffect, useRef } from "react";
import { syncEditableHtml } from "./richText";
import { syncChipHtml } from "./tokenChipSync";
import { chipsToTokens } from "../../lib/mergeTokens";

// #4419: one editable body block. The DOM is the source of truth while the
// admin types: HTML is written into it only when the incoming `html` differs
// from what the node already holds (first mount, a loaded template or draft,
// "Duplicate as new", New email). Typing, and toolbar actions that already
// changed the DOM (bold, link, token), report their HTML up and match the node,
// so nothing is rewritten and the caret stays where the admin left it. The old
// React-managed innerHTML rewrote the block after every keystroke and sent the
// caret to the start, so "abc" came out as "cba".
// #4847 M44: with `chips` (the editor's token menu) a {token} shows as a chip (one unit) and the HTML reported up
// is the {token} text again, so what is saved never changes shape.
export function EditableRichBlock({ html, editorRef, onFocus, onHtmlChange, className, chips = null }) {
  const nodeRef = useRef(null);

  useLayoutEffect(() => {
    if (chips) syncChipHtml(nodeRef.current, html, chips);
    else syncEditableHtml(nodeRef.current, html);
  }, [html, chips]);

  return (
    <div
      ref={(node) => {
        nodeRef.current = node;
        editorRef?.(node);
      }}
      contentEditable
      suppressContentEditableWarning
      onFocus={onFocus}
      onInput={(event) => onHtmlChange(chips ? chipsToTokens(event.currentTarget.innerHTML) : event.currentTarget.innerHTML)}
      className={className}
    />
  );
}
