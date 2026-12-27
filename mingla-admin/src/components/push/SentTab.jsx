// Issue #4931 — Push › Sent: every push and past announcement, newest first,
// 50 at a time, with what each one did. A missing number means nothing was
// recorded, so it says "No count yet" and never 0.
import { Button } from "../ui/Button";
import { count, orNoCount, recorded, sentLine, sentSub } from "../../lib/pushPage";
import { Progress } from "./ScheduleTab";
import { HINT, Note, ROW_BUTTON, RowName, SkeletonRows, Tag, WhoFilter } from "./parts";

const COLUMNS = "grid grid-cols-[minmax(0,1fr)] gap-x-3 gap-y-1.5 min-[900px]:grid-cols-[minmax(0,1fr)_92px_92px_92px]";

function Num({ value }) {
  return <span className={`hidden text-end tabular-nums min-[900px]:block ${recorded(value) ? "text-sm" : "text-[13px] text-[var(--a-muted)]"}`}>{orNoCount(value)}</span>;
}

/** `sent` is { status, items, next, loadingMore, retry, more }. */
export function SentTab({ sent, who, search, now, busy, onWho, onRetry, onStop, onClear }) {
  const body = () => {
    if (!sent.items) {
      if (sent.status === "error") return <Note role="alert" title="Sent pushes didn’t load" action={<Button variant="secondary" className="min-h-11" onClick={sent.retry}>Try again</Button>}>Nothing was lost.</Note>;
      return <SkeletonRows label="Loading sent pushes" />;
    }
    if (!sent.items.length) {
      return search.trim()
        ? <Note title="Nothing matches" action={<Button variant="secondary" className="min-h-11" onClick={onClear}>Clear</Button>}>Try another word, or clear the filter.</Note>
        : <Note title={who === "everyone" ? "Nothing sent yet" : "Nothing sent to them yet"}>Pushes show here once they go out.</Note>;
    }
    return (
      <>
        <div className={`${COLUMNS} hidden py-2 text-[13px] text-[var(--a-muted)] min-[900px]:grid`}>
          <span>Message</span><span className="text-end">In their list</span><span className="text-end">On a phone</span><span className="text-end">Opened</span>
        </div>
        <p className={`${HINT} pb-1.5`}>Opened includes rows cleared with “Mark all as read”.</p>
        {sent.items.map((r) => (
          <div key={r.id} data-sent={r.id} className={`${COLUMNS} items-center border-t border-[var(--a-line)] py-[11px]`}>
            <div className="min-w-0">
              <RowName name={r.title} sub={sentSub(r, now)}>
                <span className="block text-[13px] leading-[18px] text-[var(--a-muted)] min-[900px]:hidden">{sentLine(r)}</span>
                {r.status === "sending" ? <Progress push={r} /> : null}
              </RowName>
              {r.status === "sending" || r.failed > 0 ? (
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {r.failed > 0 ? <Tag tone="bad">{count(r.failed)} failed</Tag> : null}
                  {r.failed > 0 ? <Button variant="secondary" size="sm" className={ROW_BUTTON} loading={busy === r.id} aria-label={`Retry ${r.title} for the ${count(r.failed)} it missed`} onClick={() => onRetry(r)}>Retry {count(r.failed)}</Button> : null}
                  {r.status === "sending" ? <Button variant="secondary" size="sm" className={ROW_BUTTON} aria-label={`Stop ${r.title}`} onClick={() => onStop(r)}>Stop</Button> : null}
                </div>
              ) : null}
            </div>
            <Num value={r.in_list} /><Num value={r.on_phone} /><Num value={r.opened} />
          </div>
        ))}
        {sent.next ? (
          <div className="border-t border-[var(--a-line)] py-4 text-center">
            {sent.moreFailed ? <p role="alert" className="mb-2 text-sm text-[var(--color-error-700)]">The next 50 didn’t load.</p> : null}
            <Button variant="secondary" className="min-h-11" loading={sent.loadingMore} onClick={sent.more}>Show 50 more</Button>
          </div>
        ) : null}
      </>
    );
  };
  return <><WhoFilter value={who} onChange={onWho} />{body()}</>;
}
