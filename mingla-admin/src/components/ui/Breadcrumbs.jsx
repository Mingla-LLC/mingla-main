import { useEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";

const NEXT = <ChevronRight aria-hidden="true" className="mx-1.5 h-3 w-3 shrink-0 text-[var(--gray-400)]" />;

// `items` is [{ label, onClick? }]; the last one is where you are.
//   - an earlier item WITH onClick is a link back (detail views use this)
//   - an earlier item WITHOUT onClick is words only. The admin header uses
//     this for "Group › Page" (issue #3802): the group is not a control, so it
//     is never drawn as one.
// `oneLine` is for the header, which has a fixed height. Nothing in it is ever
// cut off (#4931): when the whole trail doesn't fit, only the current page's
// name shows, on two lines if it needs them.
export function Breadcrumbs({ items, oneLine = false }) {
  const nav = useRef(null);
  const whole = useRef(null);
  const [fits, setFits] = useState(true);
  useEffect(() => {
    if (!oneLine) return undefined;
    const watch = new ResizeObserver(() => setFits(whole.current.getBoundingClientRect().width <= nav.current.getBoundingClientRect().width));
    watch.observe(nav.current);
    watch.observe(whole.current);
    return () => watch.disconnect();
  }, [oneLine]);
  const shown = oneLine && !fits ? items.slice(-1) : items;
  return (
    <nav ref={nav} aria-label="Breadcrumb" className={oneLine ? "relative min-w-0 flex-1" : undefined}>
      {oneLine ? (
        // The whole trail on one line, unseen, to measure against the room there is.
        <span aria-hidden="true" className="pointer-events-none invisible absolute h-0 w-0 overflow-hidden">
          <span ref={whole} className="inline-flex items-center whitespace-nowrap text-[13px] font-medium">
            {items.map((item, i) => <span key={`${i}-${item.label}`} className="flex shrink-0 items-center">{i > 0 ? NEXT : null}{item.label}</span>)}
          </span>
        </span>
      ) : null}
      <ol className={oneLine ? `flex min-w-0 items-center gap-0 text-[13px] ${fits ? "whitespace-nowrap" : "leading-4"}` : "flex items-center gap-0 text-sm"}>
        {shown.map((item, i) => {
          const isLast = i === shown.length - 1;
          return (
            <li key={`${i}-${item.label}`} className={!oneLine ? "flex items-center" : isLast ? "flex min-w-0 items-center" : "flex shrink-0 items-center"}>
              {i > 0 && NEXT}
              {isLast ? (
                <span className={`${oneLine ? "text-balance " : ""}font-medium text-[var(--color-text-primary)]`} aria-current="page">
                  {item.label}
                </span>
              ) : item.onClick ? (
                <button
                  type="button"
                  onClick={item.onClick}
                  className="text-[var(--color-text-tertiary)] hover:text-[var(--color-brand-500)] transition-colors duration-150 cursor-pointer"
                >
                  {item.label}
                </button>
              ) : (
                <span className="text-[var(--color-text-tertiary)]">{item.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
