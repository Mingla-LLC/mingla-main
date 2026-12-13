// Issue #4847: the live email preview both composers share (the card Email sheet and Send setup request), so the
// two look and behave the same (Seth 13 Dec: "also see how the normal email is as well").
//   - An inbox header (initial, subject, From, To), then the server's own render in a sandboxed frame at its real
//     width (680 desktop, 390 phone) scaled down to fit the column, so nothing is cut off.
//   - Desktop and Mobile; a WhatsApp tab when the composer passes its WhatsApp preview.
//   - The signature line, "Gmail isn't connected", blanks and a failed render show above the frame.
import { useEffect, useRef, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { Spinner } from "../ui/Spinner";
import { FOCUS } from "./WorkKit";
import { signaturePreviewWords } from "../../lib/emailThreadModel";
import { phoneHtml } from "../../lib/cardEmailModel";

const PILL = (on) => `min-h-9 whitespace-nowrap rounded-md px-3 text-[13px] font-semibold ${on ? "bg-[var(--a-panel)] text-[var(--a-ink)] shadow-sm" : "text-[var(--a-text2)]"} ${FOCUS}`;

/**
 * p: { subject, from, to, html, signature, signature_address, gmail_connected, blanks } from the server (or null while
 * it renders). from / to / subject: what the composer holds, shown until the render comes back. sigAddress: the
 * address whose signature goes, when the server doesn't say. whatsapp: a node for the WhatsApp tab (optional).
 */
export function EmailPreviewPane({ p, from, to, subject, sigAddress, view, onView, loading, error, whatsapp = null, waiting = "Pick who it's from to see it." }) {
  const tabs = [["desktop", "Desktop preview", <Monitor key="d" aria-hidden="true" className="h-4 w-4" />], ["mobile", "Mobile preview", <Smartphone key="m" aria-hidden="true" className="h-4 w-4" />]];
  return (
    <section data-card-email-preview-pane="" aria-label="Preview" className="flex min-w-0 flex-col gap-2 lg:sticky lg:top-0 lg:self-start">
      <div className="flex min-h-9 items-center gap-2">
        <h3 data-card-email-preview="" className="text-[12px] font-semibold uppercase tracking-[0.04em] text-[var(--a-text2)]"
          data-help="See exactly what they will get: From, To, subject, your words with the card's details filled in, and your Gmail signature. A missing detail is highlighted.">Preview</h3>
        {loading && <Spinner size="xs" />}
        <div className="ml-auto flex rounded-lg bg-[var(--a-well)] p-1">
          {tabs.map(([k, label, icon]) => (
            <button key={k} type="button" aria-label={label} aria-pressed={view === k} onClick={() => onView(k)} className={PILL(view === k)}>{icon}</button>
          ))}
          {whatsapp && <button type="button" aria-pressed={view === "whatsapp"} onClick={() => onView("whatsapp")} className={PILL(view === "whatsapp")}>WhatsApp</button>}
        </div>
      </div>
      {view === "whatsapp" && whatsapp ? whatsapp : (
        <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-[var(--a-line)] bg-[var(--a-panel)] shadow-[0_1px_3px_rgba(0,0,0,0.06)]">
          {/* The inbox header: how it lands. */}
          <div className="flex min-w-0 items-start gap-3 border-b border-[var(--a-line)] px-4 py-3">
            <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[var(--a-ink)] text-[14px] font-semibold text-[var(--a-panel)]">{(p?.from || from || "M").replace(/^"?/, "").charAt(0).toUpperCase()}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[15px] font-semibold text-[var(--a-ink)]">{p?.subject || subject || "(no subject)"}</p>
              <p className="truncate text-[12.5px] text-[var(--a-text2)]"><span>From </span><b className="font-semibold text-[var(--a-ink)]">{p?.from || from}</b></p>
              <p className="truncate text-[12.5px] text-[var(--a-text2)]">To {p?.to || to}</p>
            </div>
          </div>
          {(p?.signature || p?.gmail_connected === false || (p?.blanks || []).length > 0 || error) && (
            <div className="flex flex-col gap-1 border-b border-[var(--a-line)] px-4 py-2">
              {p?.signature && <p data-card-email-signature={p.signature} className="text-[12.5px] text-[var(--a-text2)]">{signaturePreviewWords(p.signature, p.signature_address || sigAddress)}</p>}
              {p?.gmail_connected === false && <p className="text-[12.5px] text-[var(--a-text2)]">Sending through Gmail isn’t connected here, so Send will be refused.</p>}
              {(p?.blanks || []).length > 0 && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">Fill {p.blanks.map((b) => b.replace(/_/g, " ")).join(", ")} on the card first: an email with a blank is not sent.</p>}
              {error && <p role="alert" className="text-[13px] text-[var(--color-error-700)]">{error}</p>}
            </div>
          )}
          <div className="flex min-w-0 justify-center bg-[var(--a-well)] p-3">
            {p?.html ? <ScaledFrame html={view === "mobile" ? phoneHtml(p.html) : p.html} width={view === "mobile" ? 390 : 680} />
              : <div className="flex h-[460px] items-center gap-2 text-[13px] text-[var(--a-text2)]">{from ? <><Spinner size="xs" /> Rendering the email…</> : waiting}</div>}
          </div>
        </div>
      )}
    </section>
  );
}

/** The email at its real width (680 desktop, 390 phone), scaled down to fit the column so nothing is cut off. */
export function ScaledFrame({ html, width }) {
  const boxRef = useRef(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return undefined;
    const fit = () => setScale(Math.min(1, el.clientWidth / width));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  const height = 560;
  return (
    <div ref={boxRef} className="flex w-full min-w-0 justify-center" style={{ height: Math.round(height * scale) }}>
      <div className="shrink-0 overflow-hidden rounded-lg bg-white shadow-[0_1px_3px_rgba(0,0,0,0.08)]" style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top center" }}>
        <iframe title="Email preview" sandbox="allow-popups" srcDoc={html} className="h-full w-full border-0 bg-white" />
      </div>
    </div>
  );
}
