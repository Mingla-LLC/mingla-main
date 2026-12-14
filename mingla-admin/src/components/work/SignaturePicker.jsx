// Issue #4847 M38: the Signature picker beside From (the card email and the setup request).
//   Options: the Gmail signature of every address the person may send from (their own and the shared ones an
//   admin switched on), each by name and address ("Signature unavailable" when Gmail can't read it), and
//   No signature. It follows From until the person picks one by hand. The server reads the signature itself
//   from Gmail: only the address (or "none") is sent, never HTML.
import { Spinner } from "../ui/Spinner";
import { FOCUS } from "./WorkKit";
import { effectiveSignature, SIGNATURE_AUTO } from "../../lib/emailThreadModel";

export function SignaturePicker({ options, picked, from, onPick, disabled = false, loading = false, idPrefix = "sig" }) {
  const value = effectiveSignature(picked, from);
  const follows = !picked || picked === SIGNATURE_AUTO;
  return (
    <label htmlFor={`${idPrefix}-signature`} className="flex min-w-0 flex-col gap-1.5 text-[13px] font-semibold text-[var(--a-ink)]">Signature
      <span className="flex min-w-0 items-center gap-2">
        <select id={`${idPrefix}-signature`} data-signature-picker="" value={value} disabled={disabled || !from} onChange={(e) => onPick(e.target.value)}
          data-help="The Gmail signature added under your words. You can use the signature of any address you may send from, or none. It follows From until you pick one."
          className={`min-h-11 min-w-0 flex-1 rounded-lg border border-[var(--a-line)] bg-[var(--a-panel)] px-2 text-[14px] font-normal ${FOCUS}`}>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {loading && <Spinner size="xs" />}
      </span>
      <span data-signature-help="" className="text-[12.5px] font-normal text-[var(--a-text2)]">{follows ? "Follows From. Pick one to use another signature, or none." : "Picked by hand: it stays when you change From."}</span>
    </label>
  );
}
