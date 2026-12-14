// #4847 M29: under a host card's title. The card is the person; the muted line is their business (the main
// brand, else the main place, else a typed business). A card with nobody named yet is titled by its business and
// shows a dashed "Add the person" chip: one small popover to type the name.
import { useState } from "react";
import { Popover } from "../ops/Popover";
import { useToast } from "../../context/ToastContext";
import { errorWords } from "../../lib/crmModel";
import { ADD_PERSON_WORDS, UNKNOWN_WORDS, cardNameParts, personChange, tidyName } from "../../lib/personCardModel";
import { setPerson } from "../../services/crmService";

const INPUT = "h-10 min-w-0 rounded-lg border border-[var(--gray-300)] bg-[var(--color-background-primary)] px-2.5 text-[13.5px] outline-none focus:border-[var(--color-brand-500)] focus:ring-2 focus:ring-[var(--color-brand-100)]";
const SAVE = "h-9 whitespace-nowrap rounded-lg bg-[var(--color-text-primary)] px-3 text-[13px] font-semibold text-[var(--color-background-primary)] disabled:opacity-50 max-sm:h-11";
const QUIET = "h-9 whitespace-nowrap rounded-lg px-2 text-[12.5px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--gray-100)] disabled:opacity-50 max-sm:h-11";

function useSave(recordId, onChanged) {
  const { addToast } = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (changes, okWords, close) => {
    setBusy(true); setError("");
    try {
      await setPerson(recordId, changes);
      addToast({ variant: "success", title: okWords });
      close?.();
      onChanged?.();
    } catch (e) { setError(errorWords(e)); } finally { setBusy(false); }
  };
  return { busy, error, setError, run };
}

/** The dashed chip and its popover: type the person's name. */
export function AddPersonChip({ record, disabled, onChanged }) {
  const [name, setName] = useState("");
  const { busy, error, setError, run } = useSave(record.id, onChanged);
  return (
    <Popover label={ADD_PERSON_WORDS} align="left" width="w-72" dataAttr="add-person" disabled={disabled}
      help="Who you're talking to at this business. The card becomes theirs and the business moves under their name."
      button={<span className="inline-flex items-center gap-1">+ {ADD_PERSON_WORDS}</span>}
      buttonClassName="inline-flex h-7 items-center whitespace-nowrap rounded-full border border-dashed border-[var(--gray-400)] px-2.5 text-[12.5px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--gray-50)] disabled:opacity-50 max-sm:h-11">
      {(close) => (
        <form data-add-person-form="" className="flex flex-col gap-2 p-2" onSubmit={(e) => {
          e.preventDefault();
          const c = personChange(name);
          if (!c) { setError("Type their name first."); return; }
          if (c.error) { setError(c.error); return; }
          run(c.changes, `${tidyName(name)} added. The card is theirs now.`, close);
        }}>
          <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-[var(--color-text-secondary)]">Their name
            <input autoFocus data-add-person-input="" value={name} maxLength={160} onChange={(e) => setName(e.target.value)} placeholder="For example Femi Adeyemi" className={INPUT} />
          </label>
          {error && <p role="alert" className="text-xs text-[var(--color-error-700)]">{error}</p>}
          <span className="flex justify-end"><button type="submit" disabled={busy || !tidyName(name)} className={SAVE}>{busy ? "Saving…" : "Add"}</button></span>
        </form>
      )}
    </Popover>
  );
}

/** The business popover on a person card: type a business (used when no brand or place is linked), or mark the
 *  card "contact not known yet". */
function BusinessButton({ record, disabled, onChanged }) {
  const { business } = cardNameParts(record);
  const [value, setValue] = useState(record.business_name || "");
  const { busy, error, setError, run } = useSave(record.id, onChanged);
  const linked = !!(record.brand_id || record.place_pool_id);
  return (
    <Popover label="Business" align="left" width="w-72" dataAttr="business-line" disabled={disabled}
      help="The business this person runs. A linked brand shows first, then a linked place, then the name typed here."
      button={business ? <span data-business-line="" className="truncate">{business}</span> : <span className="whitespace-nowrap">+ Business</span>}
      buttonClassName="inline-flex h-6 min-w-0 max-w-full items-center rounded-md px-1 text-[13px] text-[var(--color-text-tertiary)] hover:bg-[var(--gray-100)] disabled:opacity-60 max-sm:h-11">
      {(close) => (
        <form className="flex flex-col gap-2 p-2" onSubmit={(e) => {
          e.preventDefault();
          run({ business_name: tidyName(value) || null }, tidyName(value) ? "Business saved" : "Business cleared", close);
        }}>
          <label className="flex flex-col gap-1 text-[12.5px] font-semibold text-[var(--color-text-secondary)]">Business name
            <input data-business-input="" value={value} maxLength={160} onChange={(e) => setValue(e.target.value)} placeholder="For example Lantern Rooftop Lounge" className={INPUT} />
          </label>
          {linked && <p className="text-[12px] text-[var(--color-text-tertiary)]">The linked brand or place shows instead while it is linked.</p>}
          {error && <p role="alert" className="text-xs text-[var(--color-error-700)]">{error}</p>}
          <span className="flex items-center justify-between gap-2">
            <button type="button" data-mark-unknown="" disabled={busy} className={QUIET}
              onClick={() => { setError(""); run({ person: null, ...(tidyName(value) ? { business_name: tidyName(value) } : {}) }, "Marked contact not known yet", close); }}>
              Contact not known yet
            </button>
            <button type="submit" disabled={busy} className={SAVE}>{busy ? "Saving…" : "Save"}</button>
          </span>
        </form>
      )}
    </Popover>
  );
}

/** The line under a host card's title. */
export function PersonLine({ record, disabled, onChanged }) {
  if (!record || record.pipeline && record.pipeline !== "hosts") return null;
  const { business, unknown } = cardNameParts(record);
  return (
    <div data-person-line="" className="flex min-w-0 flex-wrap items-center gap-1.5 px-2 pb-0.5 text-[13px]">
      {unknown ? (
        <>
          <span data-no-contact="" className="whitespace-nowrap text-[var(--color-text-tertiary)]">{UNKNOWN_WORDS}</span>
          {business && <span className="text-[var(--color-text-tertiary)]">· {business}</span>}
          <AddPersonChip record={record} disabled={disabled} onChanged={onChanged} />
        </>
      ) : (
        <BusinessButton key={`${record.id}:${record.business_name || ""}`} record={record} disabled={disabled} onChanged={onChanged} />
      )}
    </div>
  );
}
