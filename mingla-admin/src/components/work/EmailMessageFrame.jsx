// Issue #4847 M39: one email drawn as the real email (its HTML, pictures and signature as designed).
//   The HTML is cleaned (lib/emailHtmlRender.js) and drawn in an iframe sandboxed with allow-popups only (links open
//   in a new tab, outside the sandbox): no scripts, no same-origin, a Content-Security-Policy with no script source.
//   Its height comes from laying the same cleaned HTML out in a hidden shadow-DOM box at the iframe's width, so the
//   email shows whole, with no inner scroll. The older email quoted under a reply is folded behind "•••" like Gmail.
import { useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal } from "lucide-react";
import { cleanEmailHtml, measureEmailHeight } from "../../lib/emailHtmlRender";
import { frameDocument } from "../../lib/emailThreadModel";
import { FOCUS } from "./WorkKit";

/** A quoted-text toggle, Gmail's "•••". */
export function QuotedToggle({ shown, onToggle }) {
  return (
    <button type="button" data-email-quoted-toggle="" aria-expanded={shown} onClick={onToggle}
      aria-label={shown ? "Hide the quoted email" : "Show the quoted email"} title={shown ? "Hide the quoted email" : "Show the quoted email"}
      className={`ml-4 mt-1 inline-flex h-6 min-w-9 items-center justify-center rounded-md border border-[var(--a-line)] bg-[var(--a-well)] px-2 text-[var(--a-text2)] hover:bg-[var(--a-hover-bg)] ${FOCUS}`}>
      <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
    </button>
  );
}

export function EmailMessageFrame({ html, title }) {
  const [showQuoted, setShowQuoted] = useState(false);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const boxRef = useRef(null);
  const parts = useMemo(() => {
    try { return cleanEmailHtml(html, { hideQuoted: !showQuoted }); } catch { return null; }
  }, [html, showQuoted]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const set = () => setWidth(Math.round(el.clientWidth));
    set();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(set);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  useEffect(() => {
    let live = true;
    if (!parts || !width) return undefined;
    measureEmailHeight(parts, width).then((h) => { if (live && h) setHeight(h + 12); }).catch(() => {});
    return () => { live = false; };
  }, [parts, width]);

  if (!parts) return null;
  return (
    <div data-email-html="" className="min-w-0">
      <div ref={boxRef} className="min-w-0 overflow-hidden rounded-md bg-white">
        <iframe title={title} sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer"
          srcDoc={frameDocument(parts)} style={{ height: height || 120 }} className="block w-full border-0 bg-white" />
      </div>
      {parts.hasQuoted && <QuotedToggle shown={showQuoted} onToggle={() => setShowQuoted((v) => !v)} />}
    </div>
  );
}
