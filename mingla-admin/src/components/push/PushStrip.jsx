// Issue #4931 — the four boxes at the top of Push: what goes next, how much is
// coming, how the last one did and what needs someone.
import { Skeleton } from "../ui/Skeleton";
import { stripView } from "../../lib/pushPage";
import { FOCUS } from "./parts";

const BOX = "min-w-0 border-[var(--a-line)] px-3.5 py-2.5 max-[699.98px]:px-3 max-[699.98px]:[&:nth-child(2n)]:border-s max-[699.98px]:[&:nth-child(n+3)]:border-t min-[700px]:[&:not(:first-child)]:border-s";

function Box({ label, children }) {
  return (
    <div className={BOX}>
      <p className="text-[13px] leading-[17px] text-[var(--a-muted)]">{label}</p>
      <div className="text-[17px] font-semibold leading-6 tracking-[-0.01em] tabular-nums text-[var(--a-text)]">{children}</div>
    </div>
  );
}

/** `items` is attentionItems, `checked` whether the schedule (what runs late) was read too; `onAttention` opens them. */
export function PushStrip({ home, now, items, checked, onAttention }) {
  const view = home.data ? stripView(home.data, now) : null;
  const say = (text) => text ?? (home.status === "error" ? "Didn’t load" : <Skeleton height={14} width={76} className="my-[5px]" />);
  return (
    <div className="grid grid-cols-2 rounded-[14px] border border-[var(--a-line)] bg-[var(--a-panel)] min-[700px]:grid-cols-4">
      <Box label="Next push">{say(view?.next)}</Box>
      <Box label="In the next 7 days">{say(view?.week)}</Box>
      <Box label="Last push reached">{say(view?.last)}</Box>
      {items.length ? (
        <button type="button" data-attention="" onClick={onAttention} className={`${BOX} cursor-pointer rounded-e-[13px] text-start hover:bg-[var(--a-soft)] max-[699.98px]:rounded-none max-[699.98px]:rounded-ee-[13px] ${FOCUS}`}>
          <span className="block text-[13px] leading-[17px] text-[var(--a-muted)]">Needs attention</span>
          <span className="block text-[17px] font-semibold leading-6 tabular-nums text-[var(--a-chip-ink)]">{items.length} to check</span>
        </button>
      ) : home.status === "error" && !view ? (
        <button type="button" onClick={home.retry} className={`${BOX} cursor-pointer text-start hover:bg-[var(--a-soft)] ${FOCUS}`}>
          <span className="block text-[13px] leading-[17px] text-[var(--a-muted)]">These numbers</span>
          <span className="block text-[17px] font-semibold leading-6 text-[var(--a-text)]">Try again</span>
        </button>
      ) : <Box label="Needs attention">{checked === "error" ? "Didn’t load" : say(view && checked === "ready" ? "Nothing" : undefined)}</Box>}
    </div>
  );
}
