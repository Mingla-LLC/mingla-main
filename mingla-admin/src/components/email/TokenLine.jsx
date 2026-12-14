// Issue #4847 M44: a one-line field (Subject, Headline) that shows short codes as chips, like the email body. The
// value is plain text with the {token} text; Insert adds a chip where the caret was; Enter never makes a new line.
//   value, onChange(text), tokens (the menu), fallbacks (a click on a chip sets the words used when it is blank),
//   maxLength (counted on the saved text), readOnly, placeholder, and any data-* for tests.
import { useLayoutEffect, useRef, useState } from "react";
import { chipHtml, chipsToText, textToChips } from "../../lib/mergeTokens";
import { chipCopy, chipMouseDown, chipPaste, insertChipAt } from "./tokenChips";
import { TokenFallbackPopover } from "./TokenFallbackPopover";
import { TokenMenu } from "./TokenMenu";

export function TokenLine({ value, onChange, tokens, fallbacks = false, maxLength = 200, readOnly = false, placeholder = "", className = "", label, ...rest }) {
  const node = useRef(null);
  const caret = useRef(null);
  const [edit, setEdit] = useState(null);

  useLayoutEffect(() => {
    const el = node.current;
    if (!el || chipsToText(el.innerHTML) === (value ?? "")) return;
    el.innerHTML = textToChips(value ?? "", tokens);
  }, [value, tokens]);

  const report = () => {
    const el = node.current;
    if (!el) return;
    let text = chipsToText(el.innerHTML);
    if (text.length > maxLength) { text = text.slice(0, maxLength); el.innerHTML = textToChips(text, tokens); }
    if (text !== value) onChange(text);
  };
  const remember = () => {
    const sel = window.getSelection();
    if (sel?.rangeCount && node.current?.contains(sel.getRangeAt(0).startContainer)) caret.current = sel.getRangeAt(0).cloneRange();
  };
  const insert = (token) => {
    const el = node.current;
    if (!el || readOnly) return;
    el.focus();
    let at = caret.current && el.contains(caret.current.startContainer) ? caret.current : null;
    if (!at) { at = document.createRange(); at.selectNodeContents(el); at.collapse(false); }
    insertChipAt(at, chipHtml(token.slice(1, -1), "", tokens));
    remember();
    report();
  };
  return (
    <span className="flex min-w-0 items-center gap-2">
      <div ref={node} role="textbox" aria-label={label} aria-readonly={readOnly || undefined} contentEditable={!readOnly}
        suppressContentEditableWarning data-token-line="" data-placeholder={placeholder} {...rest}
        onInput={report} onKeyUp={remember} onMouseUp={remember}
        onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
        onMouseDown={(e) => { if (!readOnly) chipMouseDown(e, { onEdit: fallbacks ? (chip) => setEdit({ chip, rect: chip.getBoundingClientRect(), name: chip.getAttribute("data-token"), fallback: chip.getAttribute("data-fallback") || "" }) : undefined }); }}
        onCopy={(e) => chipCopy(e, { singleLine: true })} onCut={(e) => { if (!readOnly) chipCopy(e, { cut: true, singleLine: true }); }}
        onPaste={(e) => { if (readOnly) e.preventDefault(); else chipPaste(e, tokens, { singleLine: true }); }}
        className={`${className} block min-w-0 flex-1 py-2 leading-6 outline-none`} />
      {!readOnly && <TokenMenu tokens={tokens} onPick={insert} label="Insert ▾" />}
      {edit && <TokenFallbackPopover edit={edit} tokens={tokens} onClose={() => { setEdit(null); report(); }} />}
    </span>
  );
}
