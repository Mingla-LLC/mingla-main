// Issue #4847 S8 (M55) — the host card's touch line under its Next line: "Touches: 4, last email Tue 16 Dec, no reply
// since Mon 8 Dec". Every outbound call, email and WhatsApp message is one touch; a reply resets it. Read from
// touches_card (the server counts; nothing is counted here).
import { useEffect, useState } from "react";
import { MessageSquareText } from "lucide-react";
import * as crm from "../../services/crmService";
import { errorWords } from "../../lib/crmModel";
import { touchLineWords, untilSuggestWords } from "../../lib/touchesModel";
import { NEXT_UP_CHANGED } from "../../hooks/useNextUp";

export function TouchesLine({ recordId, tick = 0, zone = "Africa/Lagos" }) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    crm.fetchTouches(recordId).then((d) => live && setState({ data: d, error: null, loading: false }), (e) => live && setState({ data: null, error: e, loading: false }));
    return () => { live = false; };
  }, [recordId, tick, again]);
  useEffect(() => {
    const on = () => setAgain((n) => n + 1);
    window.addEventListener(NEXT_UP_CHANGED, on);
    return () => window.removeEventListener(NEXT_UP_CHANGED, on);
  }, []);
  if (state.loading && !state.data) return <p data-touches-line="" data-touches-loading="" className="border-t border-[var(--a-line)] px-3 py-1.5 text-[12.5px] text-[var(--a-text2)]">Counting touches…</p>;
  if (state.error) return <p data-touches-line="" role="alert" className="border-t border-[var(--a-line)] px-3 py-1.5 text-[12.5px] text-[var(--a-text2)]">Couldn’t count touches. {errorWords(state.error)}</p>;
  const words = touchLineWords(state.data, zone);
  if (!words) return null;
  const soon = untilSuggestWords(state.data);
  return (
    <p data-touches-line="" data-touches={state.data?.touches ?? 0} className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-[var(--a-line)] px-3 py-1.5 text-[12.5px] text-[var(--a-text2)]"
      data-help="Every call, email and WhatsApp message counts as one touch. A reply from them resets the count. Mail and calls from before this count started are not counted.">
      <MessageSquareText aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      <span className="min-w-0 flex-1 break-words"><span className="font-semibold text-[var(--a-ink)]">{words}</span>{soon ? ` · ${soon}` : ""}</span>
    </p>
  );
}
