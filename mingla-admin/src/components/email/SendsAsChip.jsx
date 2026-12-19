// Issue #4959 §5.3.3 — "Sends as Mingla · by country": no choice. The read-only popover lists each reached country
// with its sender and how people opt out, from the server's estimate (the sender always comes from SMS countries).
import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useDismiss } from "./AudiencePicker";
import { countryName } from "../../lib/textMessage";

const CHIP_ID = "email-sends-as-chip";

export function SendsAsChip({ rows = [], compact = false }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(open, () => setOpen(false), ref, CHIP_ID);
  return (
    <span className="relative shrink-0" data-sends-as>
      <button
        id={CHIP_ID}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-3 text-xs text-[var(--color-text-secondary)] hover:border-[var(--color-text-primary)]"
      >
        {compact ? <>Text: <b className="font-semibold text-[var(--color-text-primary)]">Mingla</b></> : <>Sends as <b className="font-semibold text-[var(--color-text-primary)]">Mingla</b> · by country</>}
        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
      {open && (
        <div ref={ref} role="dialog" aria-label="Who texts are sent as" className="absolute left-0 top-full z-30 mt-2 w-[380px] max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--color-text-primary)] bg-[var(--color-background-primary)] p-3.5 text-sm shadow-xl">
          {rows.length === 0 ? (
            <p className="text-[13px] text-[var(--color-text-secondary)]">Pick an audience to see who texts go out as.</p>
          ) : (
            <table className="w-full text-left text-[13px]">
              <thead>
                <tr className="text-xs text-[var(--color-text-tertiary)]">
                  <th className="pb-1.5 font-medium">Country</th>
                  <th className="pb-1.5 font-medium">Sender</th>
                  <th className="pb-1.5 font-medium">Opt-out</th>
                  <th className="pb-1.5 text-right font-medium">People</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.country} className="border-t border-[var(--gray-100)]">
                    <td className="py-1.5 pr-2">{countryName(row.country)}</td>
                    <td className="py-1.5 pr-2">“{row.sender}” · {row.via}</td>
                    <td className="py-1.5 pr-2">{row.opt_out === "stop" ? "Reply STOP" : "Link"}</td>
                    <td className="py-1.5 text-right tabular-nums">{Number(row.people || 0).toLocaleString("en-US")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <div className="mt-3 flex items-center justify-between gap-3 border-t border-[var(--gray-200)] pt-3">
            <p className="text-xs text-[var(--color-text-tertiary)]">Senders come from SMS countries. Change them there.</p>
            <a href="#/sms-countries" className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-[var(--a-line)] px-3 text-xs font-semibold text-[var(--color-text-primary)] hover:bg-[var(--a-soft)]">SMS countries</a>
          </div>
        </div>
      )}
    </span>
  );
}
